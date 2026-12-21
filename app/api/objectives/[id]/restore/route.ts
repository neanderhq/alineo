import { NextResponse } from "next/server";
import { and, eq, isNotNull } from "drizzle-orm";
import { contextOr401, errorResponse, isResponse } from "@/server/api-utils";
import { getDb } from "@/server/db";
import { restoreObjectiveAndKeyResults } from "@/server/archive";
import { assertCycleNotClosed, lockCycleForMutation, refreshObjectiveProgress } from "@/server/okr-mutations";
import { recordAudit } from "@/server/people";
import { objectives } from "@/server/schema";
import { InputError } from "@/server/objectives";
import { canManagePrivacy, loadObjectiveAccessFacts, viewerFromContext } from "@/server/org-access";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const context = await contextOr401(_request);
  if (isResponse(context)) return context;
  const { id } = await params;
  try {
    await getDb().transaction(async (transaction) => {
      const [objective] = await transaction.select().from(objectives)
        .where(and(eq(objectives.id, id), eq(objectives.companyId, context.companyId), isNotNull(objectives.archivedAt)))
        .for("no key update").limit(1);
      if (!objective) throw new InputError("Archived goal not found.", 404);
      const facts = await loadObjectiveAccessFacts(transaction, context.companyId, id, objective.ownerId);
      if (!canManagePrivacy(objective, viewerFromContext(context), facts)) throw new InputError("Only the goal owner, managers and admins can restore a goal.", 403);
      const cycle = await lockCycleForMutation(transaction, context.companyId, objective.cycleId);
      assertCycleNotClosed(cycle.status, "goals");
      await restoreObjectiveAndKeyResults(transaction, id);
      await refreshObjectiveProgress(transaction, id, context.companyId);
      await recordAudit(transaction, {
        companyId: context.companyId,
        cycleId: objective.cycleId,
        actorId: context.session.user.id,
        action: "objective_restored",
        entityType: "objective",
        entityId: id,
        reason: `Restored goal "${objective.title}"`,
      });
    });
    return NextResponse.json({ restored: true });
  } catch (error) {
    if (error instanceof InputError) return errorResponse(error.message, error.status);
    return errorResponse("Could not restore the goal.", 500);
  }
}
