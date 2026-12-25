"use client";

import { useRef, useState } from "react";
import { AuthFrame } from "@/components/auth/auth-frame";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

type Mode = "login" | "signup";

export function AuthScreen({ initialNotice = null }: { initialNotice?: string | null }) {
  const [mode, setMode] = useState<Mode>("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(initialNotice);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [emailNeeded, setEmailNeeded] = useState(false);
  const emailInput = useRef<HTMLInputElement>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setEmailNeeded(false);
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
    setMessage(null);
    if (!emailInput.current?.checkValidity()) {
      setEmailNeeded(true);
      setError(email ? "Enter a valid email address, then choose Forgot password again." : "Enter your email address, then choose Forgot password again.");
      emailInput.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/recovery-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "Could not create a reset link.");
      setMessage(data.message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create a reset link.");
    } finally {
      setBusy(false);
    }
  }

  function switchMode(nextMode: string) {
    if (nextMode === "login" || nextMode === "signup") {
      setMode(nextMode);
      setEmailNeeded(false);
      setError(null);
      setMessage(null);
    }
  }

  const isLogin = mode === "login";

  return (
    <AuthFrame
      title={isLogin ? "Welcome back" : "Create your account"}
      description={isLogin ? "Sign in to your OKR workspace." : "Verify your work email to create or join a workspace."}
      options={
        <button type="button" data-action="secondary" disabled={busy} onClick={() => switchMode(isLogin ? "signup" : "login")}>
          {isLogin ? "Create an account" : "Back to sign in"}
        </button>
      }
    >
      <form data-auth-form="" onSubmit={submit}>
        {!isLogin && (
          <div data-auth-field="">
            <label htmlFor="name">Full name</label>
            <input id="name" required value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" />
          </div>
        )}
        <div data-auth-field="">
          <label htmlFor="email">Email address</label>
          <input
            ref={emailInput}
            id="email"
            type="email"
            required
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              if (emailNeeded) { setEmailNeeded(false); setError(null); }
            }}
            autoComplete="email"
            aria-invalid={emailNeeded || undefined}
            aria-describedby={emailNeeded ? "auth-message" : undefined}
          />
        </div>
        <div data-auth-field="">
          <div data-auth-label-row="">
            <label htmlFor="password">Password</label>
            {isLogin && (
              <button type="button" data-auth-link="" disabled={busy} onClick={requestRecovery}>Forgot password?</button>
            )}
          </div>
          <input
            id="password"
            type="password"
            required
            minLength={isLogin ? undefined : 8}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={isLogin ? "current-password" : "new-password"}
            aria-describedby={isLogin ? undefined : "password-hint"}
          />
          {!isLogin && <p id="password-hint" data-auth-hint="">Use at least 8 characters.</p>}
        </div>
        {(error || message) && (
          <Alert id="auth-message" variant={error ? "destructive" : "default"}>
            <AlertTitle className="text-xs font-semibold">{emailNeeded ? "Email needed" : error ? "Please try again" : "Notice"}</AlertTitle>
            <AlertDescription>{error ?? message}</AlertDescription>
          </Alert>
        )}
        <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>
          {busy ? (isLogin ? "Signing in…" : "Creating account…") : isLogin ? "Sign in" : "Create account"}
        </button>
      </form>
    </AuthFrame>
  );
}
