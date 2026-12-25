"use client";

import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";

export function SignOutButton({ redirectTo = "/", label = "Sign out", action = "primary" }: {
  redirectTo?: string;
  label?: string;
  action?: "primary" | "secondary";
}) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function signOut() {
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) {
        setFeedback("Signing out failed - please try again");
        return;
      }
      window.location.href = redirectTo;
    } catch {
      setFeedback("Signing out failed - please try again");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" data-action={action} onClick={signOut} disabled={busy} aria-busy={busy}>
        {busy ? "Signing out…" : label}
      </button>
      {feedback && (
        <Alert variant="destructive">
          <AlertDescription>{feedback}</AlertDescription>
        </Alert>
      )}
    </>
  );
}
