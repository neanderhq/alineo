"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { Cycle, Workspace } from "@/app/types";
import { apiRequest, requestJson, savedMessage } from "@/lib/api-request";
import { askBefore, releaseGuards } from "@/lib/leave-guard";

export type Feedback = { tone: "success" | "error"; message: string } | null;

interface WorkspaceContextType {
  workspace: Workspace | null;
  loading: boolean;
  /** What pages last loaded, so returning to one shows it at once while it refreshes. */
  pageData: Map<string, unknown>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  feedback: Feedback;
  setFeedback: (feedback: Feedback) => void;
  selectedCycleId: string;
  setSelectedCycleId: (id: string | ((curr: string) => string)) => void;
  selectedCycle: Cycle | undefined;
  selectedOpenCycle: Cycle | undefined;
  teamCount: number | null;
  /** False when it could not refresh. The page keeps what it has, and the caller says so. */
  loadWorkspace: () => Promise<boolean>;
  send: (url: string, method: string, body?: unknown, successMessage?: string, slow?: { limit: number; unconfirmed: string }) => Promise<any>;
  exportCycle: () => void;
  logout: () => void;
  signingOut: boolean;
  canManage: boolean;
  isAdmin: boolean;
}

const WorkspaceContext = createContext<WorkspaceContextType | null>(null);

export function useWorkspace() {
  const context = useContext(WorkspaceContext);
  if (!context) {
    throw new Error("useWorkspace must be used within a WorkspaceProvider");
  }
  return context;
}

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pageData] = useState(() => new Map<string, unknown>());
  const [selectedCycleId, setSelectedCycleId] = useState("");
  const [teamCount, setTeamCount] = useState<number | null>(null);

  const loadWorkspace = useCallback(async () => {
    const { ok, status, data } = await apiRequest("/api/workspace", "GET");
    if (status === 401) return true;
    if (status === 403) {
      releaseGuards();
      window.location.href = "/deactivated";
      return true;
    }
    if (!ok || !Array.isArray(data.cycles)) return false;
    const loaded = data as unknown as Workspace;
    setWorkspace(loaded);
    setSelectedCycleId((currentSelected) => {
      if (currentSelected && loaded.cycles.some((cycle) => cycle.id === currentSelected)) {
        return currentSelected;
      }
      return loaded.cycles[0]?.id ?? "";
    });
    return true;
  }, []);

  useEffect(() => {
    void loadWorkspace().then((loaded) => {
      if (!loaded) setFeedback({ tone: "error", message: "Could not load the workspace. Check your connection and reload the page." });
      setLoading(false);
    });
  }, [loadWorkspace]);

  const workspaceRole = workspace?.company.role;
  useEffect(() => {
    if (workspaceRole !== "admin" && workspaceRole !== "manager") return;
    let cancelled = false;
    fetch("/api/teams", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!cancelled && Array.isArray(data?.teams)) setTeamCount(data.teams.length);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [workspaceRole]);

  const cycles = workspace?.cycles ?? [];
  // A cycle that was just created is not listed yet if the refresh failed.
  const selectedCycle = cycles.find((cycle) => cycle.id === selectedCycleId) ?? cycles[0];
  const selectedOpenCycle = selectedCycle?.status === "open" ? selectedCycle : undefined;

  async function send(url: string, method: string, body?: unknown, successMessage = "Saved.", slow?: { limit: number; unconfirmed: string }) {
    setBusy(true);
    setFeedback(null);
    try {
      const { ok, status, data } = await apiRequest(url, method, body, slow?.limit);
      if (status === 401) return null;
      if (!ok) {
        const message = data.error ?? "Request failed.";
        setFeedback({ tone: "error", message: status ? `${status}: ${message}` : slow?.unconfirmed ?? message });
        if (status === 409) await loadWorkspace();
        // It may have gone through, so the page behind the form shows what is really saved.
        else if (!status) void loadWorkspace();
        return null;
      }
      setFeedback({ tone: "success", message: savedMessage(successMessage, await loadWorkspace()) });
      return data;
    } finally {
      setBusy(false);
    }
  }

  // The server builds the CSV from goals this person can see, so hidden goals never reach the file.
  function exportCycle() {
    if (!selectedCycle) return;
    const link = document.createElement("a");
    link.href = `/api/exports/goals?cycleId=${encodeURIComponent(selectedCycle.id)}`;
    link.download = "";
    link.click();
  }

  async function logout() {
    setBusy(true);
    setSigningOut(true);
    setFeedback(null);
    const { ok } = await requestJson("/api/auth/sign-out", "POST", {});
    setBusy(false);
    setSigningOut(false);
    if (!ok) {
      setFeedback({ tone: "error", message: "Signing out failed - please try again" });
      return;
    }
    pageData.clear();
    releaseGuards();
    window.location.href = "/";
  }

  const canManage = workspace?.company.role === "admin" || workspace?.company.role === "manager";
  const isAdmin = workspace?.company.role === "admin";

  return (
    <WorkspaceContext.Provider
      value={{
        workspace,
        loading,
        pageData,
        busy,
        setBusy,
        feedback,
        setFeedback,
        selectedCycleId,
        setSelectedCycleId,
        selectedCycle,
        selectedOpenCycle,
        teamCount,
        loadWorkspace,
        send,
        exportCycle,
        logout: () => askBefore(() => void logout()),
        signingOut,
        canManage,
        isAdmin,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}
