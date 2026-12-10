import { sameOrigin } from "@/server/request-origin";
import { headers } from "next/headers";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { errorResponse, normalizeEmail, readJson } from "@/server/api-utils";
import { cookieOptions, getSession } from "@/server/auth";
import { getDb } from "@/server/db";
import { acceptInvitation } from "@/server/people";
import { companyMemberships, invitations } from "@/server/schema";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return errorResponse("Request origin was not accepted.", 403);
  const session = await getSession(await headers());
  if (!session) return errorResponse("Sign in to accept this invitation.", 401);

  const body = await readJson(request);
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (!token || token.length > 128) return errorResponse("Invitation not found.", 404);

  type Outcome = { error: string; status: number } | { error?: undefined; companyId: string };
  const outcome = await getDb().transaction(async (transaction): Promise<Outcome> => {
    const [invitation] = await transaction.select().from(invitations)
      .where(eq(invitations.token, token)).limit(1).for("update");
    if (!invitation) return { error: "Invitation not found.", status: 404 };
    if (normalizeEmail(session.user.email) !== invitation.email) {
      return { error: `This invitation was sent to ${invitation.email}. Sign in with that email to accept it.`, status: 403 };
    }
    if (invitation.status === "accepted") {
      if (invitation.acceptedBy !== session.user.id) return { error: "This invitation has already been used.", status: 409 };
      const [membership] = await transaction.select({ isActive: companyMemberships.isActive }).from(companyMemberships)
        .where(and(eq(companyMemberships.companyId, invitation.companyId), eq(companyMemberships.userId, session.user.id))).limit(1);
      return membership?.isActive ? { companyId: invitation.companyId }
        : { error: "This invitation is no longer valid. Ask your admin for a new one.", status: 410 };
    }
    if (invitation.status === "revoked") return { error: "This invitation was revoked. Ask your admin for a new one.", status: 410 };
    if (invitation.status === "expired" || invitation.expiresAt <= new Date()) {
      if (invitation.status !== "expired") {
        await transaction.update(invitations).set({ status: "expired" }).where(eq(invitations.id, invitation.id));
      }
      return { error: "This invitation has expired. Ask your admin to resend it.", status: 410 };
    }
    if (!await acceptInvitation(transaction, invitation, session.user.id)) {
      await transaction.update(invitations).set({ status: "revoked" }).where(eq(invitations.id, invitation.id));
      return { error: "This invitation is no longer valid. Ask your admin for a new one.", status: 410 };
    }
    return { companyId: invitation.companyId };
  });

  if (outcome.error !== undefined) return errorResponse(outcome.error, outcome.status);
  const response = NextResponse.json({ accepted: true, companyId: outcome.companyId });
  response.cookies.set("active_company_id", outcome.companyId, cookieOptions());
  return response;
}
