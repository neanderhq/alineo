"use client";

import React from "react";
import Image from "next/image";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AppLoader } from "@/components/motion/motion";
import { errorTitle } from "@/lib/api-request";
import { LeaveQuestion } from "./leave-question";
import { useWorkspace, WorkspaceProvider } from "./workspace-context";
import { WorkspaceShell } from "./workspace-shell";

function DashboardShellContent({ children }: { children: React.ReactNode }) {
  const { workspace, feedback, logout, signingOut, loading } = useWorkspace();

  if (!workspace && loading) {
    return <AppLoader mark={<Image src="/product-mark.svg" alt="" width={32} height={32} priority />} label="Loading your workspace" />;
  }

  if (!workspace) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-6 bg-background">
        {feedback?.tone === "error" ? (
          <Alert variant="destructive" className="max-w-md">
            <AlertTitle>Unable to load workspace</AlertTitle>
            <AlertDescription>{feedback.message}</AlertDescription>
          </Alert>
        ) : (
          <p className="text-muted-foreground">No workspace data found.</p>
        )}
      </div>
    );
  }

  return (
    <WorkspaceShell workspace={workspace} onSignOut={logout} signingOut={signingOut} notice={feedback && (
        <Alert variant={feedback.tone === "error" ? "destructive" : "default"} className="mb-6">
          <AlertTitle>{feedback.tone === "error" ? errorTitle(feedback.message, "Action blocked") : "Done"}</AlertTitle>
          <AlertDescription>{feedback.message}</AlertDescription>
        </Alert>
      )}>
      {children}
    </WorkspaceShell>
  );
}

export function DashboardShell({ children }: { children: React.ReactNode }) {
  return (
    <WorkspaceProvider>
      <DashboardShellContent>{children}</DashboardShellContent>
      <LeaveQuestion />
    </WorkspaceProvider>
  );
}
