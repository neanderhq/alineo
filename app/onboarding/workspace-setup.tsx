"use client";

import { useState, type FormEvent } from "react";
import { AuthFrame } from "@/components/auth/auth-frame";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { SignOutButton } from "../deactivated/sign-out-button";

export function WorkspaceSetup() {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function create(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const response = await fetch("/api/workspaces", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, first: true }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error ?? "Could not create your workspace. Try again.");
      }
      window.location.assign("/dashboard");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not create your workspace. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title="Create your workspace"
      description="Name your company workspace. You’ll start as the admin with an open cycle for this quarter."
      options={<SignOutButton action="secondary" />}
    >
      <form data-auth-form="" onSubmit={create}>
        <div data-auth-field="">
          <label htmlFor="workspace-name">Workspace name</label>
          <input id="workspace-name" value={name} onChange={event => setName(event.target.value)}
            autoComplete="organization" minLength={2} maxLength={60} required autoFocus
            aria-invalid={Boolean(error)} aria-describedby={error ? "workspace-error" : undefined} />
        </div>
        {error && <Alert id="workspace-error" variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <button type="submit" data-action="primary" disabled={busy} aria-busy={busy}>{busy ? "Creating workspace…" : "Create workspace"}</button>
      </form>
      <p data-auth-hint="">Joining another company? Open the invitation from your administrator.</p>
    </AuthFrame>
  );
}
