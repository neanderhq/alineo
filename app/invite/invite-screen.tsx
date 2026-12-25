"use client";

import { useState } from "react";
import { AuthFrame } from "@/components/auth/auth-frame";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { SignOutButton } from "../deactivated/sign-out-button";

export interface InviteDetails {
  email: string;
  name: string;
  role: "admin" | "manager" | "member";
  status: "pending" | "accepted" | "revoked" | "expired";
  companyName: string;
  inviterName: string;
  expiresAt: string;
}

export function InviteScreen({ token, details, signedInEmail }: {
  token: string;
  details: InviteDetails | null;
  signedInEmail: string | null;
}) {
  const [name, setName] = useState(details?.name ?? "");
  const [password, setPassword] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState("signup");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function accept() {
    const response = await fetch("/api/invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? "Could not accept the invitation.");
    window.location.href = "/dashboard";
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  async function authenticate(mode: "signup" | "login", event: React.FormEvent) {
    event.preventDefault();
    if (!details) return;
    await run(async () => {
      const endpoint = mode === "login" ? "/api/auth/sign-in/email" : "/api/auth/sign-up/email";
      const body = mode === "login" ? { email: details.email, password } : { name, email: details.email, password };
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message ?? data.error ?? "Could not sign you in.");
      if (response.status === 202) {
        setNotice(data.message);
        setMode("login");
        setPassword("");
        return;
      }
      await accept();
    });
  }

  const emailMatches = Boolean(details && signedInEmail && signedInEmail.toLowerCase() === details.email);

  if (!details) {
    return (
      <AuthFrame
        title="Invitation not found"
        description="This invitation link is invalid or has been replaced by a newer one. Ask your admin to resend it."
      />
    );
  }

  const pending = details.status === "pending";
  const isLogin = mode === "login";

  return (
    <AuthFrame
      title={`Join ${details.companyName}`}
      description={<>{details.inviterName} invited <span className="font-medium text-foreground">{details.email}</span> to the Neander Goals & OKRs workspace.</>}
      options={pending && !signedInEmail && (
        <button type="button" data-action="secondary" disabled={busy}
          onClick={() => { setMode(isLogin ? "signup" : "login"); setError(null); setNotice(null); }}>
          {isLogin ? "Create an account" : "I have an account"}
        </button>
      )}
    >
      <p data-auth-hint="">
        Role: {details.role}{pending && <> · Expires {new Date(details.expiresAt).toLocaleDateString()}</>}
      </p>
      {notice && <p role="status" className="rounded-md bg-muted p-3 text-sm">{notice} Return to this invitation after verifying.</p>}
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Could not continue</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {details.status === "accepted" && (
        <>
          <p className="text-sm">This invitation has already been accepted.</p>
          <button type="button" data-action="primary" onClick={() => { window.location.href = signedInEmail ? "/dashboard" : "/"; }}>
            {signedInEmail ? "Go to dashboard" : "Sign in"}
          </button>
        </>
      )}
      {details.status === "revoked" && (
        <p className="text-sm">This invitation was revoked. Ask your admin for a new one.</p>
      )}
      {details.status === "expired" && (
        <p className="text-sm">This invitation has expired. Ask your admin to resend it.</p>
      )}

      {pending && signedInEmail && emailMatches && (
        <button type="button" data-action="primary" disabled={busy} aria-busy={busy} onClick={() => run(accept)}>
          {busy ? "Joining…" : `Accept and join ${details.companyName}`}
        </button>
      )}

      {pending && signedInEmail && !emailMatches && (
        <>
          <p className="text-sm">
            You are signed in as {signedInEmail}. Sign out, then sign in or create an account with {details.email} to accept.
          </p>
          <SignOutButton redirectTo={`/invite?token=${encodeURIComponent(token)}`} label="Sign out and switch account" action="secondary" />
        </>
      )}

      {pending && !signedInEmail && (
        <form key={mode} data-auth-form="" onSubmit={(event) => authenticate(isLogin ? "login" : "signup", event)}>
          {!isLogin && (
            <div data-auth-field="">
              <label htmlFor="invite-name">Full name</label>
              <input id="invite-name" required value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" />
            </div>
          )}
          <div data-auth-field="">
            <label htmlFor={isLogin ? "invite-login-email" : "invite-email"}>Email address</label>
            <input id={isLogin ? "invite-login-email" : "invite-email"} type="email" value={details.email} readOnly />
          </div>
          <div data-auth-field="">
            <label htmlFor={isLogin ? "invite-login-password" : "invite-password"}>Password</label>
            <input
              id={isLogin ? "invite-login-password" : "invite-password"}
              type="password"
              required
              minLength={isLogin ? undefined : 8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={isLogin ? "current-password" : "new-password"}
            />
          </div>
          <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>
            {isLogin ? (busy ? "Signing in…" : "Sign in and join") : busy ? "Creating account…" : "Create account and join"}
          </button>
        </form>
      )}
    </AuthFrame>
  );
}
