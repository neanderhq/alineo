"use client";

import { PeriodComparisonSection } from "@/components/okr/period-comparison";
import { useWorkspace } from "@/components/okr/workspace-context";
import { PageHeading } from "@/components/shell/app-shell";

export default function InsightsPage() {
  const { workspace } = useWorkspace();

  if (!workspace) return null;

  return (
    <div className="space-y-6">
      <PageHeading title="Insights" description="Compare progress, completion, and final reflections across cycles." />

      <section aria-labelledby="insights-title">
        <h2 id="insights-title" className="sr-only">Period comparisons</h2>
        <PeriodComparisonSection summaries={workspace.summaries} comparisons={workspace.comparisons} />
      </section>
    </div>
  );
}
