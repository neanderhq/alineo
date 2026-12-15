"use client";

import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function ResetPasswordScreen({
  token,
  tokenError,
}: {
  token: string | null;
  tokenError: string | null;
}) {
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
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
      if (!response.ok) throw new Error(data.message ?? data.error ?? "The password reset is invalid or expired.");
      window.location.href = "/?reset=success";
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The password reset is invalid or expired.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-auth-canvas px-4 py-8">
      <div className="w-full max-w-md">
        <Card className="rounded-xl border-border shadow-none">
          <CardHeader>
            <CardTitle>Choose a new password</CardTitle>
            <CardDescription>
              {linkInvalid
                ? "This password reset link is invalid or expired."
                : token
                  ? "Enter a new password of at least 8 characters. Active sessions will be signed out."
                  : "Enter the code from your email and a new password of at least 8 characters."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {linkInvalid ? (
              <Alert variant="destructive">
                <AlertTitle>Invalid or expired reset link</AlertTitle>
                <AlertDescription>Request a new password reset email from the sign-in screen.</AlertDescription>
              </Alert>
            ) : (
              <form className="grid gap-3" onSubmit={submit}>
                {!token && (
                  <Field>
                    <FieldLabel htmlFor="reset-code">Reset code</FieldLabel>
                    <Input id="reset-code" type="password" required maxLength={256} value={code}
                      onChange={(event) => setCode(event.target.value)} autoComplete="off" />
                  </Field>
                )}
                <Field>
                  <FieldLabel htmlFor="new-password">New password</FieldLabel>
                  <Input id="new-password" type="password" required minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="confirm-password">Confirm new password</FieldLabel>
                  <Input id="confirm-password" type="password" required minLength={8} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" />
                </Field>
                <Button type="submit" disabled={busy}>Update password</Button>
                {error && <Alert variant="destructive"><AlertTitle>Check your details</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
              </form>
            )}
            <a className="inline-block text-sm text-primary underline" href="/">Back to sign in</a>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
