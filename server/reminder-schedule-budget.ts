import { and, count, eq, gt, lte, sql } from "drizzle-orm";
import { getDb } from "./db";
import { reminderScheduleAttempts } from "./schema";

// Leave headroom for operator scheduling and count attempts even when the provider fails.
const workspaceScheduleLimit = 10;
const lockScheduleBudget = sql`select pg_advisory_xact_lock(781361075, 2)`;
const recentAttemptCutoff = sql`statement_timestamp() - interval '1 minute'`;
const now = sql`statement_timestamp()`;

export function reserveWorkspaceSchedule(companyId: string, scheduledFor: Date) {
  return getDb().transaction(async (tx) => {
    await tx.execute(lockScheduleBudget);
    const [existing] = await tx.select({
      status: reminderScheduleAttempts.status,
      at: reminderScheduleAttempts.scheduledFor,
    }).from(reminderScheduleAttempts).where(and(
      eq(reminderScheduleAttempts.companyId, companyId),
      gt(reminderScheduleAttempts.scheduledFor, now),
    )).limit(1);
    if (existing) return { status: existing.status, at: existing.at.toISOString() };

    const [{ attempts }] = await tx.select({ attempts: count() }).from(reminderScheduleAttempts)
      .where(gt(reminderScheduleAttempts.attemptedAt, recentAttemptCutoff));
    if (attempts >= workspaceScheduleLimit) return { status: "limited" as const };

    await tx.delete(reminderScheduleAttempts).where(and(
      lte(reminderScheduleAttempts.attemptedAt, recentAttemptCutoff),
      lte(reminderScheduleAttempts.scheduledFor, now),
    ));
    await tx.insert(reminderScheduleAttempts).values({ companyId, scheduledFor });
    return { status: "reserved" as const };
  }, { isolationLevel: "read committed" });
}

export async function finishWorkspaceSchedule(companyId: string, scheduledFor: Date, status: "scheduled" | "failed") {
  await getDb().update(reminderScheduleAttempts).set({ status }).where(and(
    eq(reminderScheduleAttempts.companyId, companyId),
    eq(reminderScheduleAttempts.scheduledFor, scheduledFor),
  ));
}
