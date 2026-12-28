"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Archive,
  ArchiveRestore,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  BellRing,
  Download,
  History,
  List,
  MessageSquareWarning,
  MoreHorizontal,
  MoreVertical,
  Network,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Send,
  Target,
} from "lucide-react";
import { savedMessage } from "@/lib/api-request";
import { goalTone } from "@/lib/status";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { CheckInModal } from "@/components/okr/check-in-modal";
import { ImportExportPanel } from "@/components/okr/import-export-panel";
import { ApprovalBadge, GoalSheet, PersonCell } from "@/components/okr/goal-sheet";
import { formatDate } from "@/lib/dates";
import { levelIcons, levelLabels, progressTone, statusLabels } from "@/components/okr/goal-utils";
import { KeyResultDialog } from "@/components/okr/key-result-dialog";
import { KeyResultHistoryDialog } from "@/components/okr/key-result-history-dialog";
import { KeepWhileClosing, useLast } from "@/components/motion/closing";
import { PanelEnter, SlideMark } from "@/components/motion/motion";
import { OPEN_GOAL_EVENT } from "@/components/okr/notifications";
import { Progress } from "@/components/okr/progress";
import { useWorkspace } from "@/components/okr/workspace-context";
import { PageHeading } from "@/components/shell/app-shell";
import type { CheckInEntry, GoalStatus, KeyResult, Objective } from "@/app/types";
import { cn } from "@/lib/utils";

const ALL = "all";
const ARCHIVED = "archived";

type GoalTab = "all" | "mine" | "reports" | "team" | "company";

const tabLabels: Record<GoalTab, string> = {
  all: "All goals",
  mine: "My goals",
  reports: "My direct reports",
  team: "My team",
  company: "Company goals",
};

type SheetState = { objective: Objective | null; opener?: HTMLElement } | null;
type KeyResultDialogState = { objective: Objective; keyResult: KeyResult | null } | null;

const rowIndent = "pl-[min(var(--row-indent),1rem)] md:pl-[var(--row-indent)]";

function metricValue(value: string) {
  return Number(value).toLocaleString();
}

function ProgressCell({ value, label }: { value: number | null; label: string }) {
  if (value === null) return <span className="text-sm text-muted-foreground">No KRs</span>;
  return (
    <div className="flex items-center gap-2">
      <Progress value={value} tone={progressTone(value)} className="hidden w-24 md:block" aria-label={label} />
      <span className="text-xs font-medium tabular-nums" aria-label={label}>{Number(value.toFixed(2))}%</span>
    </div>
  );
}

export default function GoalsPage() {
  const { workspace, selectedCycle, setSelectedCycleId, busy, send, exportCycle, loadWorkspace, feedback, setFeedback, isAdmin } = useWorkspace();
  // Shown in the open dialog, where the page notice behind it cannot be seen.
  const failure = feedback?.tone === "error" ? feedback.message : null;
  const [tab, setTab] = useState<GoalTab>("mine");
  const [ownerFilter, setOwnerFilter] = useState(ALL);
  const [statusFilter, setStatusFilter] = useState(ALL);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"list" | "tree">("tree");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [justExpanded, setJustExpanded] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const createGoalButton = useRef<HTMLButtonElement>(null);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [krDialog, setKrDialog] = useState<KeyResultDialogState>(null);
  const [reviewTarget, setReviewTarget] = useState<Objective | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [archiveTarget, setArchiveTarget] = useState<Objective | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<{ id: string; title: string } | null>(null);
  const [restoreListOpen, setRestoreListOpen] = useState(false);
  const [checkIn, setCheckIn] = useState<{ keyResultId: string; correcting: CheckInEntry | null; opener: HTMLElement | null } | null>(null);
  const [historyKrId, setHistoryKrId] = useState<string | null>(null);
  const [deepLinkHandled, setDeepLinkHandled] = useState(false);

  const cycles = useMemo(
    () => [...(workspace?.cycles ?? [])].sort((left, right) => left.startDate.localeCompare(right.startDate)),
    [workspace?.cycles],
  );
  const cycleIndex = cycles.findIndex((cycle) => cycle.id === selectedCycle?.id);
  const cycleObjectives = useMemo(() => selectedCycle?.objectives ?? [], [selectedCycle]);
  const archivedObjectives = useMemo(
    () => (workspace?.archivedObjectives ?? []).filter((objective) => objective.cycleId === selectedCycle?.id),
    [workspace?.archivedObjectives, selectedCycle?.id],
  );
  const objectiveById = useMemo(
    () => new Map([...cycleObjectives, ...archivedObjectives].map((objective) => [objective.id, objective])),
    [archivedObjectives, cycleObjectives],
  );
  const childrenByParent = useMemo(() => {
    const map = new Map<string, Objective[]>();
    for (const objective of cycleObjectives) {
      if (!objective.parentObjectiveId) continue;
      map.set(objective.parentObjectiveId, [...(map.get(objective.parentObjectiveId) ?? []), objective]);
    }
    return map;
  }, [cycleObjectives]);
  const memberById = useMemo(() => new Map((workspace?.members ?? []).map((member) => [member.id, member])), [workspace?.members]);
  const cycleClosed = selectedCycle?.status === "closed";
  // Check-ins need an open cycle (drafts aren't tracked yet, closed cycles are locked).
  const checkInOpen = selectedCycle?.status === "open";

  // Notification links point at /dashboard/goals?goal=<id>; open that goal once the workspace has loaded.
  useEffect(() => {
    if (!workspace || deepLinkHandled) return;
    setDeepLinkHandled(true);
    const goalId = new URLSearchParams(window.location.search).get("goal");
    if (!goalId) return;
    const cycle = workspace.cycles.find((candidate) => candidate.objectives.some((objective) => objective.id === goalId));
    const objective = cycle?.objectives.find((candidate) => candidate.id === goalId);
    if (cycle && objective) {
      setSelectedCycleId(cycle.id);
      setSheet({ objective });
    }
  }, [workspace, deepLinkHandled, setSelectedCycleId]);

  // The notification bell asks an already-open Goals page to show a goal.
  useEffect(() => {
    const onOpenGoal = (event: Event) => {
      const goalId = (event as CustomEvent<string>).detail;
      const cycle = workspace?.cycles.find((candidate) => candidate.objectives.some((objective) => objective.id === goalId));
      const objective = cycle?.objectives.find((candidate) => candidate.id === goalId);
      if (cycle && objective) {
        setSelectedCycleId(cycle.id);
        setSheet({ objective });
      }
    };
    window.addEventListener(OPEN_GOAL_EVENT, onOpenGoal);
    return () => window.removeEventListener(OPEN_GOAL_EVENT, onOpenGoal);
  }, [workspace, setSelectedCycleId]);

  useEffect(() => {
    setPage(1);
  }, [tab, ownerFilter, statusFilter, search, view, selectedCycle?.id, rowsPerPage]);

  const filtered = useMemo(() => {
    if (!workspace) return [];
    const user = workspace.user;
    const reports = new Set(user.directReportIds);
    const myTeams = new Set(user.teamIds);
    const query = search.trim().toLowerCase();
    const archivedSelected = statusFilter === ARCHIVED;
    return (archivedSelected ? archivedObjectives : cycleObjectives).filter((objective) => {
      if (tab === "mine" && objective.ownerId !== user.id) return false;
      if (tab === "reports" && !(objective.ownerId && reports.has(objective.ownerId))) return false;
      if (tab === "team") {
        const ownerTeams = objective.ownerId ? memberById.get(objective.ownerId)?.teamIds ?? [] : [];
        const sharesTeam = (objective.teamId && myTeams.has(objective.teamId)) || ownerTeams.some((teamId) => myTeams.has(teamId));
        if (!sharesTeam) return false;
      }
      if (tab === "company" && objective.level !== "company") return false;
      if (ownerFilter !== ALL && objective.ownerId !== ownerFilter) return false;
      if (!archivedSelected && statusFilter === "pending_approval") {
        if (objective.approvalStatus !== "pending") return false;
      } else if (!archivedSelected && statusFilter !== ALL && objective.status !== statusFilter) return false;
      if (query && !objective.title.toLowerCase().includes(query) && !objective.keyResults.some((keyResult) => keyResult.title.toLowerCase().includes(query))) return false;
      return true;
    });
  }, [workspace, archivedObjectives, cycleObjectives, tab, ownerFilter, statusFilter, search, memberById]);

  // Tree view nests matching goals under a matching parent; list view shows every match flat.
  const topLevel = useMemo(() => {
    if (view === "list") return filtered;
    const ids = new Set(filtered.map((objective) => objective.id));
    return filtered.filter((objective) => !objective.parentObjectiveId || !ids.has(objective.parentObjectiveId));
  }, [filtered, view]);

  const pageCount = Math.max(1, Math.ceil(topLevel.length / rowsPerPage));
  const currentPage = Math.min(page, pageCount);
  const pageRows = topLevel.slice((currentPage - 1) * rowsPerPage, currentPage * rowsPerPage);

  const cycleKeyResults = cycleObjectives.flatMap((objective) => objective.keyResults);
  const reviewing = useLast(reviewTarget);
  const archiving = useLast(archiveTarget);
  const restoring = useLast(restoreTarget);

  function toggleExpanded(id: string) {
    setJustExpanded(id);
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function openCheckIn(keyResult: KeyResult, opener: HTMLElement | null, correcting: CheckInEntry | null = null) {
    setCheckIn({ keyResultId: keyResult.id, correcting, opener });
  }

  async function approval(objective: Objective, action: "submit" | "approve" | "request_changes", note = "") {
    const messages = { submit: "Goal submitted for approval.", approve: "Goal approved.", request_changes: "Changes requested from the goal owner." };
    return send(`/api/objectives/${objective.id}/approval`, "POST", { action, note }, messages[action]);
  }

  async function confirmRequestChanges() {
    if (!reviewTarget) return;
    const done = await approval(reviewTarget, "request_changes", reviewNote);
    if (done) {
      setReviewTarget(null);
      setReviewNote("");
    }
  }

  async function confirmArchive() {
    if (!archiveTarget) return;
    const latest = objectiveById.get(archiveTarget.id) ?? archiveTarget;
    const done = await send(`/api/objectives/${latest.id}`, "PATCH", { version: latest.version, archived: true }, "Goal archived.");
    if (done) setArchiveTarget(null);
  }

  async function confirmRestore() {
    if (!restoreTarget) return;
    const done = await send(`/api/objectives/${restoreTarget.id}/restore`, "POST", undefined, "Goal restored.");
    if (done) setRestoreTarget(null);
  }

  // Admins and anyone above the owner in the reporting chain can ask them for a check-in (the server re-checks).
  function canRequestCheckIn(ownerId: string | null) {
    const me = workspace?.user.id;
    if (!ownerId || !me || ownerId === me || !memberById.get(ownerId)?.isActive) return false;
    if (isAdmin) return true;
    const seen = new Set<string>();
    for (let managerId = memberById.get(ownerId)?.managerId ?? null; managerId && !seen.has(managerId); managerId = memberById.get(managerId)?.managerId ?? null) {
      if (managerId === me) return true;
      seen.add(managerId);
    }
    return false;
  }

  async function requestCheckIn(target: { objectiveId: string } | { keyResultId: string }, ownerName: string) {
    const data = await send("/api/reminders/request", "POST", target, `Check-in requested from ${ownerName}.`);
    if (data && !data.created) setFeedback({ tone: "success", message: `${ownerName} was already asked to check in on this today.` });
  }

  function goalActions(objective: Objective) {
    const writable = !cycleClosed;
    const canRequest = checkInOpen && objective.status === "active" && canRequestCheckIn(objective.ownerId);
    const canSubmit = writable && objective.canEdit && (
      objective.approvalStatus === "changes_requested" || (objective.approvalStatus === "not_required" && Boolean(selectedCycle?.requireApproval))
    );
    const canReview = writable && objective.canApprove && objective.approvalStatus === "pending";
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button id={`goal-actions-${objective.id}`} variant="ghost" size="icon-sm" aria-label={`Actions for ${objective.title}`}><MoreVertical /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={() => setSheet({ objective, opener: document.getElementById(`goal-actions-${objective.id}`) ?? undefined })}>
            <Pencil /> {writable && objective.canEdit ? "Edit" : "View details"}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!writable || !objective.canEdit} onSelect={() => setKrDialog({ objective, keyResult: null })}>
            <Plus /> Add key result
          </DropdownMenuItem>
          {canRequest && objective.owner && (
            <DropdownMenuItem disabled={busy} onSelect={() => void requestCheckIn({ objectiveId: objective.id }, objective.owner!.name)}>
              <BellRing /> Request check-in
            </DropdownMenuItem>
          )}
          {(canSubmit || canReview) && <DropdownMenuSeparator />}
          {canSubmit && (
            <DropdownMenuItem disabled={busy} onSelect={() => void approval(objective, "submit")}>
              <Send /> Submit for approval
            </DropdownMenuItem>
          )}
          {canReview && (
            <>
              <DropdownMenuItem disabled={busy} onSelect={() => void approval(objective, "approve")}>
                <CheckCircle2 /> Approve
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy} onSelect={() => { setFeedback(null); setReviewNote(""); setReviewTarget(objective); }}>
                <MessageSquareWarning /> Request changes
              </DropdownMenuItem>
            </>
          )}
          {writable && objective.canManage && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={busy} onSelect={() => { setFeedback(null); setArchiveTarget(objective); }}>
                <Archive /> Archive
              </DropdownMenuItem>
            </>
          )}
          {Boolean(objective.archivedAt) && objective.canManage && (
            <DropdownMenuItem disabled={busy} onSelect={() => { setFeedback(null); setRestoreTarget(objective); }}>
              <RotateCcw /> Restore
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  function renderKeyResultRow(objective: Objective, keyResult: KeyResult, depth: number) {
    const progress = Number(keyResult.progress);
    const writable = !cycleClosed;
    // The key result's owner, or the goal owner when it has none, is who gets asked.
    const krOwnerId = keyResult.ownerId ?? objective.ownerId;
    const krOwner = krOwnerId ? memberById.get(krOwnerId) : undefined;
    const krRequestOwner = checkInOpen && objective.status === "active" && progress < 100 && canRequestCheckIn(krOwnerId) ? krOwner : undefined;
    return (
      <TableRow key={`kr-${keyResult.id}`} data-content-enter={justExpanded === objective.id ? "" : undefined} className="bg-muted/20">
        <TableCell className="whitespace-normal">
          <div className={cn("flex items-center gap-1 md:gap-2", rowIndent)} style={{ "--row-indent": `${depth * 1.5 + 3.5}rem` } as CSSProperties}>
            <span data-row-icon="" aria-hidden="true"><Target /></span>
            <div className="min-w-0">
              <p className="text-sm [overflow-wrap:anywhere]">{keyResult.title}</p>
              <p className="text-xs text-muted-foreground tabular-nums">
                {metricValue(keyResult.current)} of {metricValue(keyResult.target)} {keyResult.unit} · baseline {metricValue(keyResult.baseline)}
              </p>
            </div>
          </div>
        </TableCell>
        <TableCell className="hidden md:table-cell">{keyResult.owner ? <PersonCell name={keyResult.owner.name} detail={keyResult.owner.jobTitle} /> : <span className="text-muted-foreground">—</span>}</TableCell>
        <TableCell className="max-md:px-2!"><ProgressCell value={progress} label={`${keyResult.title} progress`} /></TableCell>
        <TableCell className="hidden md:table-cell"><span className="text-xs text-muted-foreground">Key result</span></TableCell>
        <TableCell className="hidden tabular-nums md:table-cell">{formatDate(keyResult.dueDate)}</TableCell>
        <TableCell className="hidden tabular-nums md:table-cell">{formatDate(keyResult.updatedAt)}</TableCell>
        <TableCell className="text-right max-md:pl-0!">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button id={`key-result-actions-${keyResult.id}`} variant="ghost" size="icon-sm" aria-label={`Actions for key result ${keyResult.title}`}><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!checkInOpen || !keyResult.canCheckIn} onSelect={() => openCheckIn(keyResult, document.getElementById(`key-result-actions-${keyResult.id}`))}>
                <CheckCircle2 /> Check in
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setHistoryKrId(keyResult.id)}>
                <History /> History
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!writable || !objective.canEdit} onSelect={() => setKrDialog({ objective, keyResult })}>
                <Pencil /> Edit key result
              </DropdownMenuItem>
              <DropdownMenuItem disabled={busy || !writable || !objective.canEdit} onSelect={() => void send(`/api/key-results/${keyResult.id}/archive`, "POST", undefined, "Key result archived.")}>
                <Archive /> Archive key result
              </DropdownMenuItem>
              {krRequestOwner && (
                <DropdownMenuItem disabled={busy} onSelect={() => void requestCheckIn({ keyResultId: keyResult.id }, krRequestOwner.name)}>
                  <BellRing /> Request check-in
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>
    );
  }

  function renderGoalRows(objective: Objective, depth: number, seen: Set<string>): React.ReactNode {
    const children = view === "tree" ? (childrenByParent.get(objective.id) ?? []).filter((child) => !seen.has(child.id)) : [];
    const expandable = objective.keyResults.length > 0 || children.length > 0;
    const isExpanded = expanded.has(objective.id);
    const LevelIcon = levelIcons[objective.level];
    const progress = objective.progress === null ? null : Number(objective.progress);
    const parent = objective.parentObjectiveId ? objectiveById.get(objective.parentObjectiveId) : undefined;
    const nextSeen = new Set(seen).add(objective.id);

    return (
      <Fragment key={objective.id}>
        <TableRow data-content-enter={depth > 0 && justExpanded === objective.parentObjectiveId ? "" : undefined}>
          <TableCell className="whitespace-normal">
            <div className={cn("flex items-center gap-1 md:gap-2", rowIndent)} style={{ "--row-indent": `${depth * 1.5}rem` } as CSSProperties}>
              {expandable ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="max-md:-ml-3"
                  aria-expanded={isExpanded}
                  aria-label={`${isExpanded ? "Hide" : "Show"} key results${view === "tree" ? " and aligned goals" : ""} for ${objective.title}`}
                  onClick={() => toggleExpanded(objective.id)}
                >
                  <ChevronDown data-disclosure-icon="" className={cn(isExpanded ? "" : "-rotate-90")} />
                </Button>
              ) : (
                <span className="size-6 shrink-0" aria-hidden="true" />
              )}
              <span data-row-icon="" aria-hidden="true"><LevelIcon /></span>
              <div className="min-w-0">
                <button
                  type="button"
                  className="touch-target text-left text-sm font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={(event) => setSheet({ objective, opener: event.currentTarget })}
                >
                  {objective.title}
                </button>
                <p className="text-xs text-muted-foreground">
                  <span className="sr-only">Level: </span>{levelLabels[objective.level]}
                  {objective.team && <> · {objective.team.name}</>}
                  {view === "list" && parent && <> · aligned to “{parent.title}”</>}
                  {objective.parentRestricted && <> · aligned to a <span className="italic">Private goal</span></>}
                  {objective.copiedFromObjectiveId && <> · carried forward</>}
                </p>
                <p className="text-xs text-muted-foreground md:hidden">
                  {statusLabels[objective.status]}{objective.owner && <> · {objective.owner.name}</>}
                </p>
              </div>
            </div>
          </TableCell>
          <TableCell className="hidden md:table-cell">
            {objective.owner ? <PersonCell name={objective.owner.name} detail={objective.owner.jobTitle} /> : <span className="text-muted-foreground">Unassigned</span>}
          </TableCell>
          <TableCell className="max-md:px-2!"><ProgressCell value={progress} label={`${objective.title} progress`} /></TableCell>
          <TableCell className="hidden md:table-cell">
            <div className="flex flex-wrap gap-1">
              <Badge variant={goalTone(objective.status)}>{statusLabels[objective.status]}</Badge>
              {objective.archivedAt && <Badge variant="outline">Archived</Badge>}
              <ApprovalBadge objective={objective} />
            </div>
          </TableCell>
          <TableCell className="hidden tabular-nums md:table-cell">{formatDate(objective.dueDate)}</TableCell>
          <TableCell className="hidden tabular-nums md:table-cell">{formatDate(objective.updatedAt)}</TableCell>
          <TableCell className="text-right max-md:pl-0!">{goalActions(objective)}</TableCell>
        </TableRow>
        {isExpanded && objective.keyResults.map((keyResult) => renderKeyResultRow(objective, keyResult, depth))}
        {isExpanded && children.map((child) => renderGoalRows(child, depth + 1, nextSeen))}
      </Fragment>
    );
  }

  if (!workspace) return null;

  const owners = workspace.members.filter((member) => member.isActive);
  const createDisabledReason = !selectedCycle ? "Create a cycle first." : cycleClosed ? "This cycle is closed." : undefined;

  return (
    <div className="space-y-6">
      <PageHeading title="Goals" description="Goals and key results for the selected cycle, aligned from company down to individuals.">
        <div className="flex shrink-0 flex-wrap items-center gap-2" role="group" aria-label="Goal actions and view">
          <Button asChild variant="outline"><Link href="/dashboard/check-in-batch">Batch check-ins</Link></Button>
          <div data-slide-track="" className="flex gap-2">
          <SlideMark className="rounded-md bg-primary" />
          <Button variant={view === "list" ? "default" : "outline"} size="icon" aria-pressed={view === "list"} aria-label="List view" title="List view" onClick={() => setView("list")}>
            <List />
          </Button>
          <Button variant={view === "tree" ? "default" : "outline"} size="icon" aria-pressed={view === "tree"} aria-label="Alignment tree view" title="Alignment tree view" onClick={() => setView("tree")}>
            <Network />
          </Button>
          </div>
        </div>
      </PageHeading>

      <Tabs value={tab} onValueChange={(value) => setTab(value as GoalTab)}>
          <TabsList variant="line" aria-label="Goal views">
            {(Object.keys(tabLabels) as GoalTab[]).map((key) => (
              <TabsTrigger key={key} value={key}>{tabLabels[key]}</TabsTrigger>
            ))}
          </TabsList>

      <TabsContent value={tab}>
      <PanelEnter order={Object.keys(tabLabels).indexOf(tab)}>
      <section aria-labelledby="goals-view-title" className="space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <h2 id="goals-view-title" className="text-base">{tabLabels[tab]}</h2>
          <div className="flex items-center gap-2">
            {Boolean(selectedCycle?.archivedObjectives?.some((g) => g.canManage)) && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setRestoreListOpen(true)}
              >
                <ArchiveRestore aria-hidden="true" /> Restore archived goal
              </Button>
            )}
            <Button disabled={Boolean(createDisabledReason)} title={createDisabledReason} ref={createGoalButton} onClick={(event) => setSheet({ objective: null, opener: event.currentTarget })}>
              <Plus aria-hidden="true" /> Create goal
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="More goal options"><MoreVertical /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={!selectedCycle?.objectives.length} onSelect={exportCycle}>
                  <Download /> Export cycle as CSV
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className="flex flex-col gap-3 xl:flex-row xl:flex-wrap xl:items-end">
          <div className="flex items-center gap-1" role="group" aria-label="Cycle">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Previous cycle"
              disabled={cycleIndex <= 0}
              onClick={() => setSelectedCycleId(cycles[cycleIndex - 1].id)}
            >
              <ChevronLeft />
            </Button>
            <Select value={selectedCycle?.id ?? ""} onValueChange={setSelectedCycleId} disabled={!cycles.length}>
              <SelectTrigger className="min-w-40" aria-label="Cycle"><SelectValue placeholder="No cycles" /></SelectTrigger>
              <SelectContent>
                {cycles.map((cycle) => <SelectItem key={cycle.id} value={cycle.id}>{cycle.name} ({cycle.status})</SelectItem>)}
              </SelectContent>
            </Select>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Next cycle"
              disabled={cycleIndex === -1 || cycleIndex >= cycles.length - 1}
              onClick={() => setSelectedCycleId(cycles[cycleIndex + 1].id)}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3 xl:flex xl:flex-1 xl:flex-wrap">
            <Select value={ownerFilter} onValueChange={setOwnerFilter}>
              <SelectTrigger className="w-full xl:w-56" aria-label="Filter by owner"><SelectValue placeholder="Select an owner" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All owners</SelectItem>
                {owners.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-full xl:w-48" aria-label="Filter by status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All statuses</SelectItem>
                {(Object.keys(statusLabels) as GoalStatus[]).map((status) => <SelectItem key={status} value={status}>{statusLabels[status]}</SelectItem>)}
                <SelectItem value="pending_approval">Awaiting approval</SelectItem>
                <SelectItem value={ARCHIVED}>Archived</SelectItem>
              </SelectContent>
            </Select>
            <div className="relative xl:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search goals and key results" aria-label="Search goals and key results" className="pl-9" />
            </div>
          </div>
        </div>

        {selectedCycle && (
          <p className="text-xs text-muted-foreground">
            {formatDate(selectedCycle.startDate)} – {formatDate(selectedCycle.endDate)} · <span className="capitalize">{selectedCycle.status}</span>
            {selectedCycle.requireApproval && " · goals need manager approval"}
            {cycleClosed && " · closed cycles are read-only"}
          </p>
        )}

        <div data-panel="" className="[--avatar-size:28px]">
          <Table className="md:min-w-[60rem]">
            <TableHeader>
              <TableRow>
                <TableHead className="w-full md:w-[34%]">Goal</TableHead>
                <TableHead className="hidden md:table-cell">Owner</TableHead>
                <TableHead className="max-md:px-2!">Progress</TableHead>
                <TableHead className="hidden md:table-cell">Status</TableHead>
                <TableHead className="hidden md:table-cell">Due date</TableHead>
                <TableHead className="hidden md:table-cell">Updated</TableHead>
                <TableHead className="text-right max-md:pl-0!"><span className="max-md:sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pageRows.map((objective) => renderGoalRows(objective, 0, new Set()))}
              {!pageRows.length && (
                <TableRow>
                  <TableCell colSpan={7} className="h-28 text-center text-sm text-muted-foreground">
                    {!selectedCycle ? "No cycle yet." : cycleObjectives.length || archivedObjectives.length ? "No goals match this view and filters." : "No goals in this cycle yet."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        <nav className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-end" aria-label="Goal pagination">
          <div className="flex items-center gap-2 text-sm">
            <label htmlFor="rows-per-page" className="text-muted-foreground">Rows per page</label>
            <Select value={String(rowsPerPage)} onValueChange={(value) => setRowsPerPage(Number(value))}>
              <SelectTrigger id="rows-per-page" size="sm" className="w-20"><SelectValue /></SelectTrigger>
              <SelectContent>
                {[10, 25, 50].map((count) => <SelectItem key={count} value={String(count)}>{count}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label="First page" disabled={currentPage === 1} onClick={() => setPage(1)}><ChevronsLeft /></Button>
            <Button variant="ghost" size="icon-sm" aria-label="Previous page" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft /></Button>
            <span className="px-2 text-sm tabular-nums" aria-live="polite">Page {currentPage} of {pageCount}</span>
            <Button variant="ghost" size="icon-sm" aria-label="Next page" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}><ChevronRight /></Button>
            <Button variant="ghost" size="icon-sm" aria-label="Last page" disabled={currentPage === pageCount} onClick={() => setPage(pageCount)}><ChevronsRight /></Button>
          </div>
        </nav>
      </section>
      </PanelEnter>
      </TabsContent>
      </Tabs>

      <ImportExportPanel cycleId={selectedCycle?.id} />

      <KeepWhileClosing value={sheet}>
        {(shown, open) => selectedCycle && (
          <GoalSheet
            open={open}
            cycle={selectedCycle}
            objective={shown.objective ? objectiveById.get(shown.objective.id) ?? shown.objective : null}
            onClose={() => setSheet(null)}
            returnFocus={shown.opener ?? createGoalButton.current}
            onAddKeyResult={(objective) => setKrDialog({ objective, keyResult: null })}
            onEditKeyResult={(objective, keyResult) => setKrDialog({ objective, keyResult })}
          />
        )}
      </KeepWhileClosing>

      <KeepWhileClosing value={krDialog}>
        {(shown, open) => {
          const objective = objectiveById.get(shown.objective.id) ?? shown.objective;
          return (
            <KeyResultDialog
              open={open}
              objective={objective}
              keyResult={objective.keyResults.find((keyResult) => keyResult.id === shown.keyResult?.id) ?? shown.keyResult}
              onClose={() => setKrDialog(null)}
            />
          );
        }}
      </KeepWhileClosing>

      <Dialog busy={busy} unsaved={Boolean(reviewNote.trim())} open={reviewTarget !== null} onOpenChange={(open) => { if (!open) setReviewTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request changes</DialogTitle>
            <DialogDescription>Tell the owner what to change in “{reviewing?.title}”. They'll be notified.</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="review-note">What needs to change</FieldLabel>
            <Textarea id="review-note" value={reviewNote} maxLength={2000} onChange={(event) => setReviewNote(event.target.value)} />
          </Field>
          {failure && <Alert variant="destructive"><AlertDescription>{failure}</AlertDescription></Alert>}
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button disabled={busy || !reviewNote.trim()} onClick={confirmRequestChanges}>Send request</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog busy={busy} open={archiveTarget !== null} onOpenChange={(open) => { if (!open) setArchiveTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive goal?</DialogTitle>
            <DialogDescription>
              “{archiving?.title}” and its key results will be archived. Goals aligned to it stay in the cycle but are no longer aligned. You can restore this goal with its key results and history at any time.
            </DialogDescription>
          </DialogHeader>
          {failure && <Alert variant="destructive"><AlertDescription>{failure}</AlertDescription></Alert>}
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button variant="destructive" disabled={busy} onClick={confirmArchive}>Archive goal</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={restoreListOpen} onOpenChange={setRestoreListOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Restore archived goal</DialogTitle>
            <DialogDescription>
              Select an archived goal to restore to this cycle with all its key results, check-in history and permissions preserved.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 max-h-72 overflow-y-auto divide-y">
            {archivedObjectives.filter((g) => g.canManage).map((goal) => (
              <div key={goal.id} className="flex items-center justify-between pt-2 pb-1 gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-sm truncate">{goal.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {goal.owner ? goal.owner.name : "Unowned"} · {goal.keyResults.length} key result{goal.keyResults.length === 1 ? "" : "s"}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setFeedback(null);
                    setRestoreListOpen(false);
                    setRestoreTarget(goal);
                  }}
                >
                  <ArchiveRestore aria-hidden="true" className="size-3.5 mr-1" /> Restore
                </Button>
              </div>
            ))}
            {!archivedObjectives.filter((g) => g.canManage).length && (
              <p className="text-sm text-muted-foreground py-4 text-center">No archived goals available to restore.</p>
            )}
          </div>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Close</Button></DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog busy={busy} open={restoreTarget !== null} onOpenChange={(open) => { if (!open) setRestoreTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore goal?</DialogTitle>
            <DialogDescription>
              “{restoring?.title}” and its key results, check-in history and permissions will be restored to active status in this cycle.
            </DialogDescription>
          </DialogHeader>
          {failure && <Alert variant="destructive"><AlertDescription>{failure}</AlertDescription></Alert>}
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button disabled={busy} onClick={confirmRestore}>Restore goal</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <KeepWhileClosing value={historyKrId}>
        {(shown, open) => {
          const keyResult = cycleKeyResults.find((candidate) => candidate.id === shown);
          return keyResult && (
            <KeyResultHistoryDialog
              open={open}
              keyResult={keyResult}
              canCorrect={checkInOpen && keyResult.canCheckIn}
              onCorrect={(entry, opener) => openCheckIn(keyResult, opener, entry)}
              returnFocus={document.getElementById(`key-result-actions-${keyResult.id}`)}
              onClose={() => setHistoryKrId(null)}
            />
          );
        }}
      </KeepWhileClosing>

      <KeepWhileClosing value={checkIn}>
        {(shown, open) => {
          const keyResult = cycleKeyResults.find((candidate) => candidate.id === shown.keyResultId);
          return keyResult && selectedCycle && (
            <CheckInModal
              open={open}
              keyResult={keyResult}
              cycle={selectedCycle}
              correcting={shown.correcting}
              onClose={() => setCheckIn(null)}
              returnFocus={shown.opener}
              onSaved={async (message) => {
                const refreshed = await loadWorkspace();
                setFeedback({ tone: "success", message: savedMessage(message, refreshed) });
              }}
              onConflict={loadWorkspace}
            />
          );
        }}
      </KeepWhileClosing>
    </div>
  );
}
