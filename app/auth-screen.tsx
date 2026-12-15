"use client";

import { useState } from "react";
import Image from "next/image";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

type Mode = "login" | "signup";

export function AuthScreen({ initialNotice = null }: { initialNotice?: string | null }) {
  const [mode, setMode] = useState<Mode>("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(initialNotice);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const endpoint = mode === "login" ? "/api/auth/sign-in/email" : "/api/auth/sign-up/email";
      const body = mode === "login" ? { email, password } : { name, email, password };
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message ?? data.error ?? "Could not sign you in.");

      if (response.status === 202) {
        setMode("login");
        setPassword("");
        setMessage(data.message);
        return;
      }

      window.location.href = "/dashboard";
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not sign you in.");
    } finally {
      setBusy(false);
    }
  }

  async function requestRecovery() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch("/api/recovery-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "Could not request a password reset email.");
      setMessage(data.message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not request a password reset email.");
    } finally {
      setBusy(false);
    }
  }

  function switchMode(nextMode: string) {
    if (nextMode === "login" || nextMode === "signup") {
      setMode(nextMode);
      setError(null);
      setMessage(null);
      }
  }


  const isLogin = mode === "login";

  return (
    <main className="auth-page">
      <div className="auth-layout">
        <div className="auth-brand">
          <Image src="/alineo-logo.png" alt="" aria-hidden="true" width={44} height={44} priority />
          <span>Alineo</span>
        </div>
        <section className="auth-card" aria-labelledby="auth-title">
          <h1 id="auth-title">{isLogin ? "Welcome back" : "Create your account"}</h1>
          <p className="auth-description">
            {isLogin ? "Sign in to your OKR workspace." : "Verify your work email to create or join a workspace."}
          </p>
          <form className="auth-form" onSubmit={submit}>
            {!isLogin && (
              <Field>
                <FieldLabel htmlFor="name">Full name</FieldLabel>
                <Input id="name" required value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" />
              </Field>
            )}
            <Field>
              <FieldLabel htmlFor="email">{isLogin ? "Email address" : "Work email"}</FieldLabel>
              <Input id="email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" />
            </Field>
            <Field>
              <div className="auth-label-row">
                <FieldLabel htmlFor="password">Password</FieldLabel>
                {isLogin && (
                  <button type="button" onClick={requestRecovery} disabled={busy || !email} className="auth-link">
                    Forgot password?
                  </button>
                )}
              </div>
              <Input
                id="password"
                type="password"
                required
                minLength={isLogin ? undefined : 8}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={isLogin ? "current-password" : "new-password"}
                aria-describedby={isLogin ? undefined : "password-hint"}
              />
              {!isLogin && <p id="password-hint" className="auth-hint">Use at least 8 characters.</p>}
            </Field>
            {(error || message) && (
              <Alert variant={error ? "destructive" : "default"}>
                <AlertTitle className="text-xs font-semibold">{error ? "Please try again" : "Notice"}</AlertTitle>
                <AlertDescription>{error ?? message}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" size="lg" disabled={busy} className="auth-submit">
              {busy ? (isLogin ? "Signing in…" : "Creating account…") : isLogin ? "Sign in" : "Create account"}
            </Button>
          </form>
          <div className="auth-secondary">
            <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={() => switchMode(isLogin ? "signup" : "login")}>
              {isLogin ? "Create an account" : "Back to sign in"}
            </Button>
          </div>
        </section>
        <p className="auth-footer">Goals, key results and check-ins in one place.</p>
      </div>
    </main>
  );
}
