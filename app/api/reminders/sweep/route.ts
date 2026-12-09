import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { contextOr401, errorResponse, isResponse, readJson } from "@/server/api-utils";
import { enableManagedSweep, sweepToken } from "@/server/reminder-scheduling";
import { runReminderSweep } from "@/server/reminders";

export const dynamic = "force-dynamic";

function bearerMatches(request: Request) {
  const secret = sweepToken();
  const header = request.headers.get("authorization") ?? "";
  if (!secret || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice("Bearer ".length));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Creates due reminders. The declared managed scheduler function calls this route
 * (all companies); an admin can also run it from the Cycles page for their own company.
 */
export async function POST(request: Request) {
  if (bearerMatches(request)) {
    return NextResponse.json(await runReminderSweep(null));
  }
  const context = await contextOr401(request);
  if (isResponse(context)) return context;
  if (context.role !== "admin") return errorResponse("Only admins can run reminders.", 403);
  const settings = await readJson(request);
  if (settings?.enableDaily === true) {
    const status = await enableManagedSweep(settings.runInitialSweep === true);
    if (status === "unavailable") return errorResponse("Managed scheduling is still being provisioned.", 503);
    if (status === "failed") return errorResponse("Could not enable daily reminders. Try again.", 502);
    return NextResponse.json({ status });
  }
  return NextResponse.json(await runReminderSweep(context.companyId));
}
