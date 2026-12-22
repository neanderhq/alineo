import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "./db";
import { hasManagedEmail, sendEmail, type EmailResult } from "./email";
import {
  NOTIFICATION_EMAIL_ATTEMPT, NOTIFICATION_RECIPIENT_DAILY_LIMIT, NOTIFICATION_WORKSPACE_DAILY_LIMIT,
  PUBLIC_SENDER_DAILY_LIMIT, SENDER_DAILY_LIMIT, lockEmailSender, notificationEmailAttempt,
  priorityInvitationWorkspaces, publicSenderAttempt, recentSenderAttempts,
} from "./email-budget";
import { renderEmail } from "./email-template";
import { canViewObjective, loadAccessIndex, viewerFromChart } from "./org-access";
import type { Transaction } from "./people";
import { auditLogs, keyResults, notifications, objectives, user } from "./schema";

type Executor = ReturnType<typeof getDb> | Transaction;

export type NotificationType = (typeof notifications.$inferInsert)["type"];

export interface NotificationEntry {
  companyId: string;
  recipientId: string;
  actorId: string | null;
  type: NotificationType;
  title: string;
  body: string;
  /** Goal the notification links to; null links to the goals list. */
  objectiveId: string | null;
  entityType: "objective" | "key_result" | "user";
  entityId: string;
  /** Deterministic key; a repeat insert with the same recipient and key is ignored. */
  dedupKey: string;
}

export function checkInRequestKey(entityId: string, recipientId: string, now = new Date()) {
  return `check_in_request:${entityId}:${recipientId}:${now.toISOString().slice(0, 10)}`;
}

export function goalLink(objectiveId: string | null) {
  return objectiveId ? `/dashboard/goals?goal=${objectiveId}` : "/dashboard/goals";
}

/**
 * Inserts notifications, skipping any whose (company, recipient, dedupKey) already exists.
 * Returns the ids that were actually created. When an email provider is configured the new rows
 * start as `pending` (unless `email` is false); call `deliverNotificationEmails` after the transaction commits.
 */
export async function createNotifications(executor: Executor, entries: NotificationEntry[], { email = true } = {}) {
  if (!entries.length) return [];
  const status = email && hasManagedEmail() ? "pending" as const : "in_app_only" as const;
  const rows = await executor.insert(notifications).values(entries.map((entry) => ({
    companyId: entry.companyId,
    recipientId: entry.recipientId,
    actorId: entry.actorId,
    type: entry.type,
    title: entry.title.slice(0, 240),
    body: entry.body,
    linkPath: goalLink(entry.objectiveId),
    entityType: entry.entityType,
    entityId: entry.entityId,
    dedupKey: entry.dedupKey.slice(0, 240),
    emailStatus: status,
  }))).onConflictDoNothing().returning({ id: notifications.id });
  return rows.map((row) => row.id);
}

/** One goal or key result that just changed hands; its new owner is told about it. */
export interface OwnerAssignmentNotice {
  recipientId: string;
  objectiveId: string;
  goalTitle: string;
  keyResultId?: string;
  keyResultTitle?: string;
}

/**
 * Notifies people who were just made the owner of a goal or key result. Self-assignments are
 * skipped. Returns created notification ids; deliver emails with `deliverNotificationEmails`
 * after the transaction commits.
 */
export async function notifyNewOwners(executor: Executor, companyId: string, actorId: string, actorName: string, eventKey: string, assignments: OwnerAssignmentNotice[]) {
  const fresh = assignments.filter((assignment) => assignment.recipientId && assignment.recipientId !== actorId);
  if (!fresh.length) return [];
  return createNotifications(executor, fresh.map((assignment) => {
    const keyResult = Boolean(assignment.keyResultId);
    return {
      companyId,
      recipientId: assignment.recipientId,
      actorId,
      type: "assignment" as const,
      title: keyResult ? `${actorName} assigned you a key result` : `${actorName} assigned you a goal`,
      body: keyResult
        ? `You now own the key result "${assignment.keyResultTitle}" on the goal "${assignment.goalTitle}".`
        : `You now own the goal "${assignment.goalTitle}".`,
      objectiveId: assignment.objectiveId,
      entityType: keyResult ? "key_result" as const : "objective" as const,
      entityId: assignment.keyResultId ?? assignment.objectiveId,
      dedupKey: `assignment:${keyResult ? "key_result" : "objective"}:${assignment.keyResultId ?? assignment.objectiveId}:${assignment.recipientId}:${eventKey}`,
    };
  }));
}

function absoluteLink(path: string | null) {
  const base = process.env.ALINEO_APP_URL;
  if (!path || !base) return null;
  try {
    const origin = new URL(base);
    const url = new URL(path, origin);
    return ["https:", "http:"].includes(url.protocol) && url.origin === origin.origin && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

async function recipientCanViewGoal(database: Executor, { companyId, recipientId, entityType, entityId }: typeof notifications.$inferSelect) {
  if (entityType !== "objective" && entityType !== "key_result") return true;
  if (!entityId) return false;

  const canonicalEntityId = entityId.toLowerCase();
  let objectiveId = canonicalEntityId;
  if (entityType === "key_result") {
    const [result] = await database.select({ objectiveId: keyResults.objectiveId }).from(keyResults).where(and(
      eq(keyResults.companyId, companyId),
      eq(sql`${keyResults.id}::text`, canonicalEntityId),
      isNull(keyResults.archivedAt),
    )).limit(1);
    if (!result) return false;
    objectiveId = result.objectiveId;
  }

  const [objective] = await database.select().from(objectives).where(and(
    eq(objectives.companyId, companyId),
    eq(sql`${objectives.id}::text`, objectiveId),
    isNull(objectives.archivedAt),
  )).limit(1);
  if (!objective) return false;
  const index = await loadAccessIndex(database, companyId, [objective.id]);
  const viewer = viewerFromChart(index.chart, recipientId);
  return viewer !== null && canViewObjective(objective, viewer, index.factsFor(objective));
}

async function reserveNotificationEmail(
  database: ReturnType<typeof getDb>, notification: typeof notifications.$inferSelect, email: string,
): Promise<EmailResult | "reserved"> {
  const { companyId, recipientId, actorId, id } = notification;
  const mailbox = createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
  return database.transaction<EmailResult | "reserved">(async (tx) => {
    await tx.execute(lockEmailSender);
    // Read access after the lock wait so a queued send sees committed access changes.
    try {
      if (!await recipientCanViewGoal(tx, notification)) return { status: "in_app_only" };
    } catch {
      return { status: "failed", error: "Could not verify recipient goal access" };
    }
    const priorityWorkspaces = await priorityInvitationWorkspaces(tx);
    const { rows: [usage] } = await tx.execute<{
      workspace_count: number; recipient_count: number; sender_count: number; public_count: number;
    }>(sql`
      select
        (count(*) filter (where ${notificationEmailAttempt} and ${auditLogs.companyId} = ${companyId}))::int as workspace_count,
        (count(*) filter (where ${notificationEmailAttempt} and ${auditLogs.details}->>'mailbox' = ${mailbox}))::int as recipient_count,
        count(*)::int as sender_count,
        (count(*) filter (where ${publicSenderAttempt(priorityWorkspaces)}))::int as public_count
      from ${auditLogs}
      where ${recentSenderAttempts}
    `);
    if (usage.workspace_count >= NOTIFICATION_WORKSPACE_DAILY_LIMIT || usage.recipient_count >= NOTIFICATION_RECIPIENT_DAILY_LIMIT ||
        usage.sender_count >= SENDER_DAILY_LIMIT || usage.public_count >= PUBLIC_SENDER_DAILY_LIMIT) {
      return { status: "in_app_only" };
    }

    // The attempt counts once committed, even if the provider rejects it.
    await tx.insert(auditLogs).values({
      companyId, actorId: actorId ?? recipientId, action: NOTIFICATION_EMAIL_ATTEMPT,
      entityType: "notification", entityId: id, reason: "Reserved a notification email delivery",
      details: { mailbox }, createdAt: sql`statement_timestamp()`,
    });
    return "reserved";
  }, { isolationLevel: "read committed" });
}

/** Checks current goal access and reserves capacity before attempting email. */
export async function deliverNotificationEmail(notificationId: string) {
  const database = getDb();
  const [row] = await database.select({ notification: notifications, email: user.email })
    .from(notifications)
    .innerJoin(user, eq(user.id, notifications.recipientId))
    .where(eq(notifications.id, notificationId))
    .limit(1);
  if (!row) return null;
  let result: EmailResult | "reserved" = { status: "in_app_only" };
  if (hasManagedEmail()) {
    try {
      result = await reserveNotificationEmail(database, row.notification, row.email);
    } catch {
      result = { status: "failed", error: "Could not reserve notification email delivery" };
    }
  }
  if (result === "reserved") {
    const link = absoluteLink(row.notification.linkPath);
    result = await sendEmail({
      to: row.email,
      subject: row.notification.title,
      text: [row.notification.body, link ? `Open in Neander Goals & OKRs: ${link}` : ""].filter(Boolean).join("\n\n"),
      html: renderEmail({
        title: row.notification.title,
        preview: row.notification.body.trim().slice(0, 160) || row.notification.title,
        body: row.notification.body,
        action: link ? { label: "Open in Neander Goals & OKRs", url: link } : undefined,
      }),
    });
  }
  const [updated] = await database.update(notifications).set({
    emailStatus: result.status,
    emailError: result.status === "failed" ? result.error : null,
    emailAttempts: sql`${notifications.emailAttempts} + 1`,
    lastAttemptAt: new Date(),
  }).where(eq(notifications.id, notificationId)).returning({
    emailStatus: notifications.emailStatus,
    emailError: notifications.emailError,
    emailAttempts: notifications.emailAttempts,
  });
  return updated;
}

/** Sends the emails for freshly created notifications; a no-op without an email provider. */
export async function deliverNotificationEmails(ids: string[]) {
  if (!ids.length || !hasManagedEmail()) return;
  for (const id of ids) await deliverNotificationEmail(id);
}

/** Marks unread notifications about an entity as read, e.g. stale reminders once someone checks in. */
export async function resolveNotifications(executor: Executor, companyId: string, entityId: string, types: NotificationType[]) {
  await executor.update(notifications).set({ readAt: new Date() }).where(and(
    eq(notifications.companyId, companyId),
    eq(notifications.entityId, entityId),
    inArray(notifications.type, types),
    isNull(notifications.readAt),
  ));
}

/** Marks unread notifications about any listed entity as read, e.g. stale check-in requests when a cycle closes. */
export async function resolveNotificationsForEntities(executor: Executor, companyId: string, entityIds: string[], types: NotificationType[]) {
  if (!entityIds.length) return 0;
  const rows = await executor.update(notifications).set({ readAt: new Date() }).where(and(
    eq(notifications.companyId, companyId),
    inArray(notifications.entityId, entityIds),
    inArray(notifications.type, types),
    isNull(notifications.readAt),
  )).returning({ id: notifications.id });
  return rows.length;
}
