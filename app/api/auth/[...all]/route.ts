import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { closeSession, cookieOptions, getSession, openSession, publicUser, recordMailboxPasswordEnrollment, sessionCookieName } from "@/server/auth";
import { checkIdentity, identityRequest, IdentityError, sendPasswordReset, tenantAuth } from "@/server/identity-provider";
import { sameOrigin } from "@/server/request-origin";
import { isEmail, normalizeEmail } from "@/server/api-utils";

function reply(message: string, status: number) {
  return NextResponse.json({ message }, { status });
}

const enrollmentMessage = "If this email can be used, we’ll send a link to choose your password.";
const signInFailure = "Could not sign in with those details.";
const recoveryMessage = "If an account matches that email, you’ll receive a password reset email.";
const path = (request: Request) => new URL(request.url).pathname.replace("/api/auth/", "");

export async function GET(request: Request) {
  if (path(request) !== "get-session") return reply("Not found.", 404);
  try {
    const session = await getSession(request.headers);
    return Response.json(session ? { user: publicUser(session.user) } : null, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return reply("Sign-in is temporarily unavailable. Try again shortly.", 503);
  }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return reply("Request origin was not accepted.", 403);
  const action = path(request);
  try {
    if (action === "sign-out") {
      await closeSession(request.headers);
      const response = NextResponse.json({ success: true });
      response.cookies.set(sessionCookieName, "", cookieOptions(0));
      response.cookies.set("active_company_id", "", cookieOptions(0));
      return response;
    }
    const body = await request.json().catch(() => null);
    const email = typeof body?.email === "string" ? normalizeEmail(body.email) : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (action === "reset-password") {
      const code = body?.token;
      const next = body?.newPassword;
      if (typeof code !== "string" || code.length < 1 || code.length > 256 || typeof next !== "string" || next.length < 8 || next.length > 128) {
        return reply("Enter a valid reset code and a new password of 8–128 characters.", 400);
      }
      const preview = await identityRequest("resetPassword", { oobCode: code });
      if (!preview.email || preview.requestType !== "PASSWORD_RESET") throw new IdentityError("INVALID_OOB_CODE", 400);
      const account = await tenantAuth().getUserByEmail(preview.email);
      if (account.disabled) throw new IdentityError("INVALID_OOB_CODE", 400);
      const changed = await identityRequest("resetPassword", { oobCode: code, newPassword: next });
      const current = await tenantAuth().getUser(account.uid);
      const currentEmail = normalizeEmail(current.email ?? "");
      const confirmedEmail = normalizeEmail(preview.email);
      if (current.disabled || !changed.email ||
          normalizeEmail(changed.email) !== confirmedEmail || currentEmail !== confirmedEmail) throw new IdentityError("INVALID_OOB_CODE", 400);
      if (!current.emailVerified) await tenantAuth().updateUser(account.uid, { emailVerified: true });
      await recordMailboxPasswordEnrollment(current.uid, currentEmail);
      return reply("Your password was changed. Sign in again.", 200);
    }
    if (!isEmail(email) || email.length > 254) return reply("Enter a valid work email.", 400);
    if (action === "request-password-reset") {
      await sendPasswordReset(email);
      return reply(recoveryMessage, 200);
    }
    if (!["sign-up/email", "sign-in/email"].includes(action)) return reply("Not found.", 404);

    if (action === "sign-up/email") {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name || name.length > 120) return reply("Enter your name in 120 characters or fewer.", 400);
      try {
        // The mailbox owner chooses the usable password after receiving the link.
        const pending = await identityRequest("signUp", {
          email, password: `Alineo!1-${randomBytes(32).toString("base64url")}`, returnSecureToken: true,
        });
        if (!pending.idToken) return reply("Sign-in is temporarily unavailable. Try again shortly.", 503);
        await identityRequest("update", { idToken: pending.idToken, displayName: name });
      } catch (error) {
        if (!(error instanceof IdentityError) || error.code !== "EMAIL_EXISTS") throw error;
      }
      await sendPasswordReset(email, "enrollment");
      return reply(enrollmentMessage, 202);
    }

    if (password.length < 8 || password.length > 128) return reply("Enter a password of 8–128 characters.", 400);
    const signed = await identityRequest("signInWithPassword", { email, password, returnSecureToken: true });
    if (!signed.idToken) return reply("Sign-in is temporarily unavailable. Try again shortly.", 503);
    let { identity, revokedAt } = await checkIdentity(signed.idToken);
    if (identity.auth_time * 1000 < revokedAt) {
      return reply("Your session has expired. Sign in again.", 401);
    }
    if (!identity.email_verified) return reply(signInFailure, 401);
    // Identity Platform records both authentication and revocation in whole seconds.
    // Reauthenticate across that boundary before issuing a session with a fresh password.
    if (identity.auth_time * 1000 === revokedAt) {
      await delay(1000);
      const fresh = await identityRequest("signInWithPassword", { email, password, returnSecureToken: true });
      if (!fresh.idToken) return reply("Sign-in is temporarily unavailable. Try again shortly.", 503);
      ({ identity, revokedAt } = await checkIdentity(fresh.idToken));
      if (!identity.email_verified) return reply(signInFailure, 401);
    }
    if (identity.auth_time * 1000 <= revokedAt) {
      return reply("Your session has expired. Sign in again.", 401);
    }
    const session = await openSession(identity);
    const response = NextResponse.json({ user: publicUser(session.user), message: "Signed in." });
    response.cookies.set(sessionCookieName, session.cookie, cookieOptions());
    return response;
  } catch (error) {
    const code = error instanceof IdentityError ? error.code : (error as { code?: string }).code;
    if (["INVALID_LOGIN_CREDENTIALS", "INVALID_PASSWORD", "EMAIL_NOT_FOUND", "USER_DISABLED", "auth/user-disabled"].includes(code ?? "")) {
      if (action === "sign-up/email") return reply(enrollmentMessage, 202);
      return reply(signInFailure, 401);
    }
    if (["EXPIRED_OOB_CODE", "INVALID_OOB_CODE"].includes(code ?? "")) return reply("This reset link is invalid or expired. Request a new one.", 400);
    if (code === "MAILBOX_PASSWORD_REQUIRED") return reply("Request a password email and choose a new password before signing in.", 403);
    if (["EMAIL_CHANGED", "IDENTITY_CONFLICT"].includes(code ?? "")) return reply("This account no longer matches the workspace profile. Contact your administrator.", 409);
    if (["TOO_MANY_ATTEMPTS_TRY_LATER", "QUOTA_EXCEEDED"].includes(code ?? "")) return reply("Too many requests. Try again later.", 429);
    return reply("Sign-in is temporarily unavailable. Try again shortly.", 503);
  }
}
