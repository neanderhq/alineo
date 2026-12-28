"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PanelHeading } from "@/components/shell/app-shell";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Search, SlidersHorizontal } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CountBadge } from "@/components/okr/count-badge";
import { CardsLoading } from "@/components/okr/page-loading";
import { useWorkspace } from "@/components/okr/workspace-context";

import { reportFilterDefaults, type ReportFilters } from "@/lib/report-filters";
import { SavedReportViews } from "./saved-report-views";
import { formatDate } from "@/lib/dates";

interface ReportData {
  cycle: { id: string; name: string; finalReflection: string } | null;
  pagination: { page: number; pageSize: number; totalGoals: number; totalPages: number; hasNextPage: boolean };
  rollups: Record<"company" | "team" | "owner" | "cycle", Array<{ id: string; name: string; goalCount: number; keyResultCount: number; averageProgress: number | null }>>;
  confidenceDistribution: Array<{ confidence: string; count: number }>;
  overdueGoals: Array<{ id: string; title: string; dueDate: string; ownerName: string | null; progress: number }>;
  staleKeyResults: Array<{ id: string; title: string; objectiveTitle: string; ownerName: string | null; lastCheckInAt: string | null; lastEffectiveDate: string | null }>;
  checkInTrend: Array<{ weekOf: string; checkInCount: number; averageProgress: number }>;
  cycleHistory: Array<{ id: string; name: string; finalReflection: string; objectiveCount: number; averageProgress: number | null }>;
  periodComparisons: Array<{ baseCycleName: string; targetCycleName: string; progressDelta: number | null }>;
}

export function ReportsView() {
  const { workspace } = useWorkspace();
  return workspace ? <WorkspaceReports key={workspace.company.id} company={workspace.company.id} cycles={workspace.cycles} /> : null;
}

function WorkspaceReports({ company, cycles }: { company: string; cycles: NonNullable<ReturnType<typeof useWorkspace>["workspace"]>["cycles"] }) {
  // The report opens on its default filters, so that is the one worth keeping.
  const { pageData } = useWorkspace();
  const [loaded, setLoaded] = useState(() => (pageData.get(`report:${company}`) ?? null) as { query: string; report: ReportData } | null);
  const [loadError, setLoadError] = useState<{ query: string; message: string } | null>(null);
  const [filters, setFilters] = useState(reportFilterDefaults);
  const { view, status, confidence, q, overdueOnly, staleOnly, includeArchived, cycleId } = filters;
  const [page, setPage] = useState(1);
  const availableCycles = cycles.filter(cycle => includeArchived === "true" || !cycle.archivedAt);
  const periodAvailable = cycleId === "all" || availableCycles.some(cycle => cycle.id === cycleId);
  const query = new URLSearchParams({
    ...filters, status: status === "all" ? "" : status, confidence: confidence === "all" ? "" : confidence,
    cycleId: cycleId === "all" ? "" : cycleId, report: "true", page: String(page), pageSize: "50",
  }).toString();
  const [defaultQuery] = useState(query);
  const [waited] = useState(!loaded);

  function apply(next: ReportFilters) {
    setPage(1);
    setFilters(next);
  }

  function change(key: keyof ReportFilters, value: string) {
    apply({ ...filters, [key]: value });
  }

  useEffect(() => {
    if (!periodAvailable) return;
    const controller = new AbortController();
    void fetch(`/api/reports?${query}`, { cache: "no-store", signal: controller.signal }).then(async response => {
      const value = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok) {
        const next = { query, report: value };
        if (query === defaultQuery) pageData.set(`report:${company}`, next);
        setLoaded(next);
        setLoadError(null);
      } else {
        setLoadError({ query, message: value.error ?? "Could not load the report." });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError({ query, message: "Could not load the report. Try again." });
    });
    return () => controller.abort();
  }, [query, periodAvailable, defaultQuery, company, pageData]);

  const error = !periodAvailable ? "This period is unavailable. Choose another report cycle." :
    loadError?.query === query ? loadError.message : null;
  // A new filter keeps the last report in place until its own arrives.
  const data = !error && loaded ? loaded.report : null;
  const refreshing = Boolean(data) && loaded?.query !== query;
  const activeFilters = (["view", "status", "confidence", "overdueOnly", "staleOnly", "includeArchived"] as const).filter((key) => filters[key] !== reportFilterDefaults[key]).length;

  return (
    <div className="space-y-6">
      <header data-page-heading="">
        <div>
          <h1>Reports</h1>
          <div className="grid *:transition-opacity *:duration-150 *:[grid-area:1/1]">
            <p className={refreshing ? "opacity-0 delay-150" : undefined}>Progress, confidence and check-in trends, calculated only from goals you can see.</p>
            <p role="status" className={refreshing ? "delay-150" : "opacity-0"}>{refreshing && "Updating the figures for your new filters…"}</p>
          </div>
        </div>
        {data && <div data-heading-actions="">
          <Button asChild variant="outline"><a href={`/api/exports/okrs?${query}`}>Export OKRs</a></Button>
          <Button asChild variant="outline"><a href={`/api/exports/check-ins?${query}`}>Export check-ins</a></Button>
        </div>}
      </header>

      <SavedReportViews filters={filters} onApply={apply} periodAvailable={periodAvailable && !error} />

      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-56"><Select value={cycleId} onValueChange={value => change("cycleId", value)}><SelectTrigger className="min-w-0 w-full" aria-label="Report cycle"><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value="all">All cycles</SelectItem>
            {!periodAvailable && <SelectItem value={cycleId} disabled>Unavailable period</SelectItem>}
            {availableCycles.map((cycle) => <SelectItem key={cycle.id} value={cycle.id}>{cycle.name}</SelectItem>)}
          </SelectContent></Select></div>
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input aria-label="Search report goals" placeholder="Search goals" className="pl-9" value={q} onChange={(event) => change("q", event.target.value)} />
        </div>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="outline" aria-label={activeFilters ? `Filters, ${activeFilters}` : undefined}><SlidersHorizontal aria-hidden="true" /><span className="inline-flex items-center">Filters{activeFilters > 0 && <CountBadge value={activeFilters} />}</span></Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-[min(480px,calc(100vw-32px))] p-0">
            <div className="grid gap-3 p-4 sm:grid-cols-2">
              <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">Scope<Select value={view} onValueChange={value => change("view", value)}><SelectTrigger className="min-w-0 w-full" aria-label="Report scope"><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value="company">Company</SelectItem><SelectItem value="team">My teams</SelectItem><SelectItem value="my">My goals</SelectItem>
          </SelectContent></Select></label>
              <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">Status<Select value={status} onValueChange={value => change("status", value)}><SelectTrigger className="min-w-0 w-full" aria-label="Goal status"><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value="all">All statuses</SelectItem><SelectItem value="active">Active</SelectItem><SelectItem value="draft">Draft</SelectItem><SelectItem value="completed">Completed</SelectItem><SelectItem value="cancelled">Cancelled</SelectItem>
          </SelectContent></Select></label>
              <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">Confidence<Select value={confidence} onValueChange={value => change("confidence", value)}><SelectTrigger className="min-w-0 w-full" aria-label="Goal confidence"><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value="all">All confidence</SelectItem><SelectItem value="on_track">On track</SelectItem><SelectItem value="at_risk">At risk</SelectItem><SelectItem value="off_track">Off track</SelectItem>
          </SelectContent></Select></label>
              <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">Due dates<Select value={overdueOnly} onValueChange={value => change("overdueOnly", value)}><SelectTrigger className="min-w-0 w-full" aria-label="Due dates"><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value="false">All due dates</SelectItem><SelectItem value="true">Overdue only</SelectItem>
          </SelectContent></Select></label>
              <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">Check-ins<Select value={staleOnly} onValueChange={value => change("staleOnly", value)}><SelectTrigger className="min-w-0 w-full" aria-label="Check-in recency"><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value="false">All check-ins</SelectItem><SelectItem value="true">Stale only</SelectItem>
          </SelectContent></Select></label>
              <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">Archived goals<Select value={includeArchived} onValueChange={value => change("includeArchived", value)}><SelectTrigger className="min-w-0 w-full" aria-label="Archived goals"><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value="false">Hide archived</SelectItem><SelectItem value="true">Include archived</SelectItem>
          </SelectContent></Select></label>
            </div>
            <div className="flex justify-between gap-2 border-t px-4 py-3">
              <Button variant="ghost" size="sm" disabled={activeFilters === 0} onClick={() => apply({ ...reportFilterDefaults, cycleId, q })}>Clear filters</Button>
              <p className="self-center text-xs text-muted-foreground">Changes apply right away.</p>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!data && !error && <CardsLoading label="Loading report" />}
      {data && <div data-content-enter={waited ? "" : undefined} aria-busy={refreshing} className="space-y-6 transition-opacity duration-150 aria-busy:opacity-50 aria-busy:delay-150">
      {(["company", "team", "owner", "cycle"] as const).map((kind) => (
        <Card key={kind} className="min-w-0">
          <PanelHeading title={`${kind[0].toUpperCase()}${kind.slice(1)} rollups`} />
          <div role="region" aria-label={`${kind} rollups`} tabIndex={0} data-table-scroll="" className="table-scroll overflow-x-auto outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"><Table className="min-w-[560px] table-fixed"><TableHeader><TableRow><TableHead className="w-2/5">Name</TableHead><TableHead className="text-right">Goals</TableHead><TableHead className="text-right">Key results</TableHead><TableHead className="text-right">Average progress</TableHead></TableRow></TableHeader>
            <TableBody>{data.rollups[kind].map((row) => (
              <TableRow key={`${kind}-${row.id}`}><TableCell className="truncate" title={row.name}>{row.name}</TableCell><TableCell className="text-right tabular-nums">{row.goalCount}</TableCell><TableCell className="text-right tabular-nums">{row.keyResultCount}</TableCell><TableCell className="text-right tabular-nums">{row.averageProgress === null ? "—" : `${row.averageProgress}%`}</TableCell></TableRow>
            ))}
            {!data.rollups[kind].length && <TableRow><TableCell colSpan={4} className="text-muted-foreground">None in view.</TableCell></TableRow>}</TableBody></Table></div>
        </Card>
      ))}

      <Card><PanelHeading title="Confidence" /><CardContent className="flex flex-wrap gap-2 pb-6">
        {data.confidenceDistribution.map((row) => <Badge key={row.confidence} variant="secondary">{row.confidence.replace("_", " ")}: {row.count}</Badge>)}
      </CardContent></Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card><PanelHeading title="Overdue goals" /><ul data-panel-list="">
          {data.overdueGoals.map((goal) => <li key={goal.id}>{goal.title} · {formatDate(goal.dueDate)} · {goal.ownerName ?? "No owner"}</li>)}
          {!data.overdueGoals.length && <li className="text-muted-foreground">None</li>}
        </ul></Card>
        <Card><PanelHeading title="Stale check-ins" /><ul data-panel-list="">
          {data.staleKeyResults.map((result) => <li key={result.id}>{result.objectiveTitle} · {result.title} · {result.lastEffectiveDate || result.lastCheckInAt ? formatDate(result.lastEffectiveDate ?? result.lastCheckInAt) : "never"}</li>)}
          {!data.staleKeyResults.length && <li className="text-muted-foreground">None</li>}
        </ul></Card>
      </div>

      <Card><PanelHeading title="Weekly check-in trend" description="Average progress and check-in volume." />
        <CardContent className="space-y-2 pb-6 text-sm">
          {data.checkInTrend.map((week) => (
            <div key={week.weekOf} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2"><Badge variant="secondary">{formatDate(week.weekOf)}</Badge>
              <div className="h-2 rounded bg-muted" aria-hidden="true"><div className="h-full rounded bg-primary" style={{ width: `${week.averageProgress}%` }} /></div>
              <span>{week.averageProgress}% · {week.checkInCount} entries</span></div>
          ))}
          {!data.checkInTrend.length && <p className="text-muted-foreground">No check-ins in view.</p>}
        </CardContent>
      </Card>

      <Card><PanelHeading title="Cycle history and comparisons" />
        <ul data-panel-list="">
          {data.cycleHistory.map((cycle) => (
            <li key={cycle.id}><div className="min-w-0"><p className="[overflow-wrap:anywhere]"><strong>{cycle.name}</strong> · {cycle.objectiveCount} goals · {cycle.averageProgress === null ? "—" : `${cycle.averageProgress}%`}</p>
            {cycle.finalReflection && <p className="text-muted-foreground">{cycle.finalReflection}</p>}</div></li>
          ))}
        </ul>
        {data.periodComparisons.length > 0 && <div className="flex flex-wrap gap-2 border-t px-6 py-4">
          {data.periodComparisons.map((comparison) => <Badge key={`${comparison.baseCycleName}-${comparison.targetCycleName}`} variant="outline" className="max-w-full min-w-0 whitespace-normal [overflow-wrap:anywhere]">
            {comparison.baseCycleName} → {comparison.targetCycleName}: {comparison.progressDelta === null ? "n/a" : comparison.progressDelta}%
          </Badge>)}
        </div>}
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Page {data.pagination.page} of {data.pagination.totalPages} · {data.pagination.totalGoals} goals</p>
        <div className="flex gap-2"><Button variant="outline" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</Button>
          <Button variant="outline" disabled={refreshing || !data.pagination.hasNextPage} onClick={() => setPage((value) => value + 1)}>Next</Button></div>
      </div>
      </div>}
    </div>
  );
}
