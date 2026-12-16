import { and, eq, inArray, sql } from "drizzle-orm";
import type { Transaction } from "./people";
import { auditLogs, companies } from "./schema";

export const INVITATION_EMAIL_ATTEMPT = "invitation_delivery_attempt";
export const NOTIFICATION_EMAIL_ATTEMPT = "notification_delivery_attempt";
export const SENDER_DAILY_LIMIT = 300;
export const PUBLIC_SENDER_DAILY_LIMIT = SENDER_DAILY_LIMIT - 30;
export const NOTIFICATION_WORKSPACE_DAILY_LIMIT = 50;
export const NOTIFICATION_RECIPIENT_DAILY_LIMIT = 20;

export const lockEmailSender = sql`select pg_advisory_xact_lock(781361075, 1)`;
export const invitationEmailAttempt = eq(auditLogs.action, INVITATION_EMAIL_ATTEMPT);
export const notificationEmailAttempt = eq(auditLogs.action, NOTIFICATION_EMAIL_ATTEMPT);
export const recentSenderAttempts = and(
  inArray(auditLogs.action, [INVITATION_EMAIL_ATTEMPT, NOTIFICATION_EMAIL_ATTEMPT]),
  sql`${auditLogs.createdAt} > statement_timestamp() - interval '24 hours'`,
);

export async function priorityInvitationWorkspaces(tx: Transaction) {
  const configured = (process.env.ALINEO_PRIORITY_INVITATION_WORKSPACES ?? "").toLowerCase().split(",")
    .map(value => value.trim()).filter(value => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value));
  return configured.length ? (await tx.select({ id: companies.id }).from(companies)
    .where(inArray(companies.id, configured))).map(({ id }) => id) : [];
}

export function publicSenderAttempt(priorityWorkspaces: string[]) {
  return sql`not (${invitationEmailAttempt} and ${inArray(auditLogs.companyId, priorityWorkspaces)})`;
}
