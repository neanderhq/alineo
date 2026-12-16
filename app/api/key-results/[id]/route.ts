import { and, eq, isNull } from "drizzle-orm";
import { setTimeout as delay } from "node:timers/promises";
import { NextResponse } from "next/server";
import { contextOr401, errorResponse, isResponse, isUuid, readJson } from "@/server/api-utils";
import { getDb } from "@/server/db";
import { deliverNotificationEmails, notifyNewOwners } from "@/server/notifications";
import { keyResultEditors, keyResults, krCheckIns, objectives, okrCycles } from "@/server/schema";
import { calculateProgress } from "@/server/okr-math";
import { assertCycleAllowsCheckIn, assertCycleNotClosed, lockCycleForMutation, recomputeKeyResultFromCheckIns, refreshObjectiveProgress, todayWithinCycle } from "@/server/okr-mutations";
import { lockActiveGoalActor } from "@/server/org-access";
import {
  assertActiveMembers,
  canAssignKeyResultUsers,
  canEditKeyResult,
  canEditObjective,
  canViewObjective,
  InputError,
  loadObjectiveAccessFacts,
  parseKeyResultInput,
  replaceKeyResultEditors,
  viewerFromChart,
} from "@/server/objectives";
import { recordAudit } from "@/server/people";

const assignmentBusy = Symbol("goal assignment is busy");

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await contextOr401(request);
  if (isResponse(context)) return context;
  const { id } = await params;
  if (!isUuid(id)) return errorResponse("Key result not found in this workspace.", 404);

  const body = await readJson(request);
  const version = typeof body?.version === "number" ? body.version : undefined;
  if (!body || !Number.isSafeInteger(version) || (version as number) < 1) {
    return errorResponse("Include the current key result version to save your changes.", 400);
  }
  if (body.archived !== undefined && body.archived !== true) return errorResponse("Archived key results cannot be restored here.", 400);

  const actorId = context.session.user.id;
  const actorName = context.session.user.name || "Someone";
  try {
    const input = parseKeyResultInput(body);
    const archiving = body.archived === true;
    const changedKeys = Object.keys(input);
    if (!archiving && !changedKeys.length) return errorResponse("Provide a change to save.", 400);
    const checkInOnly = !archiving && changedKeys.every((key) => key === "current");
    const changesAssignments = input.ownerId !== undefined || input.editorIds !== undefined;

    const update = () => getDb().transaction(async (transaction) => {
      if (!await lockActiveGoalActor(transaction, context.companyId, actorId, changesAssignments)) {
        throw new InputError("Workspace membership is no longer active.", 403);
      }
      let notified: string[] = [];
      const [row] = await transaction.select({ keyResult: keyResults, objective: objectives, cycleStatus: okrCycles.status, cycleStartDate: okrCycles.startDate, cycleEndDate: okrCycles.endDate })
        .from(keyResults)
        .innerJoin(objectives, and(eq(objectives.id, keyResults.objectiveId), eq(objectives.companyId, context.companyId)))
        .innerJoin(okrCycles, eq(okrCycles.id, objectives.cycleId))
        .where(and(
          eq(keyResults.id, id),
          eq(keyResults.companyId, context.companyId),
          isNull(keyResults.archivedAt),
          isNull(objectives.archivedAt),
        ))
        .for("update", { of: keyResults })
        .limit(1);
      if (!row) throw new InputError("Key result not found in this workspace.", 404);
      const { keyResult } = row;
      let { objective } = row;
      if (changesAssignments) {
        // Archival locks the goal first. Release the key result before retrying if the goal is locked.
        const [currentObjective] = await transaction.select().from(objectives).where(and(
          eq(objectives.id, objective.id), eq(objectives.companyId, context.companyId), isNull(objectives.archivedAt),
        )).for("no key update", { of: objectives, skipLocked: true }).limit(1);
        if (!currentObjective) return assignmentBusy;
        objective = currentObjective;
      }
      const facts = await loadObjectiveAccessFacts(transaction, context.companyId, objective.id, objective.ownerId);
      const viewer = viewerFromChart(facts.chart, actorId);
      if (!viewer) throw new InputError("Workspace membership is no longer active.", 403);
      if (!canViewObjective(objective, viewer, facts)) throw new InputError("Key result not found in this workspace.", 404);
      const cycleState = archiving || input.current !== undefined
        ? await lockCycleForMutation(transaction, context.companyId, objective.cycleId)
        : { status: row.cycleStatus, archivedAt: null };
      assertCycleNotClosed(cycleState.status, "key results");
      if (input.current !== undefined) assertCycleAllowsCheckIn(cycleState);
      if (keyResult.version !== version) {
        return NextResponse.json({
          error: "This key result changed elsewhere. Reload to see the latest values before saving.",
          version: keyResult.version,
          current: keyResult.current,
          title: keyResult.title,
        }, { status: 409 });
      }

      const krEditors = await transaction.select({ userId: keyResultEditors.userId }).from(keyResultEditors).where(eq(keyResultEditors.keyResultId, id));
      const existingEditorIds = new Set(krEditors.map((editor) => editor.userId));
      const goalEditor = canEditObjective(objective, viewer, facts);
      const unowned = !objective.ownerId && !keyResult.ownerId;
      // Named key result editors may only check in; content edits need the owner, their managers or a goal editor.
      const canCheckIn = canEditKeyResult(objective, keyResult, viewer, facts, existingEditorIds);
      const canEditContent = canEditKeyResult(objective, keyResult, viewer, facts, []);
      if (checkInOnly ? !canCheckIn : !canEditContent) {
        throw new InputError("You do not have permission to update this key result.", 403);
      }
      if (changesAssignments && !(goalEditor || unowned)) {
        throw new InputError("Only goal owners, editors, managers and admins can reassign key results.", 403);
      }

      if (archiving) {
        const [archived] = await transaction.update(keyResults).set({
          archivedAt: new Date(), archivedWithObjective: false, version: keyResult.version + 1, updatedAt: new Date(),
        })
          .where(eq(keyResults.id, id)).returning();
        await refreshObjectiveProgress(transaction, objective.id, context.companyId);
        await recordAudit(transaction, {
          companyId: context.companyId,
          cycleId: objective.cycleId,
          actorId,
          action: "key_result_archived",
          entityType: "key_result",
          entityId: id,
          reason: `Archived key result "${keyResult.title}"`,
        });
        return { keyResult: archived, notified: [] };
      }

      if (input.ownerId) await assertActiveMembers(transaction, context.companyId, [input.ownerId], "The key result owner");
      if (input.editorIds) await assertActiveMembers(transaction, context.companyId, input.editorIds, "Key result editors");
      if (!canAssignKeyResultUsers(objective, viewer, facts, {
        ownerId: input.ownerId === keyResult.ownerId ? undefined : input.ownerId,
        editorIds: input.editorIds?.filter((editorId) => !existingEditorIds.has(editorId)),
      })) {
        throw new InputError("You do not have permission to grant access to this goal.", 403);
      }

      const next = {
        baseline: input.baseline ?? Number(keyResult.baseline),
        target: input.target ?? Number(keyResult.target),
        current: input.current ?? Number(keyResult.current),
        direction: input.direction ?? keyResult.direction,
        metricType: input.metricType ?? keyResult.metricType,
      };
      const metricChanged = ["baseline", "target", "current", "direction", "metricType"].some((key) => key in input);
      let progress: number | undefined;
      if (metricChanged) {
        try {
          progress = calculateProgress(next.baseline, next.target, next.current, next.direction, next.metricType);
        } catch (error) {
          throw new InputError(error instanceof Error ? error.message : "Invalid key result values.");
        }
      }

      // `current` and `progress` are never written directly: a new value is appended to the check-in ledger,
      // and any metric change re-derives them from the winning check-in (which also bumps the version).
      const { editorIds, baseline, target, current, ...fields } = input;
      let [updated] = await transaction.update(keyResults).set({
        ...fields,
        ...(baseline !== undefined ? { baseline: baseline.toString() } : {}),
        ...(target !== undefined ? { target: target.toString() } : {}),
        ...(metricChanged ? {} : { version: keyResult.version + 1 }),
        updatedAt: new Date(),
      }).where(eq(keyResults.id, id)).returning();
      if (editorIds) await replaceKeyResultEditors(transaction, context.companyId, id, editorIds);
      if (current !== undefined) {
        await transaction.insert(krCheckIns).values({
          companyId: context.companyId,
          cycleId: objective.cycleId,
          objectiveId: objective.id,
          keyResultId: id,
          authorId: actorId,
          effectiveDate: todayWithinCycle({ startDate: row.cycleStartDate, endDate: row.cycleEndDate }),
          value: current.toString(),
          progress: progress!.toFixed(2),
          confidence: keyResult.confidence,
          note: "Updated from the key result form",
        });
      }
      if (metricChanged) {
        updated = (await recomputeKeyResultFromCheckIns(transaction, id, context.companyId)).keyResult;
        await refreshObjectiveProgress(transaction, objective.id, context.companyId);
      }

      if ((baseline !== undefined && baseline !== Number(keyResult.baseline)) || (target !== undefined && target !== Number(keyResult.target))) {
        await recordAudit(transaction, {
          companyId: context.companyId,
          cycleId: objective.cycleId,
          actorId,
          action: "key_result_target_changed",
          entityType: "key_result",
          entityId: id,
          reason: `Changed baseline/target of "${updated.title}"`,
          details: {
            from: { baseline: keyResult.baseline, target: keyResult.target },
            to: { baseline: updated.baseline, target: updated.target },
          },
        });
      }
      if (input.ownerId !== undefined && input.ownerId !== keyResult.ownerId) {
        await recordAudit(transaction, {
          companyId: context.companyId,
          cycleId: objective.cycleId,
          actorId,
          action: "key_result_owner_changed",
          entityType: "key_result",
          entityId: id,
          reason: `Changed owner of "${updated.title}"`,
          details: { from: keyResult.ownerId, to: input.ownerId },
        });
      }
      if (input.ownerId && input.ownerId !== keyResult.ownerId) {
        notified = await notifyNewOwners(transaction, context.companyId, actorId, actorName, `v${updated.version}`, [{
          recipientId: input.ownerId, objectiveId: objective.id, goalTitle: objective.title, keyResultId: id, keyResultTitle: updated.title,
        }]);
      }
      return { keyResult: updated, notified };
    });
    let result = await update();
    for (const wait of [20, 40, 80, 160, 320]) {
      if (result !== assignmentBusy) break;
      await delay(wait);
      result = await update();
    }
    if (result === assignmentBusy) return errorResponse("The goal is being updated. Try again shortly.", 409);
    if (isResponse(result)) return result;
    await deliverNotificationEmails(result.notified);
    return NextResponse.json({ keyResult: result.keyResult });
  } catch (error) {
    if (error instanceof InputError) return errorResponse(error.message, error.status);
    throw error;
  }
}
