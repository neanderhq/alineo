"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest, LONG_LIMIT_MS, PREVIEW_LIMIT_MS, savedMessage } from "@/lib/api-request";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useWorkspace } from "./workspace-context";

interface ImportResponse {
  error?: string;
  errors?: Array<{ row: number; reason: string }>;
  plannedObjectives?: number;
  plannedKeyResults?: number;
  committed?: boolean;
}

export function ImportExportPanel({ cycleId }: { cycleId?: string }) {
  const { isAdmin, loadWorkspace } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState("");
  const [previewedCsv, setPreviewedCsv] = useState<string | null>(null);
  const [errors, setErrors] = useState<ImportResponse["errors"]>([]);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState("");
  useLeaveGuard(importing && "importing goals", Boolean(csv.trim()));

  async function submit(dryRun: boolean) {
    if (busy) return;
    setBusy(true);
    setImporting(!dryRun);
    setMessage("");
    setErrors([]);
    setPreviewedCsv(null);
    try {
      const result = await apiRequest("/api/imports/okrs", "POST", { csv, dryRun }, dryRun ? PREVIEW_LIMIT_MS : LONG_LIMIT_MS);
      const data = result.data as ImportResponse;
      setErrors(data.errors);
      if (!result.status) {
        setMessage(dryRun ? "The preview could not be loaded. Try again." : "The result could not be confirmed. Check your goals before importing again.");
        if (!dryRun) void loadWorkspace();
      } else if (!result.ok) {
        setMessage(data.error ?? (data.errors?.length ? "Review the CSV row errors." : "The CSV could not be imported."));
      } else if (dryRun) {
        setPreviewedCsv(data.plannedObjectives ? csv : null);
        setMessage(`Preview ready: ${data.plannedObjectives ?? 0} goals, ${data.plannedKeyResults ?? 0} key results.`);
      } else if (data.committed) {
        setCsv("");
        setMessage(savedMessage("Goals imported.", await loadWorkspace()));
      }
    } finally {
      setBusy(false);
      setImporting(false);
    }
  }

  const query = cycleId ? `?cycleId=${encodeURIComponent(cycleId)}` : "";
  return (
    <div className="rounded-xl border bg-card">
      <button type="button" aria-expanded={open} aria-controls="goal-csv" onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-2 rounded-xl px-4 py-3 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
        {isAdmin ? "Import and export CSV" : "Export CSV"}
        <ChevronDown aria-hidden="true" data-disclosure-icon="" className={open ? "size-4 rotate-180" : "size-4"} />
      </button>
      <div id="goal-csv" data-disclosure={open ? "open" : "closed"} inert={!open}><div>
      <div className="space-y-3 border-t p-4">
        {isAdmin && (
          <>
            <Field>
              <FieldLabel htmlFor="goal-import-csv">OKR CSV</FieldLabel>
              <Textarea id="goal-import-csv" value={csv} disabled={busy} rows={6} onChange={(event) => {
                setCsv(event.target.value);
                setPreviewedCsv(null);
                setMessage("");
                setErrors([]);
              }} />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={busy || !csv.trim()} onClick={() => void submit(true)}>Preview import</Button>
              <Button disabled={busy || previewedCsv !== csv} onClick={() => void submit(false)}>Import goals</Button>
            </div>
            <p role="status" className="text-sm empty:hidden">{importing ? "Importing… A large file can take several minutes, so keep this page open." : message}</p>
            {!!errors?.length && (
              <ul className="space-y-1 text-sm">
                {errors.map((error, index) => (
                  <li key={`${error.row}-${index}`}><strong>Row {error.row}:</strong> {error.reason}</li>
                ))}
              </ul>
            )}
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><a download href={`/api/exports/okrs${query}`}>Export OKRs</a></Button>
          <Button asChild variant="outline"><a download href={`/api/exports/check-ins${query}`}>Export check-ins</a></Button>
        </div>
      </div>
      </div></div>
    </div>
  );
}
