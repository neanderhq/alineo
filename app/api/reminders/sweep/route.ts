import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { contextOr401, errorResponse, isResponse, readJson } from "@/server/api-utils";
import {
  companySweepToken, enableManagedSweep, isCompanyId, scheduleCompanySweep, scheduleToken, sweepToken,
} from "@/server/reminder-scheduling";
import { runReminderSweep } from "@/server/reminders";

export const dynamic = "force-dynamic";

function bearerMatches(request: Request, secret: string | null) {
  const header = request.headers.get("authorization") ?? "";
  if (!secret || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice("Bearer ".length));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Creates due reminders. The declared managed scheduler function calls this route for all
 * companies, or for one company when a workspace admin scheduled that run. An admin can also run
 * it directly from the Cycles page for their own company.
 */
export async function POST(request: Request) {
  if (bearerMatches(request, scheduleToken())) {
    const settings = await readJson(request);
    if (settings?.enableDaily !== true) return errorResponse("Expected a daily scheduling request.", 400);
    const status = await enableManagedSweep(settings.runInitialSweep === true);
    if (status === "unavailable") return errorResponse("Managed scheduling is still being provisioned.", 503);
    if (status === "failed") return errorResponse("Could not enable daily reminders. Try again.", 502);
    return NextResponse.json({ status });
  }
  if (bearerMatches(request, sweepToken())) {
    return NextResponse.json(await runReminderSweep(null));
  }
  const company = new URL(request.url).searchParams.get("company");
  if (isCompanyId(company) && bearerMatches(request, companySweepToken(company))) {
    return NextResponse.json(await runReminderSweep(company));
  }
  const context = await contextOr401(request);
  if (isResponse(context)) return context;
  if (context.role !== "admin") return errorResponse("Only admins can run reminders.", 403);
  const body = await readJson(request);
  if (body?.enableDaily === true) {
    return errorResponse("Only deployment operators can enable daily reminders.", 403);
  }
  if (body?.scheduleSweep === true) {
    // One run for this workspace only, through the managed Scheduler and the declared function.
    const scheduled = await scheduleCompanySweep(context.companyId);
    if (scheduled.status === "unavailable") return errorResponse("Managed scheduling is temporarily unavailable.", 503);
    if (scheduled.status === "failed") return errorResponse("Could not schedule reminders. Try again.", 502);
    if (scheduled.status === "pending") {
      const response = errorResponse("A reminder run is already being scheduled.", 409);
      response.headers.set("Retry-After", "1");
      return response;
    }
    if (scheduled.status === "limited") {
      const response = errorResponse("The shared reminder scheduling limit was reached. Try again shortly.", 429);
      response.headers.set("Retry-After", "60");
      return response;
    }
    return NextResponse.json(scheduled);
  }
  return NextResponse.json(await runReminderSweep(context.companyId));
}
