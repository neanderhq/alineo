import { NextResponse } from "next/server";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { contextOr401, errorResponse, isResponse } from "@/server/api-utils";
import { getDb } from "@/server/db";
import { InputError } from "@/server/objectives";
import { assertCycleNotClosed, lockCycleForMutation, refreshObjectiveProgress } from "@/server/okr-mutations";
import { canAssignKeyResultUsers, canEditKeyResult, canViewObjective, loadObjectiveAccessFacts, lockActiveGoalActor, viewerFromChart } from "@/server/org-access";
import { recordAudit } from "@/server/people";
import { keyResultEditors, keyResults, objectives } from "@/server/schema";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await contextOr401(_request);
  if (isResponse(context)) return context;
  const { id } = await params;
  return getDb().transaction(async (transaction) => {
    if (!await lockActiveGoalActor(transaction, context.companyId, context.session.user.id, true)) {
      return errorResponse("Workspace membership is no longer active.", 403);
    }
    const [row] = await transaction.select({ keyResult: keyResults, objective: objectives })
      .from(keyResults)
      .innerJoin(objectives, and(eq(objectives.id, keyResults.objectiveId), eq(objectives.companyId, context.companyId)))
      .where(and(eq(keyResults.id, id), eq(keyResults.companyId, context.companyId),
        isNotNull(keyResults.archivedAt), isNull(objectives.archivedAt)))
      .for("update", { of: [keyResults, objectives] })
      .limit(1);
    if (!row) return errorResponse("Archived key result not found.", 404);
    const { keyResult, objective } = row;
    const facts = await loadObjectiveAccessFacts(transaction, context.companyId, objective.id, objective.ownerId);
    const viewer = viewerFromChart(facts.chart, context.session.user.id);
    if (!viewer) return errorResponse("Workspace membership is no longer active.", 403);
    if (!canViewObjective(objective, viewer, facts)) return errorResponse("Archived key result not found.", 404);
    if (!canEditKeyResult(objective, keyResult, viewer, facts, [])) {
      return errorResponse("You cannot archive or restore this key result.", 403);
    }

    const editors = await transaction.select({ userId: keyResultEditors.userId }).from(keyResultEditors)
      .where(and(eq(keyResultEditors.keyResultId, id), eq(keyResultEditors.companyId, context.companyId)));
    if (!canAssignKeyResultUsers(objective, viewer, facts, {
      ownerId: keyResult.ownerId,
      editorIds: editors.map((editor) => editor.userId),
    })) {
      return errorResponse("You do not have permission to grant access to this goal.", 403);
    }

    const cycle = await lockCycleForMutation(transaction, context.companyId, objective.cycleId);
    assertCycleNotClosed(cycle.status, "key results");
    await transaction.update(keyResults).set({
      archivedAt: null, archivedWithObjective: false, updatedAt: new Date(),
    }).where(eq(keyResults.id, keyResult.id));
    await refreshObjectiveProgress(transaction, keyResult.objectiveId, context.companyId);
    await recordAudit(transaction, {
      companyId: context.companyId,
      actorId: context.session.user.id,
      action: "key_result_restored",
      entityType: "key_result",
      entityId: keyResult.id,
      reason: `Restored key result "${keyResult.title}"`,
    });
    return NextResponse.json({ restored: true });
  }).catch((error: unknown) => {
    if (error instanceof InputError) return errorResponse(error.message, error.status);
    throw error;
  });
}
