"use client";

import { useState } from "react";
import { AuthFrame } from "@/components/auth/auth-frame";
import { PasswordField } from "@/components/auth/password-field";
import { requestJson } from "@/lib/api-request";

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
      const { ok, status, data } = await requestJson("/api/auth/reset-password", "POST", { newPassword: password, token: resetCode });
      // The code works once, so trying it again could fail after the password has already changed.
      if (!status) throw new Error("The server did not answer, so your password may already have changed. Go back to sign in and try the new password first.");
      if (!ok) throw new Error(String(data.message ?? data.error ?? "The reset link is invalid or expired."));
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
        <p data-auth-message="error" role="alert">Request a new password reset link from the sign-in screen.</p>
      ) : (
        <form method="post" data-auth-form="" onSubmit={submit}>
          {!token && (
            <div data-auth-field="">
              <label htmlFor="reset-code">Reset code</label>
              <input id="reset-code" readOnly={busy} value={code} onChange={(event) => setCode(event.target.value)} autoComplete="one-time-code" maxLength={256} required />
            </div>
          )}
          <PasswordField id="new-password" label="New password" minLength={8} readOnly={busy} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" />
          <PasswordField id="confirm-password" label="Confirm new password" minLength={8} readOnly={busy} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" />
          {error && <p data-auth-message="error" role="alert">{error}</p>}
          <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>Update password</button>
        </form>
      )}
    </AuthFrame>
  );
}
