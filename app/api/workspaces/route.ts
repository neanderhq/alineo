import { NextResponse } from "next/server";
import { desc, eq, sql } from "drizzle-orm";
import { errorResponse } from "@/server/api-utils";
import { cookieOptions, getSession } from "@/server/auth";
import { sameOrigin } from "@/server/request-origin";
import { getDb } from "@/server/db";
import { quarterlyPresetDates } from "@/server/okr-math";
import { recordAudit } from "@/server/people";
import { companies, companyMemberships, okrCycles } from "@/server/schema";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return errorResponse("Request origin was not accepted.", 403);
  let session;
  try { session = await getSession(request.headers); }
  catch { return errorResponse("Sign-in is temporarily unavailable. Try again shortly.", 503); }
  if (!session) return errorResponse("Sign in to continue.", 401);

  const body = await request.json().catch(() => ({}));
  const rawName = typeof body?.name === "string" ? body.name.trim() : "";

  if (rawName.length < 2 || rawName.length > 60) {
    return errorResponse("Workspace name must be between 2 and 60 characters.", 400);
  }

  const database = getDb();
  const userId = session.user.id;

  try {
    const result = await database.transaction(async (transaction) => {
      await transaction.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
      const memberships = await transaction.select({
        id: companies.id, name: companies.name, role: companyMemberships.role, active: companyMemberships.isActive,
      }).from(companyMemberships).innerJoin(companies, eq(companies.id, companyMemberships.companyId))
        .where(eq(companyMemberships.userId, userId)).orderBy(desc(companyMemberships.createdAt));
      const active = memberships.find(row => row.active);
      if (memberships.length && !active) return null;
      // A retry from first-time setup lands in the workspace already created.
      if (body?.first === true && active) return active;

      // 1. Create company record
      const [newCompany] = await transaction.insert(companies).values({
        name: rawName,
      }).returning({ id: companies.id, name: companies.name });

      // 2. Grant creator Admin role
      await transaction.insert(companyMemberships).values({
        companyId: newCompany.id,
        userId,
        role: "admin",
        isActive: true,
      });

      // 3. Seed starter open quarterly cycle
      const now = new Date();
      const quarter = Math.floor(now.getMonth() / 3) + 1;
      const preset = quarterlyPresetDates(now.getFullYear(), quarter);
      await transaction.insert(okrCycles).values({
        companyId: newCompany.id,
        name: preset.name,
        startDate: preset.startDate,
        endDate: preset.endDate,
        status: "open",
        createdBy: userId,
      });

      // 4. Record audit log
      await recordAudit(transaction, {
        companyId: newCompany.id,
        actorId: userId,
        action: "company_created",
        entityType: "company",
        entityId: newCompany.id,
        reason: `Created workspace "${newCompany.name}"`,
      });

      return { ...newCompany, role: "admin" as const };
    });

    if (!result) return errorResponse("Your workspace access has been deactivated.", 403);
    const response = NextResponse.json({
      ok: true,
      company: { id: result.id, name: result.name, role: result.role },
    });

    response.cookies.set({
      name: "active_company_id",
      value: result.id,
      ...cookieOptions(),
    });

    return response;
  } catch (error) {
    return errorResponse(error instanceof Error ? error.message : "Could not create workspace.", 500);
  }
}
