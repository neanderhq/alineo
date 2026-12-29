"use client";

import { useState } from "react";
import { Check, Loader2, Plus } from "lucide-react";
import type { Workspace } from "@/app/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import { useLast } from "@/components/motion/closing";
import { apiRequest } from "@/lib/api-request";
import { askBefore, releaseGuards } from "@/lib/leave-guard";
import { returnFocusTo } from "./return-focus";

/** The menu item that opened the dialog is gone, so focus goes to the workspace on top of the panel in view. */
function focusCard(event: Event) {
  event.preventDefault();
  returnFocusTo([...document.querySelectorAll<HTMLElement>("[data-side-home]")].findLast((card) => card.offsetWidth) ?? null);
}

/** The menu of the workspace on top of the panel, and the dialogs it opens. They stay outside the menu, which closes first. */
export function useWorkspaceSwitcher(workspace: Workspace) {
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Switching reloads the page, so nothing else can be started until it answers.
  const [switchingTo, setSwitchingTo] = useState<{ id: string; name: string } | null>(null);
  const destination = useLast(switchingTo);

  const currentCompany = workspace.company;
  const workspaces = workspace.workspaces && workspace.workspaces.length > 0
    ? workspace.workspaces
    : [currentCompany];

  async function switchWorkspace(target: { id: string; name: string }) {
    setBusy(true);
    setError(null);
    setSwitchingTo(target);
    const { ok, status, data } = await apiRequest("/api/workspaces/switch", "POST", { companyId: target.id });
    setBusy(false);
    if (!ok) {
      setError(status ? data.error ?? "Failed to switch workspace." : "The server did not answer. Reload the page to see which workspace is open.");
      return;
    }
    releaseGuards();
    window.location.reload();
  }

  async function handleCreateWorkspace(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !newWorkspaceName.trim()) return;
    setBusy(true);
    setError(null);
    const { ok, data } = await apiRequest("/api/workspaces", "POST", { name: newWorkspaceName.trim() });
    setBusy(false);
    if (!ok) {
      setError(data.error ?? "Could not create workspace.");
      return;
    }
    setCreateDialogOpen(false);
    setNewWorkspaceName("");
    releaseGuards();
    window.location.reload();
  }

  const menu = (
    <DropdownMenuContent align="start" sideOffset={8} className="w-60">
      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Your Workspaces</DropdownMenuLabel>
      {workspaces.map((ws) => {
        const isCurrent = ws.id === currentCompany.id;
        return (
          <DropdownMenuItem key={ws.id} onClick={() => { if (!isCurrent) askBefore(() => void switchWorkspace(ws)); }} className="justify-between">
            <div className="min-w-0 pr-2">
              <p className="truncate text-sm font-medium">{ws.name}</p>
              <p className="text-xs capitalize text-muted-foreground">{ws.role}</p>
            </div>
            {isCurrent && <Check aria-hidden="true" className="text-primary" />}
          </DropdownMenuItem>
        );
      })}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => askBefore(() => { setError(null); setCreateDialogOpen(true); })}>
        <Plus aria-hidden="true" />
        Create New Workspace
      </DropdownMenuItem>
    </DropdownMenuContent>
  );

  const dialogs = (
    <>
      <Dialog busy={busy} open={Boolean(switchingTo)} onOpenChange={(open) => { if (!open) setSwitchingTo(null); }}>
        <DialogContent className="sm:max-w-md" onCloseAutoFocus={focusCard}>
          <DialogHeader>
            <DialogTitle>{error ? "Workspace not switched" : `Switching to ${destination?.name}…`}</DialogTitle>
            <DialogDescription role={error ? "alert" : undefined}>{error ?? "This page reloads when it is ready."}</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>

      <Dialog busy={busy} unsaved={Boolean(newWorkspaceName.trim())} open={createDialogOpen} onOpenChange={(open) => { setCreateDialogOpen(open); setNewWorkspaceName(""); }}>
        <DialogContent className="sm:max-w-md" onCloseAutoFocus={focusCard}>
          <form onSubmit={handleCreateWorkspace}>
            <DialogHeader>
              <DialogTitle>Create New Workspace</DialogTitle>
              <DialogDescription>
                Set up an isolated workspace for a new company or division. You will be the primary Admin.
              </DialogDescription>
            </DialogHeader>

            <div className="py-4 space-y-4">
              <Field>
                <FieldLabel htmlFor="workspace-name">Workspace / Company Name</FieldLabel>
                <Input
                  id="workspace-name"
                  required
                  minLength={2}
                  maxLength={60}
                  value={newWorkspaceName}
                  onChange={(event) => setNewWorkspaceName(event.target.value)}
                  placeholder="e.g. Acme Corp or Growth Division"
                  className="mt-1"
                  autoFocus
                />
              </Field>

              {error && (
                <p role="alert" className="text-xs text-destructive font-medium">{error}</p>
              )}
            </div>

            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
              <Button type="submit" disabled={busy || !newWorkspaceName.trim()}>
                {busy ? (
                  <>
                    <Loader2 data-loader="spin" className="mr-2 size-4" />
                    Creating…
                  </>
                ) : (
                  "Create Workspace"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );

  return { menu, dialogs };
}
