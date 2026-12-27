"use client";

import { useState } from "react";
import { Building2, Check, ChevronDown, Loader2, Plus } from "lucide-react";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import { useLast } from "@/components/motion/motion";
import { apiRequest } from "@/lib/api-request";
import { releaseGuards, tryToLeave } from "@/lib/leave-guard";

interface WorkspaceSwitcherProps {
  workspace: Workspace;
  expanded: boolean;
  onWorkspaceSwitched?: () => void;
  className?: string;
}

export function WorkspaceSwitcher({ workspace, expanded, onWorkspaceSwitched, className }: WorkspaceSwitcherProps) {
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
    if (target.id === currentCompany.id) return;
    setBusy(true);
    setError(null);
    setSwitchingTo(target);
    const { ok, status, data } = await apiRequest("/api/workspaces/switch", "POST", { companyId: target.id });
    setBusy(false);
    if (!ok) {
      setError(status ? data.error ?? "Failed to switch workspace." : "The server did not answer. Reload the page to see which workspace is open.");
      return;
    }
    if (onWorkspaceSwitched) {
      setSwitchingTo(null);
      onWorkspaceSwitched();
    } else {
      releaseGuards();
      window.location.reload();
    }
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

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-ui="destination"
            className={className}
            aria-label={`${currentCompany.name}, switch or create workspace`}
            title={expanded ? "Switch or create workspace" : `${currentCompany.name}: switch or create workspace`}
          >
            <Building2 aria-hidden="true" />
            {expanded && (
              <>
                <span data-nav-label="" className="min-w-0 flex-1 truncate">{currentCompany.name}</span>
                <ChevronDown aria-hidden="true" className="mr-1 size-4 shrink-0 text-sidebar-muted" />
              </>
            )}
          </button>
        </DropdownMenuTrigger>

        <DropdownMenuContent side={expanded ? "top" : "right"} align={expanded ? "start" : "end"} sideOffset={8} className="w-60 bg-sidebar text-sidebar-foreground border-sidebar-border">
          <DropdownMenuLabel className="text-xs text-sidebar-muted font-normal">
            Your Workspaces
          </DropdownMenuLabel>

          {workspaces.map((ws) => {
            const isCurrent = ws.id === currentCompany.id;
            return (
              <DropdownMenuItem
                key={ws.id}
                onClick={() => tryToLeave(() => void switchWorkspace(ws))}
                className="flex items-center justify-between cursor-pointer focus:bg-sidebar-accent focus:text-sidebar-foreground"
              >
                <div className="min-w-0 pr-2">
                  <p className="truncate font-medium text-sm">{ws.name}</p>
                  <p className="text-xs text-sidebar-muted capitalize">{ws.role}</p>
                </div>
                {isCurrent && <Check className="size-4 text-brand-teal shrink-0" />}
              </DropdownMenuItem>
            );
          })}

          <DropdownMenuSeparator className="bg-sidebar-border" />

          <DropdownMenuItem
            onClick={() => { setError(null); setCreateDialogOpen(true); }}
            className="cursor-pointer text-brand-teal focus:bg-brand-teal/10 focus:text-brand-teal font-medium"
          >
            <Plus className="mr-2 size-4" />
            Create New Workspace
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog busy={busy} open={Boolean(switchingTo)} onOpenChange={(open) => { if (!open) setSwitchingTo(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{error ? "Workspace not switched" : `Switching to ${destination?.name}…`}</DialogTitle>
            <DialogDescription role={error ? "alert" : undefined}>{error ?? "This page reloads when it is ready."}</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>

      <Dialog busy={busy} unsaved={Boolean(newWorkspaceName.trim())} open={createDialogOpen} onOpenChange={(open) => { setCreateDialogOpen(open); setNewWorkspaceName(""); }}>
        <DialogContent className="sm:max-w-md">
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
              <Button
                type="submit"
                disabled={busy || !newWorkspaceName.trim()}
                className="bg-brand-teal text-white hover:bg-brand-teal/90"
              >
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
}
