"use client";

import { useState } from "react";
import Image from "next/image";
import {
  ArrowRight,
  Lock,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Mode = "login" | "signup";

export function AuthScreen({ initialNotice = null }: { initialNotice?: string | null }) {
  const [authOpen, setAuthOpen] = useState(Boolean(initialNotice));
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
      setError(null);
      setMessage(null);
      }
  }


  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col justify-between">
      {/* Top Navigation */}
      <header className="sticky top-0 z-40 w-full border-b border-border/60 bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-end px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setMode("login");
                setAuthOpen(true);
              }}
            >
              Sign in
            </Button>
            <Button
              size="sm"
              onClick={() => { setMode("login"); setAuthOpen(true); }}
              disabled={busy}
            >
              Open workspace
            </Button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="relative flex-1 overflow-hidden py-10 md:py-16 flex items-center">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 w-full">
          <div className="grid gap-12 lg:grid-cols-12 lg:items-center">
            {/* Hero Left Column: Copy & Value Proposition */}
            <div className="lg:col-span-5 space-y-6 text-left">
              <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
                Align your entire company on what truly matters.
              </h1>

              <p className="text-lg text-muted-foreground">
                Connect strategic vision with everyday execution. Featuring loop-free goal hierarchies,
                deterministic 0–100% progress math, and an immutable append-only check-in ledger.
              </p>

              {/* Action Buttons */}
              <div className="pt-2 flex items-center gap-3">
                <Button
                  size="lg"
                  onClick={() => {
                    setMode("login");
                    setAuthOpen(true);
                  }}
                >
                  Sign in to workspace
                  <ArrowRight aria-hidden="true" />
                </Button>
              </div>
            </div>

            {/* Hero Right Column: okrhome.png Image Showcase */}
            <div className="lg:col-span-7">
              <div className="relative rounded-2xl border border-border/80 bg-card shadow-2xl overflow-hidden ring-1 ring-border/50 transition-all hover:shadow-3xl">
                {/* Browser Window Header */}
                <div className="flex items-center justify-between px-4 py-2.5 border-b border-border/60 bg-muted/40 backdrop-blur-xs">
                  <div className="flex items-center gap-1.5">
                    <div className="h-3 w-3 rounded-full bg-border" />
                    <div className="h-3 w-3 rounded-full bg-border" />
                    <div className="h-3 w-3 rounded-full bg-border" />
                  </div>
                  <div className="flex items-center gap-2 rounded-md bg-background/80 px-3 py-1 text-xs text-muted-foreground border border-border/60">
                    <Lock className="size-3" aria-hidden="true" />
                    <span>Alineo / Dashboard</span>
                  </div>
                  <div className="w-10" />
                </div>

                {/* Dashboard Image */}
                <div className="relative bg-muted/20">
                  <Image
                    src="/okrhome.png"
                    alt="Alineo Dashboard"
                    width={3016}
                    height={1720}
                    priority
                    className="w-full h-auto object-contain block"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* Minimal Footer */}
      <footer className="border-t border-border/80 py-5 text-xs text-muted-foreground bg-background">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-foreground">Alineo</span>
            <span>· OKR workspace</span>
          </div>

          <div className="flex items-center gap-4 text-xs">
            <span>Sign in with your workspace credentials.</span>
          </div>
        </div>
      </footer>

      {/* Authentication Modal Dialog */}
      <Dialog open={authOpen} onOpenChange={setAuthOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {mode === "login" ? "Sign in to Alineo" : "Create your Alineo account"}
            </DialogTitle>
            <DialogDescription>
              {mode === "login"
                ? "Enter your workspace email and password."
                : "Verify your work email to create or join a workspace."}
            </DialogDescription>
          </DialogHeader>

          <div className="mt-2">
            <Tabs defaultValue="login" value={mode} onValueChange={switchMode}>
              <TabsList className="grid w-full grid-cols-2 mb-4">
                <TabsTrigger value="login">Sign in</TabsTrigger>
                <TabsTrigger value="signup">Sign up</TabsTrigger>
              </TabsList>

              <TabsContent value="login">
                <form className="grid gap-3" onSubmit={submit}>
                  <Field>
                    <FieldLabel htmlFor="email">Email address</FieldLabel>
                    <Input
                      id="email"
                      type="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      autoComplete="email"
                      placeholder="name@company.com"
                    />
                  </Field>
                  <Field>
                    <div className="flex items-center justify-between">
                      <FieldLabel htmlFor="password">Password</FieldLabel>
                      <button
                        type="button"
                        onClick={requestRecovery}
                        disabled={busy || !email}
                        className="touch-target text-sm underline-offset-4 hover:underline disabled:opacity-50"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <Input
                      id="password"
                      type="password"
                      required
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      autoComplete="current-password"
                      placeholder="••••••••"
                    />
                  </Field>
                  <Button
                    type="submit"
                    disabled={busy}
                    className="mt-1 w-full"
                  >
                    {busy ? "Signing in…" : "Sign in"}
                  </Button>
                </form>
              </TabsContent>

              <TabsContent value="signup">
                <form className="grid gap-3" onSubmit={submit}>
                  <Field>
                    <FieldLabel htmlFor="name">Full name</FieldLabel>
                    <Input
                      id="name"
                      required
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      autoComplete="name"
                      placeholder="Jane Doe"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="signup-email">Work email</FieldLabel>
                    <Input
                      id="signup-email"
                      type="email"
                      required
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      autoComplete="email"
                      placeholder="jane@company.com"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="signup-password">Password (min 8 chars)</FieldLabel>
                    <Input
                      id="signup-password"
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      autoComplete="new-password"
                      placeholder="••••••••"
                    />
                  </Field>
                  <Button
                    type="submit"
                    disabled={busy}
                    className="mt-1 w-full"
                  >
                    {busy ? "Creating account…" : "Create account"}
                  </Button>
                </form>
              </TabsContent>
            </Tabs>

            {(error || message) && (
              <div className="mt-3">
                <Alert variant={error ? "destructive" : "default"}>
                  <AlertTitle className="text-xs font-semibold">
                    {error ? "Please try again" : "Notice"}
                  </AlertTitle>
                  <AlertDescription>{error ?? message}</AlertDescription>
                </Alert>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
