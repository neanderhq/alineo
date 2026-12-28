"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Target, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CycleBanner } from "@/components/okr/cycle-banner";
import { DashboardOverview } from "@/components/okr/dashboard-overview";
import { useWorkspace } from "@/components/okr/workspace-context";
import { PageHeading, PanelHeading } from "@/components/shell/app-shell";

export default function DashboardHomePage() {
  const router = useRouter();
  const { workspace, selectedCycle, teamCount, canManage } = useWorkspace();

  // Backwards compatibility for any bookmarked hash URLs
  useEffect(() => {
    const hash = window.location.hash.toLowerCase();
    if (hash === "#team" || hash === "#people") router.replace("/dashboard/team");
    else if (hash === "#my-goals" || hash === "#goals") router.replace("/dashboard/goals");
    else if (hash === "#company-okrs" || hash === "#cycles") router.replace("/dashboard/cycles");
    else if (hash === "#alignment" || hash === "#insights") router.replace("/dashboard/insights");
    else if (hash === "#reports" || hash === "#activity") router.replace("/dashboard/activity");
  }, [router]);

  if (!workspace) return null;

  return (
    <div className="space-y-6">
      <PageHeading title="Home" description={`${workspace.company.name} · Neander Goals & OKRs workspace`}>
        <Button asChild>
          <Link href="/dashboard/goals">
            <Target aria-hidden="true" /> View goals
          </Link>
        </Button>
        {canManage && (
          <Button variant="outline" asChild>
            <Link href="/dashboard/team">
              <Users aria-hidden="true" /> Manage team
            </Link>
          </Button>
        )}
      </PageHeading>

      {selectedCycle && !selectedCycle.objectives.length && (
        <div data-panel="">
          <PanelHeading title="Start with your first goal" description={`${selectedCycle.name} is selected. Add an objective, a measurable key result and a progress check-in.`}>
            <Button asChild><Link href="/dashboard/goals">Open goals</Link></Button>
            {workspace.company.role === "admin" && <Button variant="outline" asChild><Link href="/dashboard/team?tab=invitations&new=1">Invite a contributor</Link></Button>}
          </PanelHeading>
        </div>
      )}
      <CycleBanner />

      <section aria-labelledby="overview-title">
        <h2 id="overview-title" className="sr-only">Cycle Overview</h2>
        <DashboardOverview
          cycle={selectedCycle}
          summaries={workspace.summaries}
          comparisons={workspace.comparisons}
          teamCount={teamCount}
        />
      </section>

      <div data-panel="">
        <PanelHeading title="Ready to update your progress?" description="Check in on key results, align with company priorities, and review reflections.">
          <Button variant="secondary" asChild>
            <Link href="/dashboard/goals">
              Go to Goals <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </PanelHeading>
      </div>
    </div>
  );
}
