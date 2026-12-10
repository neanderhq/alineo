import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { sendEmail, hasManagedEmail } from "./email";
import { renderEmail } from "./email-template";
import { managedPasswordResetCode } from "./account-links";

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

export function usesLocalAuthFixture() {
  return Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST && isLoopbackFixture());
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
  return payload as { idToken?: string; email?: string; requestType?: string };
}

export async function sendPasswordReset(email: string) {
  if (!hasManagedEmail()) throw new IdentityError("AUTH_UNAVAILABLE", 503);
  try {
    const auth = tenantAuth();
    const recipient = await auth.getUserByEmail(email);
    if (recipient.disabled) return;
    const local = usesLocalAuthFixture();
    const code = local
      ? new URL(await auth.generatePasswordResetLink(email)).searchParams.get("oobCode")
      : await managedPasswordResetCode(email);
    if (!code) return;
    const link = new URL("/reset-password", process.env.ALINEO_APP_URL);
    link.hash = new URLSearchParams({ token: code }).toString();
    const subject = "Choose your Alineo password";
    const result = await sendEmail({ to: email, subject, text: `${subject}: ${link.href}`,
      html: renderEmail({ title: subject, preview: subject, body: "Use the link to choose a password and sign in.",
        action: { label: "Choose password", url: link.href } }) });
    if (result.status !== "sent") console.warn("The Alineo password email was not accepted by the mail provider.");
  } catch (error) {
    if (!["auth/user-not-found", "auth/user-disabled"].includes((error as { code?: string }).code ?? "")) throw error;
  }
}
