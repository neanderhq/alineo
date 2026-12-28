"use client";

import { CountBadge } from "@/components/okr/count-badge";
import { DateField } from "@/components/okr/date-field";
import { avatarColor } from "@/lib/avatar";
import { formatDate } from "@/lib/dates";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Pencil, Plus, Trash2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { Cycle, GoalLevel, GoalStatus, GoalVisibility, KeyResult, Objective } from "@/app/types";
import { apiRequest, errorTitle, savedMessage } from "@/lib/api-request";
import { approvalLabels, bothChanged, describeSaveError, initials, levelLabels, remainingEdits, selfAndDescendantIds, statusLabels } from "./goal-utils";
import { GoalComments } from "./goal-comments";
import { TheirChanges } from "./their-changes";
import { useWorkspace } from "./workspace-context";

const NONE = "none";
const HIDDEN_PARENT = "hidden-parent";

type Permission = "viewer" | "editor";

const fieldLabels: Record<Exclude<keyof GoalDraft, "access">, string> = {
  title: "Title", description: "Description", level: "Level", teamId: "Team", ownerId: "Owner",
  dueDate: "Due date", status: "Status", parentObjectiveId: "Aligned to", visibility: "Privacy",
};

interface GoalDraft {
  title: string;
  description: string;
  level: GoalLevel;
  teamId: string;
  ownerId: string;
  dueDate: string;
  status: GoalStatus;
  parentObjectiveId: string;
  visibility: GoalVisibility;
  access: { userId: string; permission: Permission }[];
}

const visibilityOptions: { value: GoalVisibility; label: string; description: string }[] = [
  { value: "company", label: "Company", description: "Anyone in the company can view this goal." },
  { value: "team", label: "Team", description: "Members of the goal's team and managers can view it." },
  { value: "restricted", label: "Restricted", description: "Only the owner, their manager, admins and people you add below can view it." },
];

function draftFrom(objective: Objective): GoalDraft {
  return {
    title: objective.title,
    description: objective.description,
    level: objective.level,
    teamId: objective.teamId ?? NONE,
    ownerId: objective.ownerId ?? NONE,
    dueDate: objective.dueDate ?? "",
    status: objective.status,
    parentObjectiveId: objective.parentRestricted ? HIDDEN_PARENT : objective.parentObjectiveId ?? NONE,
    visibility: objective.visibility,
    access: objective.access.map((entry) => ({ ...entry })),
  };
}

function idsWith(access: GoalDraft["access"], permission: Permission) {
  return access.filter((entry) => entry.permission === permission).map((entry) => entry.userId).sort();
}

function sameIds(left: string[], right: string[]) {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function sameAccess(left: GoalDraft["access"], right: GoalDraft["access"]) {
  return sameIds(idsWith(left, "viewer"), idsWith(right, "viewer")) && sameIds(idsWith(left, "editor"), idsWith(right, "editor"));
}

const permissionFor = (access: GoalDraft["access"], userId: string) => access.find((entry) => entry.userId === userId)?.permission;

function rebaseAccessEdits(
  original: GoalDraft["access"],
  edited: GoalDraft["access"],
  latest: GoalDraft["access"],
): GoalDraft["access"] {
  const originalPermissions = new Map(original.map(({ userId, permission }) => [userId, permission]));
  const editedPermissions = new Map(edited.map(({ userId, permission }) => [userId, permission]));
  const merged = new Map(latest.map(({ userId, permission }) => [userId, permission]));
  for (const userId of new Set([...originalPermissions.keys(), ...editedPermissions.keys()])) {
    const permission = editedPermissions.get(userId);
    if (permission === originalPermissions.get(userId)) continue;
    if (permission) merged.set(userId, permission);
    else merged.delete(userId);
  }
  return Array.from(merged, ([userId, permission]) => ({ userId, permission }));
}

function nullable(value: string) {
  return value === NONE || value === "" || value === HIDDEN_PARENT ? null : value;
}

function Section({
  id,
  title,
  summary,
  count,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  summary?: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="border-b">
      <h3>
        <button
          type="button"
          className="flex w-full items-center justify-between gap-3 px-6 py-4 text-left text-base font-semibold hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring"
          aria-expanded={open}
          aria-controls={`${id}-panel`}
          aria-label={count === undefined ? undefined : `${title}, ${count}`}
          onClick={onToggle}
        >
          <span className="inline-flex items-center">{title}{count !== undefined && <CountBadge value={count} />}</span>
          <span className="flex items-center gap-2 text-sm font-normal text-muted-foreground">
            {summary}
            <ChevronDown aria-hidden="true" data-disclosure-icon="" className={`size-4 ${open ? "rotate-180" : ""}`} />
          </span>
        </button>
      </h3>
      <div id={`${id}-panel`} data-disclosure={open ? "open" : "closed"} inert={!open}>
        <div>
          <div className="space-y-4 px-6 pb-6">{children}</div>
        </div>
      </div>
    </section>
  );
}

export function GoalSheet({
  open,
  cycle,
  objective,
  onClose,
  returnFocus,
  onAddKeyResult,
  onEditKeyResult,
}: {
  open: boolean;
  cycle: Cycle;
  /** Goal being edited; null creates a new goal in `cycle`. */
  objective: Objective | null;
  onClose: () => void;
  returnFocus?: HTMLElement | null;
  onAddKeyResult: (objective: Objective) => void;
  onEditKeyResult: (objective: Objective, keyResult: KeyResult) => void;
}) {
  const { workspace, canManage, loadWorkspace, setFeedback } = useWorkspace();
  const userId = workspace?.user.id ?? "";
  const isCreate = objective === null;
  const [base, setBase] = useState<{ version: number | undefined; values: GoalDraft }>(() => ({
    version: objective?.version,
    values: objective ? draftFrom(objective) : {
      title: "",
      description: "",
      level: canManage ? "team" : "individual",
      teamId: workspace?.user.teamIds[0] ?? NONE,
      ownerId: userId || NONE,
      dueDate: cycle.endDate,
      status: "active",
      parentObjectiveId: NONE,
      visibility: "company",
      access: [],
    },
  }));
  const [edits, setEdits] = useState<Partial<GoalDraft>>({});
  const draft = { ...base.values, ...edits };
  const [openSections, setOpenSections] = useState({ basics: true, privacy: isCreate, keyResults: false, comments: false });
  const [commentsOpened, setCommentsOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<"title" | "team" | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const teamTrigger = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  const [posting, setPosting] = useState(false);
  const [commentUnsent, setCommentUnsent] = useState(false);
  const [overlap, setOverlap] = useState<(keyof GoalDraft)[]>([]);
  const [accessOverlap, setAccessOverlap] = useState<string[]>([]);
  // A conflict after a save without an answer can be this person's own earlier save.
  const [unanswered, setUnanswered] = useState(false);
  const [reloadAfterConflict, setReloadAfterConflict] = useState(false);
  const [newAccessUserId, setNewAccessUserId] = useState("");
  const [newAccessPermission, setNewAccessPermission] = useState<Permission>("viewer");

  useEffect(() => {
    if (!reloadAfterConflict || !objective || objective.version === base.version) return;
    const latest = draftFrom(objective);
    const { access, ...fields } = edits;
    const mine = access && rebaseAccessEdits(base.values.access, access, latest.access);
    const changed = bothChanged(base.values, fields as Partial<GoalDraft>, latest);
    // Two private parents look the same here, so the person hears of one whenever they chose another.
    if (fields.parentObjectiveId && latest.parentObjectiveId === HIDDEN_PARENT) changed.push("parentObjectiveId");
    setOverlap((previous) => [...new Set([...previous, ...changed])]);
    if (access) {
      const changedByBoth = [...new Set([...base.values.access, ...access].map((entry) => entry.userId))].filter((id) => {
        const [before, edited, theirs] = [base.values.access, access, latest.access].map((list) => permissionFor(list, id));
        return edited !== before && theirs !== before && theirs !== edited;
      });
      setAccessOverlap((previous) => [...new Set([...previous, ...changedByBoth])]);
    }
    setEdits({ ...remainingEdits(fields as Partial<GoalDraft>, latest), ...(mine && !sameAccess(mine, latest.access) ? { access: mine } : {}) });
    setBase({ version: objective.version, values: latest });
    setReloadAfterConflict(false);
    setError(unanswered
      ? "This goal changed after your first try. It may be your own earlier save. Check the fields, and save again only if something is missing."
      : "Someone else changed this goal. Your edits are still here. Review the updated fields and save again.");
  }, [base, edits, objective, reloadAfterConflict, unanswered]);

  useEffect(() => {
    if (!openSections.basics) return;
    if (invalidField === "title") titleInput.current?.focus();
    if (invalidField === "team") teamTrigger.current?.focus();
  }, [invalidField, openSections.basics]);

  const members = useMemo(() => (workspace?.members ?? []).filter((member) => member.isActive), [workspace?.members]);
  const memberById = useMemo(() => new Map((workspace?.members ?? []).map((member) => [member.id, member])), [workspace?.members]);
  const teams = workspace?.teams ?? [];
  const parentOptions = useMemo(() => {
    const excluded = objective ? selfAndDescendantIds(cycle.objectives, objective.id) : new Set<string>();
    return cycle.objectives.filter((candidate) => !excluded.has(candidate.id));
  }, [cycle.objectives, objective]);
  const visibleParent = useMemo(
    () => (workspace?.cycles ?? []).flatMap((candidate) => candidate.objectives).find((candidate) => candidate.id === draft.parentObjectiveId),
    [workspace?.cycles, draft.parentObjectiveId],
  );

  const cycleClosed = cycle.status === "closed";
  const canEditContent = !cycleClosed && (isCreate || Boolean(objective?.canEdit));
  const canEditPrivacy = !cycleClosed && (isCreate ? canManage : Boolean(objective?.canManage));
  // Members may only draft individual goals that they own.
  const lockedToSelf = isCreate && !canManage;
  const owner = memberById.get(nullable(draft.ownerId) ?? "");
  const accessCandidates = members.filter((member) =>
    member.id !== nullable(draft.ownerId) && !draft.access.some((entry) => entry.userId === member.id)
  );

  function update<K extends keyof GoalDraft>(key: K, value: GoalDraft[K]) {
    if (key === "title" && invalidField === "title" || (key === "teamId" || key === "level" || key === "visibility") && invalidField === "team") {
      setInvalidField(null);
      setError(null);
    }
    setEdits((previous) => {
      const next = { ...previous, [key]: value };
      if (value === base.values[key] || key === "access" && sameAccess(value as GoalDraft["access"], base.values.access)) delete next[key];
      return next;
    });
  }

  function shown(key: Exclude<keyof GoalDraft, "access">) {
    const saved = base.values;
    if (key === "level") return levelLabels[saved.level];
    if (key === "status") return statusLabels[saved.status];
    if (key === "visibility") return visibilityOptions.find((option) => option.value === saved.visibility)!.label;
    if (key === "teamId") return saved.teamId === NONE ? "No team" : teams.find((team) => team.id === saved.teamId)?.name ?? "Another team";
    if (key === "ownerId") return saved.ownerId === NONE ? "No owner" : memberById.get(saved.ownerId)?.name ?? "Former member";
    if (key === "dueDate") return saved.dueDate ? formatDate(saved.dueDate) : "No date";
    if (key === "parentObjectiveId") return saved.parentObjectiveId === NONE ? "Not aligned"
      : (workspace?.cycles ?? []).flatMap((candidate) => candidate.objectives).find((candidate) => candidate.id === saved.parentObjectiveId)?.title ?? "Private goal";
    return saved[key];
  }

  const theirChanges = [
    ...overlap.filter((key) => key !== "access" && key in edits).map((key) => ({ label: fieldLabels[key as keyof typeof fieldLabels], value: shown(key as keyof typeof fieldLabels) })),
    ...accessOverlap.filter((id) => permissionFor(draft.access, id) !== permissionFor(base.values.access, id)).map((id) => {
      const permission = permissionFor(base.values.access, id);
      return { label: `Access for ${memberById.get(id)?.name ?? "Former member"}`, value: permission === "editor" ? "Editor" : permission === "viewer" ? "Viewer" : "Removed" };
    }),
  ];

  function addAccess() {
    if (!newAccessUserId) return;
    update("access", [...draft.access, { userId: newAccessUserId, permission: newAccessPermission }]);
    setNewAccessUserId("");
  }

  function buildBody() {
    const fields = {
      title: draft.title.trim(),
      description: draft.description.trim(),
      level: draft.level,
      teamId: nullable(draft.teamId),
      dueDate: draft.dueDate || null,
      status: draft.status,
      parentObjectiveId: nullable(draft.parentObjectiveId),
    };
    const privacy = {
      ownerId: nullable(draft.ownerId),
      visibility: draft.visibility,
      viewerIds: idsWith(draft.access, "viewer"),
      editorIds: idsWith(draft.access, "editor"),
    };
    if (!objective) return { cycleId: cycle.id, ...fields, ...(canEditPrivacy ? privacy : { ownerId: userId }) };

    const body: Record<string, unknown> = { version: base.version };
    const before = base.values;
    if (fields.title !== before.title) body.title = fields.title;
    if (fields.description !== before.description) body.description = fields.description;
    if (fields.level !== before.level) body.level = fields.level;
    if (fields.teamId !== nullable(before.teamId)) body.teamId = fields.teamId;
    if (fields.dueDate !== (before.dueDate || null)) body.dueDate = fields.dueDate;
    if (fields.status !== before.status) body.status = fields.status;
    // A private parent comes without its id, so compare the choices: removing it sends null too.
    if (draft.parentObjectiveId !== before.parentObjectiveId) body.parentObjectiveId = fields.parentObjectiveId;
    if (canEditPrivacy) {
      if (privacy.ownerId !== nullable(before.ownerId)) body.ownerId = privacy.ownerId;
      if (privacy.visibility !== before.visibility) body.visibility = privacy.visibility;
      if (!sameAccess(draft.access, before.access)) {
        body.viewerIds = privacy.viewerIds;
        body.editorIds = privacy.editorIds;
      }
    }
    return body;
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!open || saving) return;
    setError(null);
    setInvalidField(null);
    if (commentUnsent) {
      setOpenSections((previous) => ({ ...previous, comments: true }));
      setError("Post or clear your comment first. Saving closes this goal.");
      return;
    }
    if (!draft.title.trim()) {
      setInvalidField("title");
      titleInput.current?.focus();
      setOpenSections((previous) => ({ ...previous, basics: true }));
      setError("Give the goal a title.");
      return;
    }
    if ((draft.level === "team" || draft.visibility === "team") && nullable(draft.teamId) === null) {
      setInvalidField("team");
      teamTrigger.current?.focus();
      setOpenSections((previous) => ({ ...previous, basics: true }));
      setError(draft.level === "team" ? "Team goals need a team. Choose one under Basics." : "Choose a team under Basics before limiting privacy to that team.");
      return;
    }
    const body = buildBody();
    if (objective && Object.keys(body).length === 1) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      const result = objective
        ? await apiRequest(`/api/objectives/${objective.id}`, "PATCH", body)
        : await apiRequest("/api/objectives", "POST", body);
      if (!result.ok) {
        if (result.status === 409) {
          setError(unanswered
            ? "This goal changed after your first try. It may be your own earlier save. Try again to load the latest version."
            : "Someone else changed this goal. Your edits are still here. Try again to load the latest version.");
          setReloadAfterConflict(true);
          await loadWorkspace();
        } else {
          setError(describeSaveError(result, "goal"));
          if (!result.status) {
            setUnanswered(true);
            void loadWorkspace();
          }
        }
        return;
      }
      const refreshed = await loadWorkspace();
      setFeedback({ tone: "success", message: savedMessage(objective ? "Goal updated." : "Goal created.", refreshed) });
      onClose();
    } finally {
      setSaving(false);
    }
  }

  const visibilityLabel = visibilityOptions.find((option) => option.value === draft.visibility)?.label;

  return (
    <Dialog busy={saving || posting} unsaved={Boolean(Object.keys(edits).length || newAccessUserId) || commentUnsent} open={open} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          if (!titleInput.current || titleInput.current.disabled) return;
          event.preventDefault();
          titleInput.current.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!returnFocus?.isConnected) return;
          event.preventDefault();
          returnFocus.focus();
        }}
        data-motion="drawer"
        className="left-auto m-0 flex h-dvh max-h-dvh w-full max-w-xl flex-col gap-0 rounded-none border-y-0 border-r-0 p-0 sm:max-w-xl"
      >
        <DialogHeader className="border-b px-6 py-5 text-left">
          <DialogTitle className="text-2xl font-normal">{isCreate ? "Create goal" : "Edit goal"}</DialogTitle>
          <DialogDescription>
            {cycle.name}
            {objective && <> · version {objective.version}</>}
            {cycleClosed && " · this cycle is closed, so the goal is read-only."}
          </DialogDescription>
        </DialogHeader>

        <form className="flex min-h-0 flex-1 flex-col" onSubmit={save} noValidate>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Section
              id="goal-basics"
              title="Basics"
              summary={draft.title.trim() ? undefined : "Title required"}
              open={openSections.basics}
              onToggle={() => setOpenSections((previous) => ({ ...previous, basics: !previous.basics }))}
            >
              <Field>
                <FieldLabel htmlFor="goal-title">Title</FieldLabel>
                <Input ref={titleInput} id="goal-title" aria-invalid={invalidField === "title" || undefined} aria-describedby={invalidField === "title" ? "goal-save-error" : undefined} required maxLength={240} value={draft.title} onChange={(event) => update("title", event.target.value)} disabled={!canEditContent} />
              </Field>
              <Field>
                <FieldLabel htmlFor="goal-description">Description</FieldLabel>
                <Textarea id="goal-description" value={draft.description} onChange={(event) => update("description", event.target.value)} disabled={!canEditContent} />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="goal-level">Level</FieldLabel>
                  <Select value={draft.level} onValueChange={(value) => update("level", value as GoalLevel)} disabled={!canEditContent || lockedToSelf}>
                    <SelectTrigger id="goal-level" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {(Object.keys(levelLabels) as GoalLevel[]).map((level) => (
                        <SelectItem key={level} value={level} disabled={level === "company" && !canManage && objective?.level !== "company"}>{levelLabels[level]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="goal-team">Team</FieldLabel>
                  <Select value={draft.teamId} onValueChange={(value) => update("teamId", value)} disabled={!canEditContent}>
                    <SelectTrigger ref={teamTrigger} id="goal-team" aria-invalid={invalidField === "team" || undefined} aria-describedby={invalidField === "team" ? "goal-save-error" : undefined} className="w-full"><SelectValue placeholder="No team" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>No team</SelectItem>
                      {teams.map((team) => <SelectItem key={team.id} value={team.id}>{team.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="goal-owner">Owner</FieldLabel>
                  <Select value={draft.ownerId} onValueChange={(value) => update("ownerId", value)} disabled={!canEditPrivacy || lockedToSelf}>
                    <SelectTrigger id="goal-owner" className="w-full"><SelectValue placeholder="No owner" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>No owner</SelectItem>
                      {members.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {!isCreate && !objective?.canManage && <FieldDescription>Only the owner, managers and admins can reassign this goal.</FieldDescription>}
                </Field>
                <Field>
                  <FieldLabel htmlFor="goal-due">Due date</FieldLabel>
                  <DateField id="goal-due" label="Due date" value={draft.dueDate} onChange={(value) => update("dueDate", value)} disabled={!canEditContent} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="goal-status">Status</FieldLabel>
                  <Select value={draft.status} onValueChange={(value) => update("status", value as GoalStatus)} disabled={!canEditContent}>
                    <SelectTrigger id="goal-status" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {(Object.keys(statusLabels) as GoalStatus[]).map((status) => <SelectItem key={status} value={status}>{statusLabels[status]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="goal-parent">Aligned to</FieldLabel>
                  <Select value={draft.parentObjectiveId} onValueChange={(value) => update("parentObjectiveId", value)} disabled={!canEditContent}>
                    <SelectTrigger id="goal-parent" className="w-full"><SelectValue placeholder="Not aligned" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Not aligned</SelectItem>
                      {draft.parentObjectiveId === HIDDEN_PARENT && <SelectItem value={HIDDEN_PARENT}>Private goal</SelectItem>}
                      {draft.parentObjectiveId !== NONE && draft.parentObjectiveId !== HIDDEN_PARENT && !parentOptions.some((candidate) => candidate.id === draft.parentObjectiveId) && (
                        // The parent is outside this cycle or hidden from this person: keep the link without revealing it.
                        <SelectItem value={draft.parentObjectiveId}>{visibleParent ? `${levelLabels[visibleParent.level]} · ${visibleParent.title}` : "Private goal"}</SelectItem>
                      )}
                      {parentOptions.map((candidate) => (
                        <SelectItem key={candidate.id} value={candidate.id}>{levelLabels[candidate.level]} · {candidate.title}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldDescription>A goal can't align to itself or to one of its own child goals.</FieldDescription>
                </Field>
              </div>
            </Section>

            <Section
              id="goal-privacy"
              title="Privacy"
              summary={visibilityLabel}
              open={openSections.privacy}
              onToggle={() => setOpenSections((previous) => ({ ...previous, privacy: !previous.privacy }))}
            >
              <p className="text-sm text-muted-foreground">
                Viewers can see the goal. Editors can also edit it and its key results. Owners can edit and change privacy settings.
                The owner's manager and admins can always see the goal.
              </p>
              <RadioGroup
                value={draft.visibility}
                onValueChange={(value) => update("visibility", value as GoalVisibility)}
                disabled={!canEditPrivacy}
                aria-label="Who can view this goal"
              >
                {visibilityOptions.map((option) => (
                  <div key={option.value} className="flex items-start gap-3">
                    <RadioGroupItem id={`visibility-${option.value}`} value={option.value} className="mt-0.5" />
                    <Label htmlFor={`visibility-${option.value}`} className="block font-normal leading-snug">
                      <span className="font-semibold">{option.label}:</span> {option.description}
                    </Label>
                  </div>
                ))}
              </RadioGroup>

              <div className="space-y-3">
                <h4 className="text-sm font-medium">Additional access</h4>
                {canEditPrivacy && (
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
                    <Select value={newAccessUserId} onValueChange={setNewAccessUserId}>
                      <SelectTrigger className="w-full" aria-label="Person to add"><SelectValue placeholder="Choose a person" /></SelectTrigger>
                      <SelectContent>
                        {accessCandidates.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Select value={newAccessPermission} onValueChange={(value) => setNewAccessPermission(value as Permission)}>
                      <SelectTrigger className="w-full" aria-label="Access level for new person"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="viewer">Viewer</SelectItem>
                        <SelectItem value="editor">Editor</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button type="button" onClick={addAccess} disabled={!newAccessUserId}><Plus aria-hidden="true" /> Add</Button>
                  </div>
                )}
                <div className="rounded-lg border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Person</TableHead>
                        <TableHead className="w-32">Level</TableHead>
                        <TableHead className="w-16 text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {owner ? (
                        <TableRow>
                          <TableCell><PersonCell name={owner.name} detail={owner.jobTitle} email={owner.email} /></TableCell>
                          <TableCell>Owner</TableCell>
                          <TableCell />
                        </TableRow>
                      ) : (
                        <TableRow>
                          <TableCell colSpan={3} className="text-sm text-muted-foreground">No owner assigned.</TableCell>
                        </TableRow>
                      )}
                      {draft.access.map((entry) => {
                        const member = memberById.get(entry.userId);
                        const name = member?.name ?? "Former member";
                        return (
                          <TableRow key={entry.userId}>
                            <TableCell><PersonCell name={name} detail={member?.jobTitle ?? ""} email={member?.email ?? ""} /></TableCell>
                            <TableCell>
                              <Select
                                value={entry.permission}
                                onValueChange={(value) => update("access", draft.access.map((item) => item.userId === entry.userId ? { ...item, permission: value as Permission } : item))}
                                disabled={!canEditPrivacy}
                              >
                                <SelectTrigger size="sm" className="w-full" aria-label={`Access level for ${name}`}><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="viewer">Viewer</SelectItem>
                                  <SelectItem value="editor">Editor</SelectItem>
                                </SelectContent>
                              </Select>
                            </TableCell>
                            <TableCell className="text-right">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                disabled={!canEditPrivacy}
                                aria-label={`Remove ${name}`}
                                onClick={() => update("access", draft.access.filter((item) => item.userId !== entry.userId))}
                              >
                                <Trash2 />
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                {!canEditPrivacy && !cycleClosed && <p className="text-xs text-muted-foreground">Only the owner, managers and admins can change privacy.</p>}
              </div>
            </Section>

            {objective && (
              <Section
                id="goal-key-results"
                title="Key results"
                count={objective.keyResults.length}
                open={openSections.keyResults}
                onToggle={() => setOpenSections((previous) => ({ ...previous, keyResults: !previous.keyResults }))}
              >
                {objective.keyResults.length ? (
                  <ul className="divide-y rounded-lg border">
                    {objective.keyResults.map((keyResult) => (
                      <li key={keyResult.id} className="flex items-center justify-between gap-3 p-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{keyResult.title}</p>
                          <p className="text-xs text-muted-foreground tabular-nums">{Number(keyResult.progress).toFixed(0)}% · target {Number(keyResult.target).toLocaleString()} {keyResult.unit}</p>
                        </div>
                        <Button type="button" variant="outline" size="sm" disabled={!canEditContent} onClick={() => onEditKeyResult(objective, keyResult)}>
                          <Pencil aria-hidden="true" /> Edit
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">No key results yet, so this goal shows no progress percentage.</p>
                )}
                <Button type="button" variant="outline" disabled={!canEditContent} onClick={() => onAddKeyResult(objective)}>
                  <Plus aria-hidden="true" /> Add key result
                </Button>
              </Section>
            )}

            {objective && (
              <Section
                id="goal-comments"
                title="Comments"
                open={openSections.comments}
                onToggle={() => { setCommentsOpened(true); setOpenSections((previous) => ({ ...previous, comments: !previous.comments })); }}
              >
                {commentsOpened && <GoalComments posting={posting} onPosting={setPosting} onUnsent={setCommentUnsent} objectiveId={objective.id} cycleClosed={cycleClosed} closed={cycleClosed} />}
              </Section>
            )}
          </div>

          <div className="space-y-3 border-t px-6 py-4">
            <TheirChanges maybeOwn={unanswered} changes={theirChanges} />
            {error && (
              <Alert variant="destructive" role="alert">
                <AlertTitle>{errorTitle(error, "Goal not saved")}</AlertTitle>
                <AlertDescription id="goal-save-error">{error}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
              <Button type="submit" disabled={saving || !canEditContent}>
                {saving ? "Saving…" : isCreate ? "Create goal" : "Save goal"}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PersonCell({ name, detail, email }: { name: string; detail?: string; email?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span data-ui="avatar" aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold" style={avatarColor(name)}>
        {initials(name)}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{name}</span>
        {detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}
        {email && <span className="block truncate text-xs text-muted-foreground">{email}</span>}
      </span>
    </div>
  );
}

export function ApprovalBadge({ objective }: { objective: Objective }) {
  if (objective.approvalStatus === "not_required") return null;
  const variant = objective.approvalStatus === "approved" ? "secondary" : objective.approvalStatus === "changes_requested" ? "destructive" : "outline";
  return <Badge variant={variant}>{approvalLabels[objective.approvalStatus]}</Badge>;
}
