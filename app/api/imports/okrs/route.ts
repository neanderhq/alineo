import { NextResponse } from "next/server";
import { contextOr401, errorResponse, isResponse, readJson } from "@/server/api-utils";
import { getDb } from "@/server/db";
import { deliverNotificationEmails, notifyNewOwners, type OwnerAssignmentNotice } from "@/server/notifications";
import { validateOkrCsv } from "@/server/okr-import";
import { calculateProgress } from "@/server/okr-math";
import { refreshObjectiveProgress } from "@/server/okr-mutations";
import { recordAudit } from "@/server/people";
import { keyResults, objectives } from "@/server/schema";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const context = await contextOr401(request);
  if (isResponse(context)) return context;
  if (context.role !== "admin") return errorResponse("Only admins can import OKRs.", 403);
  const body = await readJson(request);
  const csv = typeof body?.csv === "string" ? body.csv : "";
  const actorId = context.session.user.id;
  const actorName = context.session.user.name || "Someone";
  const dryRun = body?.dryRun === true;
  if (!csv.trim()) return NextResponse.json({ error: "Provide CSV text to import." }, { status: 400 });

  const validation = await validateOkrCsv(context.companyId, csv);
  if (validation.errors.length || dryRun) {
    return NextResponse.json({
      dryRun,
      committed: false,
      errors: validation.errors,
      plannedObjectives: validation.plannedObjectives,
      plannedKeyResults: validation.plannedKeyResults,
    }, { status: validation.errors.length ? 400 : 200 });
  }

  const result = await getDb().transaction(async (transaction) => {
    const objectiveIds: string[] = [];
    const objectiveNotices: OwnerAssignmentNotice[] = [];
    const keyResultNotices: OwnerAssignmentNotice[] = [];
    for (const { objective, keyResults: resultPlans } of validation.groups) {
      const [{ id: objectiveId }] = await transaction.insert(objectives).values({
        ...objective,
        companyId: context.companyId,
        createdBy: actorId,
      }).returning({ id: objectives.id });
      objectiveIds.push(objectiveId);
      const assignment = { recipientId: objective.ownerId, objectiveId, goalTitle: objective.title };
      objectiveNotices.push(assignment);
      for (const plan of resultPlans) {
        const progress = calculateProgress(plan.baseline, plan.target, plan.current, plan.direction, plan.metricType);
        const [{ id: keyResultId }] = await transaction.insert(keyResults).values({
          ...plan,
          companyId: context.companyId,
          objectiveId,
          baseline: plan.baseline.toString(),
          target: plan.target.toString(),
          current: plan.current.toString(),
          progress: progress.toFixed(2),
          ownerId: objective.ownerId,
        }).returning({ id: keyResults.id });
        keyResultNotices.push({ ...assignment, keyResultId, keyResultTitle: plan.title });
      }
      await refreshObjectiveProgress(transaction, objectiveId, context.companyId);
    }
    const { plannedObjectives: objectiveCount, plannedKeyResults: keyResultCount } = validation;
    await recordAudit(transaction, {
      companyId: context.companyId,
      actorId,
      action: "okrs_imported",
      entityType: "import",
      entityId: "okr-import",
      reason: `Imported ${objectiveCount} objectives and ${keyResultCount} key results from CSV`,
      details: { objectiveCount, keyResultCount },
    });
    const notified = await notifyNewOwners(transaction, context.companyId, actorId, actorName, "import", [
      ...objectiveNotices,
      ...keyResultNotices,
    ]);
    return { objectiveIds, notified };
  });
  await deliverNotificationEmails(result.notified);

  return NextResponse.json({
    dryRun: false,
    committed: true,
    errors: [],
    plannedObjectives: validation.plannedObjectives,
    plannedKeyResults: validation.plannedKeyResults,
    objectiveIds: result.objectiveIds,
  });
}
