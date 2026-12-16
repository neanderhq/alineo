import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { getDb } from "./db";
import { assertCycleNotClosed, lockCycleForMutation } from "./okr-mutations";
import { canEditKeyResult, canManagePrivacy, loadAccessIndex, viewerFromContext, type ObjectiveAccessFacts } from "./org-access";
import type { RequestContext } from "./request-context";
import { keyResults, objectives } from "./schema";
import { InputError } from "./objectives";

type Transaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

export async function archiveObjectiveAndKeyResults(transaction: Transaction, objectiveId: string) {
  const archivedAt = new Date();
  await transaction.update(objectives).set({ archivedAt, updatedAt: archivedAt })
    .where(eq(objectives.id, objectiveId));
  await transaction.update(keyResults).set({ archivedAt, archivedWithObjective: true, updatedAt: archivedAt })
    .where(and(eq(keyResults.objectiveId, objectiveId), isNull(keyResults.archivedAt)));
}

export async function restoreObjectiveAndKeyResults(transaction: Transaction, objectiveId: string) {
  const restoredAt = new Date();
  const restoredObjectives = await transaction.update(objectives).set({ archivedAt: null, updatedAt: restoredAt })
    .where(and(eq(objectives.id, objectiveId), isNotNull(objectives.archivedAt)));
  if (restoredObjectives.rowCount !== 1) return;
  await transaction.update(keyResults).set({ archivedAt: null, archivedWithObjective: false, updatedAt: restoredAt })
    .where(and(eq(keyResults.objectiveId, objectiveId), eq(keyResults.archivedWithObjective, true), isNotNull(keyResults.archivedAt)));
}

export async function loadArchivableObjective(transaction: Transaction, context: RequestContext, objectiveId: string) {
  const [objective] = await transaction.select().from(objectives)
    .where(and(eq(objectives.id, objectiveId), eq(objectives.companyId, context.companyId))).limit(1);
  if (!objective) throw new InputError("Goal not found.", 404);
  const facts = await loadAccessIndex(transaction, context.companyId, [objective.id]).then((index) => index.factsFor(objective));
  const viewer = viewerFromContext(context);
  if (!canManagePrivacy(objective, viewer, facts)) throw new InputError("You cannot archive or restore this goal.", 403);
  const cycle = await lockCycleForMutation(transaction, context.companyId, objective.cycleId);
  assertCycleNotClosed(cycle.status, "goals");
  return objective;
}

export { loadArchivableObjective as loadEditableObjective };

export async function loadArchivableKeyResult(transaction: Transaction, context: RequestContext, keyResultId: string) {
  const [keyResult] = await transaction.select().from(keyResults)
    .where(and(eq(keyResults.id, keyResultId), eq(keyResults.companyId, context.companyId))).limit(1);
  if (!keyResult) throw new InputError("Key result not found.", 404);
  const [objective] = await transaction.select().from(objectives)
    .where(and(eq(objectives.id, keyResult.objectiveId), eq(objectives.companyId, context.companyId))).limit(1);
  if (!objective) throw new InputError("Goal not found.", 404);
  const viewer = viewerFromContext(context);
  const facts = await loadAccessIndex(transaction, context.companyId, [objective.id]).then((index) => index.factsFor(objective));
  if (!canEditKeyResult(objective, keyResult, viewer, facts, [])) throw new InputError("You cannot archive or restore this key result.", 403);
  const cycle = await lockCycleForMutation(transaction, context.companyId, objective.cycleId);
  assertCycleNotClosed(cycle.status, "key results");
  return keyResult;
}
