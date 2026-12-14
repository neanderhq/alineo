import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { DecodedIdToken } from "firebase-admin/auth";
import { getDb } from "./db";
import { sendEmail } from "./email";
import { checkIdentity, identityRequest, IdentityError, sendPasswordReset, tenantAuth } from "./identity-provider";
import { buildResetPasswordEmail } from "./reset-email";
import { session, user } from "./schema";

export const sessionCookieName = "alineo.session";
const SESSION_AGE_SECONDS = 7 * 24 * 60 * 60;

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function sessionCookie(headers: Headers) {
  const value = headers.get("cookie")?.match(/(?:^|;\s*)alineo\.session=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
  return value ?? null;
}

export const cookieOptions = (maxAge = SESSION_AGE_SECONDS) => ({
  httpOnly: true, secure: process.env.ALINEO_APP_URL?.startsWith("https:") ?? true,
  sameSite: "lax" as const, path: "/", maxAge,
});

export async function openSession(identity: DecodedIdToken) {
  const email = identity.email?.trim().toLowerCase();
  if (!email || !identity.email_verified) throw new IdentityError("EMAIL_UNVERIFIED", 403);
  const cookie = randomBytes(32).toString("base64url");
  const token = digest(cookie);
  const result = await getDb().transaction(async tx => {
    // Serialize first sign-in and recovery for the same address.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${email}))`);
    const [bound] = await tx.select().from(user).where(eq(user.managedUid, identity.uid)).limit(1);
    if (bound) {
      if (bound.email.toLowerCase() !== email) throw new IdentityError("EMAIL_CHANGED", 409);
      // Recovery may have revoked the credential while sign-in waited for the lock.
      const account = await tenantAuth().getUser(identity.uid);
      if (identity.auth_time * 1000 <= Date.parse(account.tokensValidAfterTime ?? "")) {
        throw new IdentityError("SESSION_EXPIRED", 401);
      }
    } else {
      const [existing] = await tx.select({ id: user.id }).from(user).where(sql`lower(${user.email}) = ${email}`).limit(1);
      if (existing) throw new IdentityError("IDENTITY_CONFLICT", 409);
    }
    const [profile] = bound ? [bound] : await tx.insert(user).values({
      id: randomUUID(), managedUid: identity.uid, email,
      name: String(identity.name ?? email.split("@")[0]).trim().slice(0, 120) || "Alineo user",
      emailVerified: true,
    }).returning();
    if (!profile) throw new IdentityError("IDENTITY_CONFLICT", 409);
    await tx.insert(session).values({
      id: token, token, userId: profile.id,
      createdAt: new Date(identity.auth_time * 1000), updatedAt: new Date(),
      expiresAt: new Date(Date.now() + SESSION_AGE_SECONDS * 1000),
    });
    return profile;
  });
  return { cookie, user: result };
}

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
  // Complete historical recovery in Alineo so the provider reset can authorize the association.
  const code = new URL(link).searchParams.get("oobCode");
  if (!code) throw new IdentityError("AUTH_UNAVAILABLE", 503);
  const url = new URL("/reset-password", process.env.ALINEO_APP_URL);
  url.searchParams.set("oobCode", code);
  const delivery = await sendEmail({ to: email, ...buildResetPasswordEmail({ url: url.href, email }) });
  if (delivery.status !== "sent") throw new IdentityError("AUTH_UNAVAILABLE", 503);
}

export async function resetPassword(oobCode: string, newPassword: string) {
  const reset = await identityRequest("resetPassword", { oobCode, newPassword });
  const email = reset.email?.trim().toLowerCase();
  if (!email) return;

  await getDb().transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${email}))`);
    const matchingEmail = sql`lower(${user.email}) = ${email}`;
    const [profile, duplicate] = await tx.select({ id: user.id, managedUid: user.managedUid }).from(user)
      .where(matchingEmail).limit(2);
    if (duplicate) throw new IdentityError("IDENTITY_CONFLICT", 409);
    if (!profile || profile.managedUid) return;

    // Bind the tenant identity that can authenticate with the password set by the reset code.
    const signed = await identityRequest("signInWithPassword", { email, password: newPassword, returnSecureToken: true });
    if (!signed.idToken) throw new IdentityError("AUTH_UNAVAILABLE", 503);
    const { identity } = await checkIdentity(signed.idToken);
    if (!identity.email_verified || identity.email?.trim().toLowerCase() !== email) {
      throw new IdentityError("IDENTITY_CONFLICT", 409);
    }
    await tenantAuth().revokeRefreshTokens(identity.uid);
    await tx.delete(session).where(eq(session.userId, profile.id));
    const [linked] = await tx.update(user).set({ managedUid: identity.uid, emailVerified: true })
      .where(and(eq(user.id, profile.id), matchingEmail, isNull(user.managedUid))).returning({ id: user.id });
    if (!linked) throw new IdentityError("IDENTITY_CONFLICT", 409);
  });
}

export async function getSession(headers: Headers) {
  const cookie = sessionCookie(headers);
  if (!cookie) return null;
  const [record] = await getDb().select({ user, session }).from(session)
    .innerJoin(user, eq(user.id, session.userId))
    .where(and(eq(session.id, digest(cookie)), gt(session.expiresAt, new Date()))).limit(1);
  if (!record?.user.managedUid) return null;
  try {
    const identity = await tenantAuth().getUser(record.user.managedUid);
    const revokedAt = Date.parse(identity.tokensValidAfterTime ?? "");
    if (identity.disabled || !identity.emailVerified || identity.email?.toLowerCase() !== record.user.email.toLowerCase()
      || record.session.createdAt.getTime() <= revokedAt) return null;
    return { user: record.user };
  } catch (error) {
    if ((error as { code?: string }).code === "auth/user-not-found") return null;
    throw new IdentityError("AUTH_UNAVAILABLE", 503);
  }
}

export async function closeSession(headers: Headers) {
  const cookie = sessionCookie(headers);
  if (cookie) await getDb().delete(session).where(eq(session.id, digest(cookie)));
}

export function publicUser(profile: Awaited<ReturnType<typeof openSession>>["user"]) {
  return { id: profile.id, name: profile.name, email: profile.email, emailVerified: profile.emailVerified };
}
