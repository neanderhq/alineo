import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { sendEmail, hasManagedEmail } from "./email";
import { renderEmail } from "./email-template";
import { managedPasswordResetCode } from "./account-links";
import { getDb } from "./db";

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

const passwordMailBudget = "alineo.password-mail";
const passwordMailSenderLimit = 24;
const passwordMailRecoveryReserve = 8;

async function reservePasswordMail(uid: string, email: string, purpose: "enrollment" | "recovery") {
  const recipientKey = `${passwordMailBudget}:${createHash("sha256").update(uid).digest("hex")}`;
  return getDb().transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${passwordMailBudget},0))`);
    const { rows } = await tx.execute<{ id: string; value: string }>(sql`
      SELECT id,value FROM verification WHERE id IN (${recipientKey},${passwordMailBudget}) AND expires_at>now()
    `);
    if (rows.some(row => row.id === recipientKey)) return false;
    const used = Number(rows.find(row => row.id === passwordMailBudget)?.value ?? 0);
    const limit = passwordMailSenderLimit - passwordMailRecoveryReserve;
    if (used >= passwordMailSenderLimit) return false;
    if (used >= limit) {
      if (purpose !== "recovery") return false;
      const bound = await tx.execute(sql`SELECT 1 FROM "user" WHERE managed_uid=${uid} AND lower(email)=${email} LIMIT 1`);
      if (!bound.rows.length) return false;
    }
    await tx.execute(sql`DELETE FROM verification WHERE id IN (
      SELECT id FROM verification WHERE identifier=${passwordMailBudget} AND expires_at<=now() LIMIT 24
    )`);
    await tx.execute(sql`
      INSERT INTO verification(id,identifier,value,expires_at)
      VALUES (${recipientKey},${passwordMailBudget},'reserved',now()+interval '1 minute'),
             (${passwordMailBudget},${passwordMailBudget},${String(used+1)},now()+interval '15 minutes')
      ON CONFLICT(id) DO UPDATE SET value=excluded.value,updated_at=now(),
        expires_at=CASE WHEN verification.id=${passwordMailBudget} AND verification.expires_at>now()
          THEN verification.expires_at ELSE excluded.expires_at END
    `);
    return true;
  });
}

export async function sendPasswordReset(email: string, purpose: "enrollment" | "recovery" = "recovery") {
  if (!hasManagedEmail()) throw new IdentityError("AUTH_UNAVAILABLE", 503);
  try {
    const auth = tenantAuth();
    const recipient = await auth.getUserByEmail(email);
    if (recipient.disabled || !await reservePasswordMail(recipient.uid, email, purpose)) return;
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
