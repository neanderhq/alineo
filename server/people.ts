import { and, asc, eq, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import { getDb } from "./db";
import { hasManagedEmail } from "./email";
import { canAcceptInvitation, renewInvitationToken } from "./invitation-token";
import { sendInvitationEmail } from "./mailer";
import { auditLogs, companies, companyMemberships, invitations, teamMemberships, teams, user } from "./schema";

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
    revision: companyMemberships.invitationRevision,
  }).from(companyMemberships)
    .innerJoin(user, eq(user.id, companyMemberships.userId))
    .where(and(eq(companyMemberships.companyId, companyId), recipient))
    .limit(1).for("update", { of: companyMemberships });
  return membership;
}

/** Joins the recipient if the invitation still matches their membership state. */
export async function acceptInvitation(transaction: Transaction, invitation: typeof invitations.$inferSelect, userId: string,
  membership: Awaited<ReturnType<typeof lockInvitationMembership>>) {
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

const DELIVERY_ATTEMPT = "invitation_delivery_attempt";
const WORKSPACE_DAILY_LIMIT = 100;
const INVITER_DAILY_LIMIT = 150;
const SENDER_DAILY_LIMIT = 300;
const RESERVED_SENDER_CAPACITY = 30;

export class InvitationRevokedError extends Error {}

/** Reserves a managed delivery before sending and leaves a limited resend's link valid. */
export async function deliverInvitation(
  request: Request,
  { id, companyId, token }: { id: string; companyId: string; token?: string },
  companyName: string,
  inviter: { id: string; name: string },
  resend = false,
) {
  const database = getDb();
  const managed = hasManagedEmail();
  const prepared = await database.transaction(async (tx) => {
    const target = and(eq(invitations.id, id), eq(invitations.companyId, companyId));
    const [recipient] = resend
      ? await tx.select({ email: invitations.email }).from(invitations).where(target).limit(1) : [];
    if (resend && !recipient) return null;
    // Member edits and recovery take this lock before the invitation row.
    const membership = recipient
      ? await lockInvitationMembership(tx, companyId, eq(sql`lower(${user.email})`, recipient.email)) : undefined;
    const [invitation] = await tx.select().from(invitations).where(and(
      target, token === undefined ? undefined : eq(invitations.token, token),
      recipient ? eq(invitations.email, recipient.email) : undefined,
    )).for("update");
    if (resend && invitation?.status === "revoked") return "revoked" as const;
    if (!invitation || (invitation.status !== "pending" && !(resend && invitation.status === "expired"))) return null;
    if (resend && !canAcceptInvitation(invitation.token, membership)) {
      await tx.update(invitations).set({ status: "revoked" }).where(eq(invitations.id, id));
      return "revoked" as const;
    }

    let limited = false;
    if (managed) {
      // Wait for workspace rows before reserving capacity on the shared sender.
      await tx.execute(sql`select pg_advisory_xact_lock(781361075, 1)`);
      const recipient = invitation.email.trim().toLowerCase();
      const configuredPriority = (process.env.ALINEO_PRIORITY_INVITATION_WORKSPACES ?? "").toLowerCase().split(",")
        .map(value => value.trim()).filter(value => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value));
      const existingPriority = configuredPriority.length ? await tx.select({ id: companies.id }).from(companies)
        .where(inArray(companies.id, configuredPriority)) : [];
      // Keep capacity for the first workspace on deployments without an override.
      const priorityWorkspaces = (existingPriority.length ? existingPriority
        : await tx.select({ id: companies.id }).from(companies).orderBy(asc(companies.createdAt), asc(companies.id)).limit(1))
        .map(({ id }) => id);
      const priorityWorkspace = inArray(auditLogs.companyId, priorityWorkspaces);
      const { rows: [usage] } = await tx.execute<{
        recipient_recent: boolean; workspace_count: number; inviter_count: number; sender_count: number; public_count: number;
      }>(sql`
        select
          coalesce(bool_or(${auditLogs.details}->>'recipient' = ${recipient}
            and (${auditLogs.companyId} = ${companyId} or ${auditLogs.actorId} = ${inviter.id})
            and ${auditLogs.createdAt} > statement_timestamp() - interval '1 minute'), false) as recipient_recent,
          (count(*) filter (where ${auditLogs.companyId} = ${companyId}))::int as workspace_count,
          (count(*) filter (where ${auditLogs.actorId} = ${inviter.id}))::int as inviter_count,
          count(*)::int as sender_count,
          (count(*) filter (where not (${priorityWorkspace})))::int as public_count
        from ${auditLogs}
        where ${auditLogs.action} = ${DELIVERY_ATTEMPT}
          and ${auditLogs.createdAt} > statement_timestamp() - interval '24 hours'
      `);
      const publicLimitReached = !priorityWorkspaces.includes(companyId) &&
        usage.public_count >= SENDER_DAILY_LIMIT - RESERVED_SENDER_CAPACITY;
      limited = usage.recipient_recent || usage.workspace_count >= WORKSPACE_DAILY_LIMIT ||
        usage.inviter_count >= INVITER_DAILY_LIMIT || usage.sender_count >= SENDER_DAILY_LIMIT || publicLimitReached;
      if (!limited) {
        // Count attempts even when the provider fails or its acknowledgement is lost.
        await tx.insert(auditLogs).values({
          companyId, actorId: inviter.id, action: DELIVERY_ATTEMPT, entityType: "invitation", entityId: id,
          reason: "Reserved an invitation email delivery", details: { recipient }, createdAt: sql`statement_timestamp()`,
        });
      }
    }

    const preserved = limited && resend && invitation.status === "pending" && invitation.expiresAt > new Date();
    if (!resend || preserved) return { invitation, limited, preserved };

    const [renewed] = await tx.update(invitations).set({
      token: renewInvitationToken(invitation.token),
      status: "pending",
      expiresAt: invitationExpiry(),
      emailDeliveryStatus: "pending",
      emailError: null,
    }).where(eq(invitations.id, id)).returning();
    await recordAudit(tx, {
      companyId, actorId: inviter.id, action: "invitation_resent", entityType: "invitation", entityId: id,
      reason: `Invitation for ${invitation.email} resent`,
    });
    return { invitation: renewed, limited, preserved: false };
  }, { isolationLevel: "read committed" });
  if (prepared === "revoked") throw new InvitationRevokedError();
  if (!prepared) return null;

  const { invitation, limited, preserved } = prepared;
  const url = inviteUrl(request, invitation.token);
  const delivery = limited
    ? { status: "limited" as const, error: "Invitation email limit reached. Try again later." }
    : await sendInvitationEmail({ to: invitation.email, url, companyName, inviterName: inviter.name });
  let tokenStillCurrent = true;
  if (!preserved) {
    const [updated] = await database.update(invitations).set({
      emailDeliveryStatus: delivery.status === "limited" ? "failed" : delivery.status,
      emailError: delivery.error,
    }).where(and(eq(invitations.id, id), eq(invitations.token, invitation.token)))
      .returning({ id: invitations.id });
    tokenStillCurrent = Boolean(updated);
  }
  return { ...delivery, url: tokenStillCurrent ? url : undefined, invitationStatus: invitation.status };
}

/** Marks pending invitations past their expiry as expired so listings stay accurate. */
export async function expireStaleInvitations(companyId: string) {
  await getDb().update(invitations).set({ status: "expired" }).where(and(
    eq(invitations.companyId, companyId),
    eq(invitations.status, "pending"),
    lt(invitations.expiresAt, new Date()),
  ));
}
