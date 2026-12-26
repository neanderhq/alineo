"use client";

import { DateField } from "@/components/okr/date-field";
import { useState } from "react";
import { BellRing, CopyPlus } from "lucide-react";
import { cycleTone } from "@/lib/status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
import { useWorkspace } from "@/components/okr/workspace-context";
import type { CheckInCadence } from "@/app/types";

const today = new Date().toISOString().slice(0, 10);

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
    setFeedback,
  } = useWorkspace();
  const [lastSweep, setLastSweep] = useState<{ created: number; resolved: number; evaluated: number } | null>(null);

  const [cycleName, setCycleName] = useState("");
  const [dateMode, setDateMode] = useState<"preset" | "custom">("preset");
  const [presetYear, setPresetYear] = useState(String(new Date().getFullYear()));
  const [presetQuarter, setPresetQuarter] = useState(String(Math.floor(new Date().getMonth() / 3) + 1));
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [requireApproval, setRequireApproval] = useState(false);
  const [checkInCadence, setCheckInCadence] = useState<CheckInCadence>("weekly");
  const [carryForwardOpen, setCarryForwardOpen] = useState(false);
  const [reflectionDraft, setReflectionDraft] = useState(selectedCycle?.finalReflection ?? "");
  const [openReason, setOpenReason] = useState("Cycle review completed");
  const [reopenReason, setReopenReason] = useState("");
  const [restoreCycleId, setRestoreCycleId] = useState<string | null>(null);

  // A refresh brings in the saved text, unless this person has started writing their own.
  const savedReflection = selectedCycle?.finalReflection ?? "";
  const [reflectionBase, setReflectionBase] = useState({ cycleId: selectedCycle?.id, text: savedReflection });
  const reflectionChanged = reflectionBase.cycleId === selectedCycle?.id && reflectionBase.text !== savedReflection
    && reflectionDraft !== reflectionBase.text && reflectionDraft.trim() !== savedReflection;
  if (!reflectionChanged && (reflectionBase.cycleId !== selectedCycle?.id || reflectionBase.text !== savedReflection)) {
    setReflectionBase({ cycleId: selectedCycle?.id, text: savedReflection });
    setReflectionDraft(savedReflection);
  }

  async function createCycle(event: React.FormEvent) {
    event.preventDefault();
    const dates = dateMode === "preset"
      ? { preset: { year: Number(presetYear), quarter: Number(presetQuarter) } }
      : { startDate, endDate };
    const created = await send(
      "/api/cycles",
      "POST",
      { name: cycleName.trim() || undefined, ...dates, requireApproval, checkInCadence },
      "Cycle created as a draft.",
    );
    if (created?.cycle?.id) {
      setSelectedCycleId(created.cycle.id);
      setCycleName("");
    }
  }

  async function openCycle() {
    if (!selectedCycle) return;
    await send("/api/cycles", "PATCH", { id: selectedCycle.id, version: selectedCycle.version }, "Cycle opened.");
  }

  async function saveReflection() {
    if (!selectedCycle) return;
    await send(
      `/api/cycles/${selectedCycle.id}`,
      "PATCH",
      { finalReflection: reflectionDraft, version: selectedCycle.version },
      "Final reflection saved.",
    );
  }

  async function closeCycle() {
    if (!selectedCycle) return;
    await send(
      `/api/cycles/${selectedCycle.id}/close`,
      "POST",
      { reason: openReason, finalReflection: reflectionDraft, version: selectedCycle.version },
      "Cycle closed.",
    );
  }

  async function reopenCycle() {
    if (!selectedCycle) return;
    const reopened = await send(
      `/api/cycles/${selectedCycle.id}/reopen`,
      "POST",
      { reason: reopenReason, version: selectedCycle.version },
      "Cycle reopened.",
    );
    if (reopened) setReopenReason("");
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
    const result = await send("/api/reminders/sweep", "POST", undefined, "Reminders checked.");
    if (!result) return;
    setLastSweep(result);
    setFeedback({
      tone: "success",
      message: result.created
        ? `Sent ${result.created} new reminder${result.created === 1 ? "" : "s"}.`
        : "No new reminders needed; everyone already has the reminders that apply.",
    });
  }

  if (!workspace) return null;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl">Cycles</h1>
          <p className="mt-1 text-sm text-muted-foreground">Create cycles, open them for goals and check-ins, and close them with a reflection.</p>
        </div>
      </header>

      <CycleBanner />

      <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              New cycle
            </CardTitle>
            <CardDescription>Cycles start as drafts. Open one before adding objectives.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="grid gap-3" onSubmit={createCycle}>
              <fieldset className="space-y-2" disabled={busy || !canManage}>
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
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="cycle-year">Year</FieldLabel>
                    <Input id="cycle-year" type="number" min={2000} max={2100} step={1} value={presetYear} onChange={(event) => setPresetYear(event.target.value)} disabled={busy || !canManage} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="cycle-quarter">Quarter</FieldLabel>
                    <Select value={presetQuarter} onValueChange={setPresetQuarter} disabled={busy || !canManage}>
                      <SelectTrigger id="cycle-quarter" className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {QUARTERS.map((quarter) => <SelectItem key={quarter.value} value={quarter.value}>{quarter.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="cycle-start">Start</FieldLabel>
                    <DateField id="cycle-start" label="Start date" value={startDate} onChange={setStartDate} disabled={busy || !canManage} />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="cycle-end">End</FieldLabel>
                    <DateField id="cycle-end" label="End date" value={endDate} onChange={setEndDate} disabled={busy || !canManage} />
                  </Field>
                </div>
              )}
              <Field>
                <FieldLabel htmlFor="cycle-name">Name</FieldLabel>
                <Input
                  id="cycle-name"
                  required={dateMode === "custom"}
                  value={cycleName}
                  placeholder={dateMode === "preset" ? `Q${presetQuarter} ${presetYear}` : undefined}
                  onChange={(event) => setCycleName(event.target.value)}
                  disabled={busy || !canManage}
                />
                {dateMode === "preset" && <FieldDescription>Leave blank to use “Q{presetQuarter} {presetYear}”.</FieldDescription>}
              </Field>
              <Field>
                <FieldLabel htmlFor="cycle-cadence">Check-in cadence</FieldLabel>
                <Select value={checkInCadence} onValueChange={(value) => setCheckInCadence(value as CheckInCadence)} disabled={busy || !canManage}>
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
                <Switch id="cycle-require-approval" checked={requireApproval} onCheckedChange={setRequireApproval} disabled={busy || !canManage} />
              </div>
              <Button type="submit" disabled={busy || !canManage}>
                Create draft cycle
              </Button>
              {!canManage && <p className="text-xs text-muted-foreground">Managers and admins can create cycles.</p>}
            </form>
          </CardContent>
        </Card>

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
            {selectedCycle?.status === "draft" && (
              <Button disabled={busy || !canManage} onClick={openCycle}>Open cycle</Button>
            )}
            {selectedCycle?.status === "open" && (
              <>
                <Field>
                  <FieldLabel htmlFor="cycle-reflection">Final reflection</FieldLabel>
                  <Textarea
                    id="cycle-reflection"
                    value={reflectionDraft}
                    onChange={(event) => setReflectionDraft(event.target.value)}
                    disabled={busy || !canManage}
                    placeholder="Summarize wins, misses, and learnings for this cycle…"
                  />
                  {reflectionChanged && <FieldDescription role="status">Someone else updated this reflection. Saving replaces their version with yours.</FieldDescription>}
                </Field>
                <Field>
                  <FieldLabel htmlFor="cycle-note">Closing note</FieldLabel>
                  <Input id="cycle-note" value={openReason} onChange={(event) => setOpenReason(event.target.value)} disabled={busy || !canManage} />
                </Field>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="outline" disabled={busy || !canManage} onClick={saveReflection}>Save reflection</Button>
                  <Button disabled={busy || !canManage} onClick={closeCycle}>Close cycle</Button>
                </div>
              </>
            )}
            {selectedCycle?.status === "closed" && (isAdmin ? (
              <>
                <Field>
                  <FieldLabel htmlFor="reopen-reason">Reason for reopening</FieldLabel>
                  <Input
                    id="reopen-reason"
                    value={reopenReason}
                    onChange={(event) => setReopenReason(event.target.value)}
                    placeholder="At least 3 characters"
                    disabled={busy}
                  />
                </Field>
                <div className="flex justify-end">
                  <Button disabled={busy || reopenReason.trim().length < 3} onClick={reopenCycle}>Reopen cycle</Button>
                </div>
              </>
            ) : <p className="text-sm text-muted-foreground">Ask an admin if this cycle needs to be reopened.</p>)}
            <div className="flex flex-wrap items-center gap-2 border-t pt-4">
              <span className="w-full text-sm font-medium">Archive and backup</span>
              <Button variant="outline" size="sm" disabled={busy || !canManage || !selectedCycle} onClick={archiveCycle}>Archive cycle</Button>
              {workspace.cycles.some((cycle) => cycle.archivedAt) && (
                <Button variant="outline" size="sm" disabled={busy || !isAdmin} onClick={() => setRestoreCycleId(selectedCycle?.id ?? null)}>Restore archived cycle</Button>
              )}
              {isAdmin && <Button asChild variant="outline" size="sm"><a href="/api/exports/backup">Download backup</a></Button>}
            </div>
          </CardContent>
        </Card>

        <Card className="shadow-none lg:col-span-2">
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
          <Card className="shadow-none lg:col-span-2">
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

      <KeepWhileClosing value={carryForwardOpen || null}>
        {(_, open) => <CarryForwardDialog open={open} defaultSourceId={selectedCycle?.id ?? ""} onClose={() => setCarryForwardOpen(false)} />}
      </KeepWhileClosing>
      <Dialog open={restoreCycleId !== null} onOpenChange={(open) => { if (!open) setRestoreCycleId(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore archived cycle?</DialogTitle>
            <DialogDescription>Historical goals, key results, check-ins and comments are kept.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRestoreCycleId(null)}>Cancel</Button>
            <Button disabled={busy} onClick={confirmCycleRestore}>Restore cycle</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
