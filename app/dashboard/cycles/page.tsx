"use client";

import { DateField } from "@/components/okr/date-field";
import { useState } from "react";
import { BellRing, CopyPlus, Plus } from "lucide-react";
import { cycleTone } from "@/lib/status";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { KeepWhileClosing } from "@/components/motion/motion";
import { CarryForwardDialog } from "@/components/okr/carry-forward-dialog";
import { CycleBanner } from "@/components/okr/cycle-banner";
import { FormDialog } from "@/components/okr/form-dialog";
import { useMounted } from "@/components/okr/use-mounted";
import { useWorkspace } from "@/components/okr/workspace-context";
import { LONG_LIMIT_MS } from "@/lib/api-request";
import { useLeaveGuard } from "@/lib/leave-guard";
import { cn } from "@/lib/utils";
import type { CheckInCadence, Cycle } from "@/app/types";

const today = new Date().toISOString().slice(0, 10);
const thisYear = String(new Date().getFullYear());
const thisQuarter = String(Math.floor(new Date().getMonth() / 3) + 1);
const CLOSING_NOTE = "Cycle review completed";

const QUARTERS = [
  { value: "1", label: "Q1 (Jan – Mar)" },
  { value: "2", label: "Q2 (Apr – Jun)" },
  { value: "3", label: "Q3 (Jul – Sep)" },
  { value: "4", label: "Q4 (Oct – Dec)" },
];

export default function CyclesPage() {
  const {
    workspace,
    selectedCycle,
    selectedOpenCycle,
    setSelectedCycleId,
    canManage,
    isAdmin,
    busy,
    send,
    feedback,
    setFeedback,
  } = useWorkspace();
  const [lastSweep, setLastSweep] = useState<{ created: number; resolved: number; evaluated: number } | null>(null);

  const [cycleName, setCycleName] = useState("");
  const [dateMode, setDateMode] = useState<"preset" | "custom">("preset");
  const [presetYear, setPresetYear] = useState(thisYear);
  const [presetQuarter, setPresetQuarter] = useState(thisQuarter);
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [requireApproval, setRequireApproval] = useState(false);
  const [checkInCadence, setCheckInCadence] = useState<CheckInCadence>("weekly");
  const mounted = useMounted();
  const [form, setForm] = useState<"new" | "reflection" | "close" | "reopen" | null>(null);
  const [carryForwardOpen, setCarryForwardOpen] = useState(false);
  const [openReason, setOpenReason] = useState(CLOSING_NOTE);
  const [reopenReason, setReopenReason] = useState("");
  const [restoreCycleId, setRestoreCycleId] = useState<string | null>(null);

  // What was saved last shows even when the refresh after it failed.
  const [lastSaved, setLastSaved] = useState<{ cycleId: string; version: number; text: string } | null>(null);
  const savedText = (cycle: Cycle) => lastSaved && lastSaved.cycleId === cycle.id && lastSaved.version >= cycle.version
    ? lastSaved.text : cycle.finalReflection ?? "";
  const savedReflection = selectedCycle ? savedText(selectedCycle) : "";
  // Each cycle keeps its own draft. Without one, a refresh brings in the saved text.
  const [drafts, setDrafts] = useState<Record<string, { text: string; base: string }>>({});
  const draft = selectedCycle && drafts[selectedCycle.id];
  const reflectionDraft = draft?.text ?? savedReflection;
  const reflectionChanged = draft && draft.base !== savedReflection && draft.text.trim() !== savedReflection;

  function setReflectionDraft(text: string) {
    if (!selectedCycle) return;
    const { [selectedCycle.id]: current, ...others } = drafts;
    setDrafts(text === savedReflection ? others : { ...others, [selectedCycle.id]: { text, base: current?.base ?? savedReflection } });
  }

  function keepSavedReflection(cycle: { id: string; version: number }) {
    setLastSaved({ cycleId: cycle.id, version: cycle.version + 1, text: reflectionDraft.trim() });
    setDrafts(({ [cycle.id]: _saved, ...others }) => others);
  }

  // A draft equal to the saved text, for example after a save whose answer never came, has nothing left to lose.
  const unsavedDrafts = (workspace?.cycles ?? []).filter((cycle) => cycle.id in drafts && drafts[cycle.id].text.trim() !== savedText(cycle).trim());
  const newCycleChanged = Boolean(cycleName.trim()) || form === "new" && (requireApproval || checkInCadence !== "weekly"
    || (dateMode === "custom" ? startDate !== today || endDate !== today : presetYear !== thisYear || presetQuarter !== thisQuarter));
  // Closing a form keeps what was typed. Leaving the page would lose it.
  useLeaveGuard(false, newCycleChanged || unsavedDrafts.length > 0 || openReason !== CLOSING_NOTE || Boolean(reopenReason.trim()));

  function openForm(next: "new" | "reflection" | "close" | "reopen") {
    setFeedback(null);
    setForm(next);
  }

  async function createCycle() {
    const dates = dateMode === "preset"
      ? { preset: { year: Number(presetYear), quarter: Number(presetQuarter) } }
      : { startDate, endDate };
    const created = await send(
      "/api/cycles",
      "POST",
      { name: cycleName.trim() || undefined, ...dates, requireApproval, checkInCadence },
      "Cycle created as a draft.",
    );
    if (created?.cycle?.id && mounted.current) {
      setSelectedCycleId(created.cycle.id);
      setCycleName("");
      setDateMode("preset");
      setPresetYear(thisYear);
      setPresetQuarter(thisQuarter);
      setStartDate(today);
      setEndDate(today);
      setRequireApproval(false);
      setCheckInCadence("weekly");
      setForm(null);
    }
  }

  async function openCycle() {
    if (!selectedCycle) return;
    await send("/api/cycles", "PATCH", { id: selectedCycle.id, version: selectedCycle.version }, "Cycle opened.");
  }

  async function saveReflection() {
    if (!selectedCycle) return;
    const saved = await send(
      `/api/cycles/${selectedCycle.id}`,
      "PATCH",
      { finalReflection: reflectionDraft, version: selectedCycle.version },
      "Final reflection saved.",
    );
    if (saved) {
      keepSavedReflection(selectedCycle);
      setForm(null);
    }
  }

  async function closeCycle() {
    if (!selectedCycle) return;
    const closed = await send(
      `/api/cycles/${selectedCycle.id}/close`,
      "POST",
      { reason: openReason, finalReflection: reflectionDraft, version: selectedCycle.version },
      "Cycle closed.",
    );
    if (closed) {
      keepSavedReflection(selectedCycle);
      setOpenReason(CLOSING_NOTE);
      setForm(null);
    }
  }

  async function reopenCycle() {
    if (!selectedCycle) return;
    const reopened = await send(
      `/api/cycles/${selectedCycle.id}/reopen`,
      "POST",
      { reason: reopenReason, version: selectedCycle.version },
      "Cycle reopened.",
    );
    if (reopened) {
      setReopenReason("");
      setForm(null);
    }
  }

  async function archiveCycle() {
    if (!selectedCycle) return;
    await send(`/api/cycles/${selectedCycle.id}/archive`, "POST", undefined, "Cycle archived.");
  }

  async function confirmCycleRestore() {
    if (!restoreCycleId) return;
    const done = await send(`/api/cycles/${restoreCycleId}/restore`, "POST", undefined, "Cycle restored.");
    if (done) setRestoreCycleId(null);
  }

  async function runReminders() {
    const result = await send("/api/reminders/sweep", "POST", undefined, "Reminders checked.", {
      limit: LONG_LIMIT_MS,
      unconfirmed: "We could not confirm the reminders were sent because the server did not answer. You can run them again: nobody gets the same reminder twice.",
    });
    if (!result) return;
    setLastSweep(result);
    setFeedback({
      tone: "success",
      message: result.created
        ? `Sent ${result.created} new reminder${result.created === 1 ? "" : "s"}.`
        : "No new reminders needed; everyone already has the reminders that apply.",
    });
  }

  const formError = feedback?.tone === "error" ? feedback.message : undefined;

  if (!workspace) return null;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl">Cycles</h1>
          <p className="mt-1 text-sm text-muted-foreground">Create cycles, open them for goals and check-ins, and close them with a reflection.</p>
        </div>
        {canManage
          ? <Button disabled={busy} onClick={() => openForm("new")}><Plus aria-hidden="true" /> New cycle</Button>
          : <p className="text-sm text-muted-foreground">Managers and admins can create cycles.</p>}
      </header>

      <CycleBanner />

      <div className="grid gap-6">
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {selectedCycle?.name ?? "Selected cycle"}
              {selectedCycle && <Badge variant={cycleTone(selectedCycle.status)} className="capitalize">{selectedCycle.status}</Badge>}
            </CardTitle>
            <CardDescription>
              {selectedCycle?.status === "draft" ? "Open this cycle so people can add goals and check in."
                : selectedCycle?.status === "open" ? "Write a final reflection, then close the cycle when the period ends."
                : selectedCycle?.status === "closed" ? "This cycle is closed. Only an admin can reopen it."
                : "Choose a cycle above to manage it."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {selectedCycle?.status === "draft" && canManage && <Button variant="outline" disabled={busy} onClick={openCycle}>Open cycle</Button>}
            {selectedCycle?.status === "open" && (
              <>
                <div className="space-y-1">
                  <h3 className="text-sm font-medium">Final reflection</h3>
                  <p className={cn("max-w-3xl whitespace-pre-wrap text-sm [overflow-wrap:anywhere]", !savedReflection && "text-muted-foreground")}>{savedReflection || "Not written yet."}</p>
                  {unsavedDrafts.some((cycle) => cycle.id === selectedCycle.id) && form === null && <p className="text-sm text-muted-foreground" role="status">Your draft is kept here but not saved yet.</p>}
                </div>
                {canManage && (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" disabled={busy} onClick={() => openForm("reflection")}>{savedReflection ? "Edit reflection" : "Write reflection"}</Button>
                    <Button variant="outline" disabled={busy} onClick={() => openForm("close")}>Close cycle</Button>
                  </div>
                )}
              </>
            )}
            {selectedCycle?.status === "closed" && (isAdmin
              ? <Button variant="outline" disabled={busy} onClick={() => openForm("reopen")}>Reopen cycle</Button>
              : <p className="text-sm text-muted-foreground">Ask an admin if this cycle needs to be reopened.</p>)}
            <div className="flex flex-wrap items-center gap-2 border-t pt-4">
              <span className="w-full text-sm font-medium">Archive and backup</span>
              <Button variant="outline" size="sm" disabled={busy || !canManage || !selectedCycle} onClick={archiveCycle}>Archive cycle</Button>
              {workspace.cycles.some((cycle) => cycle.archivedAt) && (
                <Button variant="outline" size="sm" disabled={busy || !isAdmin} onClick={() => { setFeedback(null); setRestoreCycleId(selectedCycle?.id ?? null); }}>Restore archived cycle</Button>
              )}
              {isAdmin && <Button asChild variant="outline" size="sm"><a href="/api/exports/backup">Download backup</a></Button>}
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-none">
          <CardHeader>
            <CardTitle>Carry forward</CardTitle>
            <CardDescription>Copy unfinished goals and their key results from one cycle into a draft or open cycle.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              variant="outline"
              disabled={busy || !canManage || workspace.cycles.length < 2}
              title={!canManage ? "Managers and admins can carry goals forward." : workspace.cycles.length < 2 ? "Create a second cycle to carry goals into." : undefined}
              onClick={() => setCarryForwardOpen(true)}
            >
              <CopyPlus aria-hidden="true" /> Carry forward goals
            </Button>
          </CardContent>
        </Card>

        {isAdmin && (
          <Card className="shadow-none">
            <CardHeader>
              <CardTitle>Reminders</CardTitle>
              <CardDescription>
                Reminds owners in open cycles about key results without a recent check-in, goals due within 7 days and overdue work.
                Each reminder is sent once per period, so running this again never creates duplicates.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-3">
              <Button variant="outline" disabled={busy} onClick={runReminders}>
                <BellRing aria-hidden="true" /> Run reminders now
              </Button>
              {lastSweep && (
                <p className="text-sm text-muted-foreground" role="status">
                  Last run: {lastSweep.created} created · {lastSweep.resolved} cleared · {lastSweep.evaluated} goals and key results checked
                </p>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      <FormDialog
        open={form === "new"}
        title="New cycle"
        description="Cycles start as drafts. Open one before adding objectives."
        submitLabel="Create draft cycle"
        busy={busy}
        error={formError}
        onSubmit={() => void createCycle()}
        onClose={() => setForm(null)}
      >
        <Field>
          <FieldLabel htmlFor="cycle-name">Name</FieldLabel>
          <Input
            id="cycle-name"
            required={dateMode === "custom"}
            value={cycleName}
            placeholder={dateMode === "preset" ? `Q${presetQuarter} ${presetYear}` : undefined}
            onChange={(event) => setCycleName(event.target.value)}
            disabled={busy}
          />
          {dateMode === "preset" && <FieldDescription>Leave blank to use “Q{presetQuarter} {presetYear}”.</FieldDescription>}
        </Field>
        <fieldset className="space-y-2" disabled={busy}>
          <legend className="text-sm font-medium">Dates</legend>
          <RadioGroup value={dateMode} onValueChange={(value) => setDateMode(value as "preset" | "custom")} className="flex flex-wrap gap-4">
            <div className="flex items-center gap-2">
              <RadioGroupItem id="cycle-mode-preset" value="preset" />
              <Label htmlFor="cycle-mode-preset" className="font-normal">Quarter</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem id="cycle-mode-custom" value="custom" />
              <Label htmlFor="cycle-mode-custom" className="font-normal">Custom dates</Label>
            </div>
          </RadioGroup>
        </fieldset>
        {dateMode === "preset" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="cycle-year">Year</FieldLabel>
              <Input id="cycle-year" type="number" min={2000} max={2100} step={1} value={presetYear} onChange={(event) => setPresetYear(event.target.value)} disabled={busy} />
            </Field>
            <Field>
              <FieldLabel htmlFor="cycle-quarter">Quarter</FieldLabel>
              <Select value={presetQuarter} onValueChange={setPresetQuarter} disabled={busy}>
                <SelectTrigger id="cycle-quarter" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {QUARTERS.map((quarter) => <SelectItem key={quarter.value} value={quarter.value}>{quarter.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="cycle-start">Start</FieldLabel>
              <DateField id="cycle-start" label="Start date" required value={startDate} onChange={setStartDate} disabled={busy} />
            </Field>
            <Field>
              <FieldLabel htmlFor="cycle-end">End</FieldLabel>
              <DateField id="cycle-end" label="End date" required value={endDate} onChange={setEndDate} disabled={busy} />
            </Field>
          </div>
        )}
        <Field>
          <FieldLabel htmlFor="cycle-cadence">Check-in cadence</FieldLabel>
          <Select value={checkInCadence} onValueChange={(value) => setCheckInCadence(value as CheckInCadence)} disabled={busy}>
            <SelectTrigger id="cycle-cadence" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="weekly">Weekly</SelectItem>
              <SelectItem value="biweekly">Every two weeks</SelectItem>
              <SelectItem value="monthly">Monthly</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
          <div className="space-y-1">
            <Label htmlFor="cycle-require-approval">Require goal approval</Label>
            <p className="text-xs text-muted-foreground">New goals wait for the owner's manager (or an admin) to approve them.</p>
          </div>
          <Switch id="cycle-require-approval" checked={requireApproval} onCheckedChange={setRequireApproval} disabled={busy} />
        </div>
      </FormDialog>
      <FormDialog
        open={form === "reflection"}
        title="Final reflection"
        description="Saved with the cycle and shown in Reports. You can change it until the cycle closes."
        submitLabel="Save reflection"
        busy={busy}
        error={formError}
        onSubmit={() => void saveReflection()}
        onClose={() => setForm(null)}
      >
        <Field>
          <FieldLabel htmlFor="cycle-reflection">Final reflection</FieldLabel>
          <Textarea
            id="cycle-reflection"
            className="max-h-[40dvh]"
            rows={5}
            value={reflectionDraft}
            onChange={(event) => setReflectionDraft(event.target.value)}
            disabled={busy}
            placeholder="Summarize wins, misses, and learnings for this cycle…"
          />
          {reflectionChanged && <FieldDescription role="status">Someone else updated this reflection. Saving replaces their version with yours.</FieldDescription>}
        </Field>
      </FormDialog>
      <FormDialog
        open={form === "close"}
        title="Close cycle"
        description="Goals, check-ins and comments become read-only. Only an admin can reopen the cycle."
        submitLabel="Close cycle"
        busy={busy}
        error={formError}
        onSubmit={() => void closeCycle()}
        onClose={() => setForm(null)}
      >
        <Field>
          <FieldLabel htmlFor="cycle-close-reflection">Final reflection</FieldLabel>
          <Textarea
            id="cycle-close-reflection"
            className="max-h-[40dvh]"
            rows={5}
            value={reflectionDraft}
            onChange={(event) => setReflectionDraft(event.target.value)}
            disabled={busy}
            placeholder="Summarize wins, misses, and learnings for this cycle…"
          />
          {reflectionChanged && <FieldDescription role="status">Someone else updated this reflection. Saving replaces their version with yours.</FieldDescription>}
        </Field>
        <Field>
          <FieldLabel htmlFor="cycle-note">Closing note</FieldLabel>
          <Input id="cycle-note" value={openReason} onChange={(event) => setOpenReason(event.target.value)} disabled={busy} />
        </Field>
      </FormDialog>
      <FormDialog
        open={form === "reopen"}
        title="Reopen cycle"
        description="People can add goals and check in again. The reason is kept in Activity."
        submitLabel="Reopen cycle"
        busy={busy}
        canSubmit={reopenReason.trim().length >= 3}
        error={formError}
        onSubmit={() => void reopenCycle()}
        onClose={() => setForm(null)}
      >
        <Field>
          <FieldLabel htmlFor="reopen-reason">Reason for reopening</FieldLabel>
          <Input id="reopen-reason" value={reopenReason} onChange={(event) => setReopenReason(event.target.value)} disabled={busy} />
          <FieldDescription>At least 3 characters.</FieldDescription>
        </Field>
      </FormDialog>

      <KeepWhileClosing value={carryForwardOpen || null}>
        {(_, open) => <CarryForwardDialog open={open} defaultSourceId={selectedCycle?.id ?? ""} onClose={() => setCarryForwardOpen(false)} />}
      </KeepWhileClosing>
      <Dialog busy={busy} open={restoreCycleId !== null} onOpenChange={(open) => { if (!open) setRestoreCycleId(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore archived cycle?</DialogTitle>
            <DialogDescription>Historical goals, key results, check-ins and comments are kept.</DialogDescription>
          </DialogHeader>
          {formError && <Alert variant="destructive"><AlertDescription>{formError}</AlertDescription></Alert>}
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button disabled={busy} onClick={confirmCycleRestore}>Restore cycle</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
