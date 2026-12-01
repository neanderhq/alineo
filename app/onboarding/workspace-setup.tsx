"use client";

import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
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

  return <main className="grid min-h-dvh place-items-center bg-auth-canvas p-4">
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle><h1 className="text-2xl">Create your workspace</h1></CardTitle>
        <CardDescription>Name your company workspace. You’ll start as the admin with an open cycle for this quarter.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={create} className="space-y-4">
          <Field>
            <FieldLabel htmlFor="workspace-name">Workspace name</FieldLabel>
            <Input id="workspace-name" value={name} onChange={event => setName(event.target.value)}
              autoComplete="organization" minLength={2} maxLength={60} required autoFocus
              aria-invalid={Boolean(error)} aria-describedby={error ? "workspace-error" : undefined} />
          </Field>
          {error && <Alert id="workspace-error" variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          <Button type="submit" className="w-full" disabled={busy}>{busy ? "Creating workspace…" : "Create workspace"}</Button>
        </form>
        <p className="text-sm text-muted-foreground">Joining another company? Open the invitation from your administrator.</p>
        <SignOutButton redirectTo="/" label="Sign out" variant="outline" />
      </CardContent>
    </Card>
  </main>;
}
