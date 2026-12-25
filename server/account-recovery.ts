import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "./db";
import { sendEmail } from "./email";
import { escapeHtml } from "./email-template";
import { checkIdentity, identityRequest, IdentityError, sendPasswordReset, tenantAuth } from "./identity-provider";
import { session, user } from "./schema";

export async function requestPasswordReset(email: string) {
  const [profile] = await getDb().select({ id: user.id }).from(user)
    .where(and(sql`lower(${user.email}) = ${email}`, isNull(user.managedUid))).limit(1);
  if (!profile) return sendPasswordReset(email);

  let link: string;
  try {
    link = await tenantAuth().generatePasswordResetLink(email);
  } catch (error) {
    if (["auth/user-not-found", "auth/user-disabled"].includes((error as { code?: string }).code ?? "")) return;
    throw error;
  }
  const code = new URL(link).searchParams.get("oobCode");
  if (!code) throw new IdentityError("AUTH_UNAVAILABLE", 503);

  // Keep the provider credential out of application request URLs and email tracking links.
  const page = new URL("/reset-password", process.env.ALINEO_APP_URL).href;
  const delivery = await sendEmail({
    to: email,
    subject: "Recover your Neander Goals & OKRs account",
    text: `Enter this one-time code at ${page} to choose a new password.\n\nCode: ${code}\n\nIf you did not request this, ignore this email.`,
    html: `<p>Enter this one-time code on the <a href="${escapeHtml(page)}">Neander Goals & OKRs reset page</a> to choose a new password.</p><p>Code: <code>${escapeHtml(code)}</code></p><p>If you did not request this, ignore this email.</p>`,
  });
  if (delivery.status !== "sent") throw new IdentityError("AUTH_UNAVAILABLE", 503);
}

export async function resetPassword(oobCode: string, newPassword: string) {
  // Identity Platform resolves and validates the code in this tenant without consuming it.
  const pending = await identityRequest("resetPassword", { oobCode });
  const email = pending.email?.trim().toLowerCase();
  if (!email) throw new IdentityError("INVALID_OOB_CODE", 400);

  await getDb().transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${email}))`);
    const matchingEmail = sql`lower(${user.email}) = ${email}`;
    const profiles = await tx.select({ id: user.id, managedUid: user.managedUid }).from(user)
      .where(matchingEmail).limit(2);
    if (profiles.length > 1) throw new IdentityError("IDENTITY_CONFLICT", 409);
    const [profile] = profiles;
    if (!profile || profile.managedUid) {
      await identityRequest("resetPassword", { oobCode, newPassword });
      return;
    }

    const auth = tenantAuth();
    const account = await auth.getUserByEmail(email);
    if (!account.emailVerified || account.disabled) throw new IdentityError("EMAIL_UNVERIFIED", 403);
    const reset = await identityRequest("resetPassword", { oobCode, newPassword });
    if (reset.email?.trim().toLowerCase() !== email) throw new IdentityError("IDENTITY_CONFLICT", 409);
    const signed = await identityRequest("signInWithPassword", { email, password: newPassword, returnSecureToken: true });
    if (!signed.idToken) throw new IdentityError("AUTH_UNAVAILABLE", 503);
    const { identity } = await checkIdentity(signed.idToken);
    if (identity.uid !== account.uid || !identity.email_verified || identity.email?.trim().toLowerCase() !== email) {
      throw new IdentityError("IDENTITY_CONFLICT", 409);
    }

    await auth.revokeRefreshTokens(identity.uid);
    const [linked] = await tx.update(user).set({ managedUid: identity.uid, emailVerified: true })
      .where(and(eq(user.id, profile.id), matchingEmail, isNull(user.managedUid))).returning({ id: user.id });
    if (!linked) throw new IdentityError("IDENTITY_CONFLICT", 409);
    await tx.delete(session).where(eq(session.userId, profile.id));
  });
}
