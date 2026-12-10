import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { contextOr401, errorResponse, isResponse, isUuid } from "@/server/api-utils";
import { getDb } from "@/server/db";
import { canAcceptInvitation, renewInvitationToken } from "@/server/invitation-token";
import { deliverInvitation, invitationExpiry, lockInvitationMembership, recordAudit } from "@/server/people";
import { hasRole } from "@/server/request-context";
import { invitations, user } from "@/server/schema";

export async function POST(request: Request, ctx: RouteContext<"/api/invitations/[id]/resend">) {
  const context = await contextOr401(request);
  if (isResponse(context)) return context;
  if (!hasRole(context.role, ["admin"])) return errorResponse("Only admins can resend invitations.", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return errorResponse("Invitation not found.", 404);

  // A fresh token invalidates the previous link; the 7-day window restarts.
  const renewed = await getDb().transaction(async (transaction) => {
    const target = and(
      eq(invitations.id, id),
      eq(invitations.companyId, context.companyId),
    );
    const [recipient] = await transaction.select({ email: invitations.email }).from(invitations).where(target).limit(1);
    if (!recipient) return null;
    const membership = await lockInvitationMembership(transaction, context.companyId, eq(sql`lower(${user.email})`, recipient.email));
    const [current] = await transaction.select({ email: invitations.email, token: invitations.token, status: invitations.status }).from(invitations)
      .where(and(target,eq(invitations.email,recipient.email))).for("update");
    if (current?.status === "revoked") return "revoked" as const;
    if (!current || (current.status !== "pending" && current.status !== "expired")) return null;

    if (!canAcceptInvitation(current.token, membership)) {
      await transaction.update(invitations).set({ status: "revoked" }).where(eq(invitations.id, id));
      return "revoked" as const;
    }

    const [invitation] = await transaction.update(invitations).set({
      token: renewInvitationToken(current.token),
      status: "pending",
      expiresAt: invitationExpiry(),
      emailDeliveryStatus: "pending",
      emailError: null,
    }).where(eq(invitations.id, id)).returning();
    await recordAudit(transaction, {
      companyId: context.companyId,
      actorId: context.session.user.id,
      action: "invitation_resent",
      entityType: "invitation",
      entityId: id,
      reason: `Invitation for ${invitation.email} resent`,
    });
    return invitation;
  });
  if (!renewed) return errorResponse("Only pending or expired invitations can be resent.", 409);
  if (renewed === "revoked") return errorResponse("This invitation is no longer valid. Create a new invitation.", 410);

  const delivery = await deliverInvitation(request, renewed, context.companyName, context.session.user.name);
  return NextResponse.json({
    invitation: { id: renewed.id, status: renewed.status, emailDeliveryStatus: delivery.status, emailError: delivery.error },
    inviteUrl: delivery.status === "sent" ? undefined : delivery.url,
  });
}
