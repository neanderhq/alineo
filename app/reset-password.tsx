"use client";

import { useState } from "react";
import { AuthFrame } from "@/components/auth/auth-frame";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export function ResetPasswordScreen({
  token,
  tokenError,
}: {
  token: string | null;
  tokenError: string | null;
}) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const linkInvalid = Boolean(tokenError);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const resetCode = token || code.trim();
    if (!resetCode) {
      setError("Enter the reset code from your email.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: password, token: resetCode }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message ?? data.error ?? "The reset link is invalid or expired.");
      window.location.href = "/?reset=success";
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The reset link is invalid or expired.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title="Choose a new password"
      description={linkInvalid
        ? "This password reset link is invalid or expired."
        : "Enter a new password of at least 8 characters. Active sessions will be signed out."}
      options={<a href="/" data-action="secondary">Back to sign in</a>}
    >
      {linkInvalid ? (
        <Alert variant="destructive">
          <AlertTitle>Invalid or expired reset link</AlertTitle>
          <AlertDescription>Request a new password reset link from the sign-in screen.</AlertDescription>
        </Alert>
      ) : (
        <form data-auth-form="" onSubmit={submit}>
          {!token && (
            <div data-auth-field="">
              <label htmlFor="reset-code">Reset code</label>
              <input id="reset-code" value={code} onChange={(event) => setCode(event.target.value)} autoComplete="one-time-code" maxLength={256} required />
            </div>
          )}
          <div data-auth-field="">
            <label htmlFor="new-password">New password</label>
            <input id="new-password" type="password" required minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" />
          </div>
          <div data-auth-field="">
            <label htmlFor="confirm-password">Confirm new password</label>
            <input id="confirm-password" type="password" required minLength={8} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" />
          </div>
          {error && <Alert variant="destructive"><AlertTitle>Check your details</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
          <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>Update password</button>
        </form>
      )}
    </AuthFrame>
  );
}
