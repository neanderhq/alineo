import { and, eq, isNull, lt, sql, type SQL } from "drizzle-orm";
import { getDb } from "./db";
import { canAcceptInvitation } from "./invitation-token";
import { sendInvitationEmail } from "./mailer";
import { auditLogs, companyMemberships, invitations, teamMemberships, teams, user } from "./schema";

export { createInvitationToken } from "./invitation-token";

export type Transaction = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type Executor = ReturnType<typeof getDb> | Transaction;

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const ROLES = ["admin", "manager", "member"] as const;
export type MembershipRole = (typeof ROLES)[number];

export function isRole(value: unknown): value is MembershipRole {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function invitationExpiry(from = Date.now()) {
  return new Date(from + INVITATION_TTL_MS);
}

export function inviteUrl(request: Request, token: string) {
  const base = process.env.ALINEO_APP_URL || new URL(request.url).origin;
  return new URL(`/invite?token=${encodeURIComponent(token)}`, base).toString();
}

/** True when making `managerId` the manager of `userId` would create a cycle (or a self-manager). */
export function createsReportingLoop(managers: Map<string, string | null>, userId: string, managerId: string) {
  const seen = new Set<string>();
  let current: string | null | undefined = managerId;
  while (current) {
    if (current === userId) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    current = managers.get(current);
  }
  return false;
}

export async function loadManagerMap(executor: Executor, companyId: string) {
  const rows = await executor.select({ userId: companyMemberships.userId, managerId: companyMemberships.managerId })
    .from(companyMemberships)
    .where(eq(companyMemberships.companyId, companyId));
  return new Map(rows.map((row) => [row.userId, row.managerId]));
}

/** Counts active admins, locking their rows so concurrent demotions cannot remove the last one. */
export async function countActiveAdmins(transaction: Transaction, companyId: string) {
  const rows = await transaction.select({ id: companyMemberships.id })
    .from(companyMemberships)
    .where(and(
      eq(companyMemberships.companyId, companyId),
      eq(companyMemberships.role, "admin"),
      eq(companyMemberships.isActive, true),
    ))
    .for("update");
  return rows.length;
}

export async function recordAudit(executor: Executor, entry: {
  companyId: string;
  cycleId?: string | null;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  reason: string;
  details?: Record<string, unknown>;
}) {
  await executor.insert(auditLogs).values({ ...entry, details: entry.details ?? {} });
}

export async function lockInvitationMembership(transaction: Transaction, companyId: string, recipient: SQL) {
  const [membership] = await transaction.select({
    id: companyMemberships.id,
    isActive: companyMemberships.isActive,
    // PostgreSQL's row version changes even for updates within the same millisecond.
    revision: sql<string>`concat(${companyMemberships.id}, ':', ${companyMemberships}.xmin, ':', extract(epoch from ${companyMemberships.updatedAt}))`,
  }).from(companyMemberships)
    .innerJoin(user, eq(user.id, companyMemberships.userId))
    .where(and(eq(companyMemberships.companyId, companyId), recipient))
    .limit(1).for("update", { of: companyMemberships });
  return membership;
}

/** Joins the recipient if the invitation still matches their membership state. */
export async function acceptInvitation(transaction: Transaction, invitation: typeof invitations.$inferSelect, userId: string) {
  const membership = await lockInvitationMembership(transaction, invitation.companyId, eq(companyMemberships.userId, userId));
  if (!canAcceptInvitation(invitation.token, membership)) return false;

  const managers = await loadManagerMap(transaction, invitation.companyId);
  let managerId = invitation.managerId;
  if (managerId && (!managers.has(managerId) || createsReportingLoop(managers, userId, managerId))) managerId = null;

  const now = new Date();
  if (membership) {
    await transaction.update(companyMemberships).set({
      role: invitation.role,
      managerId,
      ...(invitation.jobTitle ? { jobTitle: invitation.jobTitle } : {}),
      isActive: true,
      deactivatedAt: null,
      updatedAt: now,
    }).where(eq(companyMemberships.id, membership.id));
  } else {
    const [joined] = await transaction.insert(companyMemberships).values({
      companyId: invitation.companyId,
      userId,
      role: invitation.role,
      managerId,
      jobTitle: invitation.jobTitle,
    }).onConflictDoNothing({ target: [companyMemberships.companyId, companyMemberships.userId] })
      .returning({ id: companyMemberships.id });
    if (!joined) return false;
  }

  if (invitation.teamId) {
    const [team] = await transaction.select({ id: teams.id }).from(teams).where(and(
      eq(teams.id, invitation.teamId),
      eq(teams.companyId, invitation.companyId),
      isNull(teams.archivedAt),
    )).limit(1);
    if (team) {
      await transaction.insert(teamMemberships).values({
        companyId: invitation.companyId,
        teamId: team.id,
        userId,
      }).onConflictDoNothing();
    }
  }

  await transaction.update(invitations).set({
    status: "accepted",
    acceptedBy: userId,
    acceptedAt: now,
  }).where(eq(invitations.id, invitation.id));

  await recordAudit(transaction, {
    companyId: invitation.companyId,
    actorId: userId,
    action: "invitation_accepted",
    entityType: "invitation",
    entityId: invitation.id,
    reason: `Invitation accepted by ${invitation.email}`,
    details: { role: invitation.role, teamId: invitation.teamId, managerId },
  });
  return true;
}

/** Sends (or logs) the invitation link and records the delivery outcome on the invitation. */
export async function deliverInvitation(request: Request, invitation: { id: string; email: string; token: string }, companyName: string, inviterName: string) {
  const url = inviteUrl(request, invitation.token);
  const delivery = await sendInvitationEmail({ to: invitation.email, url, companyName, inviterName });
  await getDb().update(invitations).set({
    emailDeliveryStatus: delivery.status,
    emailError: delivery.error,
  }).where(eq(invitations.id, invitation.id));
  return { ...delivery, url };
}

/** Marks pending invitations past their expiry as expired so listings stay accurate. */
export async function expireStaleInvitations(companyId: string) {
  await getDb().update(invitations).set({ status: "expired" }).where(and(
    eq(invitations.companyId, companyId),
    eq(invitations.status, "pending"),
    lt(invitations.expiresAt, new Date()),
  ));
}
