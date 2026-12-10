import { eq } from "drizzle-orm";
import { contextOr401, errorResponse, isResponse } from "@/server/api-utils";
import { csvCell } from "@/server/csv";
import { loadFilteredGoals } from "@/server/goal-query";
import { okrCycles } from "@/server/schema";

import { InputError } from "@/server/objectives";
import { reportRequestFilters } from "@/server/report-views";
import { canDiscloseWorkspaceEmail } from "@/server/workspace-email";

export const dynamic = "force-dynamic";

const HEADERS = [
  "cycle_name", "objective_title", "objective_description", "level", "team_name", "owner_email", "due_date",
  "visibility", "parent_objective_title", "kr_title", "metric_type", "direction", "baseline", "target", "current", "unit", "kr_owner_email", "progress",
] as const;

export async function GET(request: Request) {
  const context = await contextOr401();
  if (isResponse(context)) return context;
  let selection;
  try {
    selection = await reportRequestFilters(context, request);
  } catch (error) {
    if (error instanceof InputError) return errorResponse(error.message, error.status);
    throw error;
  }
  const { filters } = selection;
  if (!filters.cycleId && !selection.fromReports) {
    const [latest] = await (await import("@/server/db")).getDb().select({ id: okrCycles.id }).from(okrCycles)
      .where(eq(okrCycles.companyId, context.companyId)).orderBy(okrCycles.startDate).limit(1);
    filters.cycleId = latest?.id;
  }
  const data = await loadFilteredGoals(context, filters);
  const objectiveById = new Map(data.goals.map((goal) => [goal.id, goal]));
  const rows: (string | number | null)[][] = [[...HEADERS]];
  for (const goal of data.goals) {
    const cycle = data.cycles.find((candidate) => candidate.id === goal.cycleId);
    const parent = goal.parentObjectiveId ? objectiveById.get(goal.parentObjectiveId) : undefined;
    const ownerEmail = canDiscloseWorkspaceEmail(context.role, context.session.user.id, goal.ownerId) ? goal.ownerEmail : null;
    if (!goal.keyResults.length) {
      rows.push([cycle?.name ?? "", goal.title, goal.description, goal.level, goal.teamName ?? "", ownerEmail,
        goal.dueDate ?? "", goal.visibility, parent?.title ?? "", "", "", "", "", "", "", "", "", goal.progress ?? ""]);
    }
    for (const result of goal.keyResults) {
      const resultOwnerEmail = canDiscloseWorkspaceEmail(context.role, context.session.user.id, result.ownerId) ? result.ownerEmail : null;
      rows.push([cycle?.name ?? "", goal.title, goal.description, goal.level, goal.teamName ?? "", ownerEmail,
        goal.dueDate ?? "", goal.visibility, parent?.title ?? "", result.title, result.metricType, result.direction,
        result.baseline, result.target, result.current, result.unit, resultOwnerEmail, result.progress]);
    }
  }
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  return new Response(`\ufeff${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="okrs.csv"',
      "Cache-Control": "no-store",
    },
  });
}
