import { NextResponse } from "next/server";
import { contextOr401, errorResponse, isResponse, isUuid } from "@/server/api-utils";
import { deliverInvitation, InvitationRevokedError } from "@/server/people";
import { hasRole } from "@/server/request-context";

export async function POST(request: Request, ctx: RouteContext<"/api/invitations/[id]/resend">) {
  const context = await contextOr401(request);
  if (isResponse(context)) return context;
  if (!hasRole(context.role, ["admin"])) return errorResponse("Only admins can resend invitations.", 403);
  const { id } = await ctx.params;
  if (!isUuid(id)) return errorResponse("Invitation not found.", 404);

  try {
    const delivery = await deliverInvitation(request, { id, companyId: context.companyId }, context.companyName, context.session.user, true);
    if (!delivery) return errorResponse("Only pending or expired invitations can be resent.", 409);
    return NextResponse.json({
      invitation: { id, status: delivery.invitationStatus, emailDeliveryStatus: delivery.status, emailError: delivery.error },
      inviteUrl: delivery.status === "sent" ? undefined : delivery.url,
    });
  } catch (error) {
    if (error instanceof InvitationRevokedError) return errorResponse("This invitation is no longer valid. Create a new invitation.", 410);
    throw error;
  }
}
