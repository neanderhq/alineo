import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { DecodedIdToken } from "firebase-admin/auth";
import { getDb } from "./db";
import { IdentityError, tenantAuth } from "./identity-provider";
import { session, user, verification } from "./schema";

export const sessionCookieName = "alineo.session";
const SESSION_AGE_SECONDS = 7 * 24 * 60 * 60;

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function enrollmentId(uid: string, email: string) {
  return "alineo.mailbox-enrollment:" + digest(JSON.stringify([process.env.NEANDER_AUTH_TENANT_ID, uid, email]));
}

export async function recordMailboxPasswordEnrollment(uid: string, email: string) {
  const id = enrollmentId(uid, email);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await getDb().insert(verification).values({ id, identifier: id, value: "password-enrolled", expiresAt })
    .onConflictDoUpdate({ target: verification.id, set: { expiresAt } });
}

export function sessionCookie(headers: Headers) {
  const value = headers.get("cookie")?.match(/(?:^|;\s*)alineo\.session=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
  return value ?? null;
}

export const cookieOptions = (maxAge = SESSION_AGE_SECONDS) => ({
  httpOnly: true, secure: process.env.ALINEO_APP_URL?.startsWith("https:") ?? true,
  sameSite: "lax" as const, path: "/", maxAge,
});

/** Link a historical profile only after the project tenant has verified its existing mailbox. */
export async function openSession(identity: DecodedIdToken) {
  const email = identity.email?.trim().toLowerCase();
  if (!email || !identity.email_verified) throw new IdentityError("EMAIL_UNVERIFIED", 403);
  const cookie = randomBytes(32).toString("base64url");
  const token = digest(cookie);
  const result = await getDb().transaction(async tx => {
    // First logins and historical-profile claims for the same address serialize.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${email}))`);
    const [bound] = await tx.select().from(user).where(eq(user.managedUid, identity.uid)).limit(1);
    if (bound && bound.email.toLowerCase() !== email) throw new IdentityError("EMAIL_CHANGED", 409);
    const [existing] = bound ? [bound] : await tx.select().from(user).where(sql`lower(${user.email}) = ${email}`).limit(1);
    if (existing?.managedUid && existing.managedUid !== identity.uid) throw new IdentityError("IDENTITY_CONFLICT", 409);
    if (existing && !existing.managedUid) {
      const [proof] = await tx.delete(verification).where(and(eq(verification.id, enrollmentId(identity.uid, email)),
        gt(verification.expiresAt, new Date()))).returning({ id: verification.id });
      if (!proof) throw new IdentityError("MAILBOX_PASSWORD_REQUIRED", 403);
    }
    const [profile] = existing
      ? existing.managedUid ? [existing] : await tx.update(user).set({ managedUid: identity.uid, emailVerified: true })
        .where(and(eq(user.id, existing.id), isNull(user.managedUid))).returning()
      : await tx.insert(user).values({ id: randomUUID(), managedUid: identity.uid, email,
        name: String(identity.name ?? email.split("@")[0]).trim().slice(0, 120) || "Alineo user",
        emailVerified: true }).returning();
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
