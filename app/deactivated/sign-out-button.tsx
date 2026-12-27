"use client";

import { useState } from "react";
import { requestJson } from "@/lib/api-request";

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
    const { ok } = await requestJson("/api/auth/sign-out", "POST", {});
    setBusy(false);
    if (ok) window.location.href = redirectTo;
    else setFeedback("Signing out failed - please try again");
  }

  return (
    <>
      {feedback && <p data-auth-message="error" role="alert">{feedback}</p>}
      <button type="button" data-action={action} onClick={signOut} disabled={busy} aria-busy={busy}>
        {busy ? "Signing out…" : label}
      </button>
    </>
  );
}
