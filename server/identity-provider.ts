import { isIP } from "node:net";
import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

export class IdentityError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
  }
}

function configuration() {
  const projectId = process.env.NEANDER_AUTH_PROJECT_ID;
  const tenantId = process.env.NEANDER_AUTH_TENANT_ID;
  const apiKey = process.env.NEANDER_AUTH_API_KEY;
  if (!projectId || !tenantId || !apiKey) throw new IdentityError("AUTH_UNAVAILABLE", 503);
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (emulator && (!isLoopbackFixture() || !/^(?:127\.0\.0\.1|localhost|host\.docker\.internal):[0-9]{1,5}$/.test(emulator))) throw new IdentityError("AUTH_UNAVAILABLE", 503);
  return { projectId, tenantId, apiKey, emulator };
}

export function isLoopbackFixture() {
  try {
    const origin = new URL(process.env.ALINEO_APP_URL!);
    return origin.protocol === "http:" && ["127.0.0.1", "localhost"].includes(origin.hostname);
  } catch {
    return false;
  }
}

export function tenantAuth() {
  const config = configuration();
  const app = getApps().find(app => app.name === "alineo") ?? initializeApp({
    projectId: config.projectId, credential: applicationDefault(),
  }, "alineo");
  return getAuth(app).tenantManager().authForTenant(config.tenantId);
}

export async function checkIdentity(idToken: string) {
  const auth = tenantAuth();
  const identity = await auth.verifyIdToken(idToken);
  const account = await auth.getUser(identity.uid);
  if (account.disabled) throw new IdentityError("USER_DISABLED", 401);
  return { identity, revokedAt: Date.parse(account.tokensValidAfterTime ?? "") };
}

export async function identityRequest(operation: "signUp" | "signInWithPassword" | "sendOobCode" | "resetPassword" | "update", body: Record<string, unknown>) {
  const config = configuration();
  const origin = config.emulator ? `http://${config.emulator}/identitytoolkit.googleapis.com` : "https://identitytoolkit.googleapis.com";
  const response = await fetch(`${origin}/v1/accounts:${operation}?key=${encodeURIComponent(config.apiKey)}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, tenantId: config.tenantId }), signal: AbortSignal.timeout(10_000),
  });
  const payload = await response.json();
  if (!response.ok) {
    const code = typeof payload?.error?.message === "string" ? payload.error.message.split(" : ", 1)[0] : "AUTH_UNAVAILABLE";
    throw new IdentityError(code, response.status);
  }
  return payload as { idToken?: string; email?: string };
}

type RecoveryBudget = { window: number; counts: Map<string, number> };
const recoveryState = globalThis as typeof globalThis & { alineoRecoveryBudget?: RecoveryBudget };

function takeRecoveryBudget(email: string, request: Request) {
  const window = Math.floor(Date.now() / (15 * 60 * 1000));
  if (recoveryState.alineoRecoveryBudget?.window !== window) {
    recoveryState.alineoRecoveryBudget = { window, counts: new Map() };
  }
  const { counts } = recoveryState.alineoRecoveryBudget;
  // Use the last address supplied by ingress and group requests without a valid source.
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const address = forwarded.slice(forwarded.lastIndexOf(",") + 1).trim().split("%", 1)[0];
  const version = isIP(address);
  const source = version === 6 ? new URL(`http://[${address}]`).hostname : version === 4 ? address : "unknown";
  const emailKey = `email:${email}`;
  const sourceKey = `source:${source}`;
  const emailCount = counts.get(emailKey) ?? 0;
  const sourceCount = counts.get(sourceKey) ?? 0;
  if (emailCount >= 5 || sourceCount >= 20 || counts.size >= 10_000) return false;
  counts.set(emailKey, emailCount + 1);
  counts.set(sourceKey, sourceCount + 1);
  return true;
}

export async function sendPasswordReset(email: string, request: Request) {
  if (!takeRecoveryBudget(email, request)) return;
  try {
    await identityRequest("sendOobCode", {
      requestType: "PASSWORD_RESET", email, continueUrl: new URL("/", process.env.ALINEO_APP_URL).href,
    });
  } catch (error) {
    if (!(error instanceof IdentityError) || !["EMAIL_NOT_FOUND", "USER_DISABLED"].includes(error.code)) throw error;
  }
}
