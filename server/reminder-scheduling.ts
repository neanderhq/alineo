import { createHash, createHmac } from "node:crypto";
import { CreateScheduleCommand, SchedulerClient, UpdateScheduleCommand } from "@aws-sdk/client-scheduler";
import { fixtureAwsEndpoint } from "./provider-fixture";
import { finishWorkspaceSchedule, reserveWorkspaceSchedule } from "./reminder-schedule-budget";

const companyIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isCompanyId(value: unknown): value is string {
  return typeof value === "string" && companyIdPattern.test(value);
}

function deploymentToken(scope: "reminders" | "reminder-schedule" | `reminders:company:${string}`) {
  const key = process.env.ALINEO_SWEEP_KEY;
  if (!key || !process.env.ALINEO_APP_URL) return null;
  return createHmac("sha256", key).update(`alineo:${scope}:${new URL(process.env.ALINEO_APP_URL).origin}`).digest("hex");
}

export function sweepToken() {
  return deploymentToken("reminders");
}

export function scheduleToken() {
  return deploymentToken("reminder-schedule");
}

/** Scoped to one workspace, so a scheduled run it authorizes never reaches another company. */
export function companySweepToken(companyId: string) {
  return isCompanyId(companyId) ? deploymentToken(`reminders:company:${companyId}`) : null;
}

function schedulerTarget(input: Record<string, string>) {
  const Arn = process.env.ALINEO_SWEEP_FUNCTION_ARN;
  const RoleArn = process.env.AWS_SCHEDULER_EXECUTION_ROLE_ARN;
  if (!process.env.AWS_SCHEDULER_GROUP || !Arn || !RoleArn || !process.env.AWS_REGION) return null;
  return { Arn, RoleArn, Input: JSON.stringify(input),
    RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 900 } };
}

function nextMinute() {
  return new Date(Math.ceil((Date.now() + 90_000) / 60_000) * 60_000).toISOString();
}

/**
 * Schedules one reminder sweep for a single workspace through the managed Scheduler, so it runs
 * through the same function and callback as the daily sweep.
 */
export async function scheduleCompanySweep(companyId: string) {
  const token = companySweepToken(companyId);
  const Target = token && schedulerTarget({ token, company: companyId });
  if (!Target) return { status: "unavailable" as const };
  const origin = createHash("sha256").update(new URL(process.env.ALINEO_APP_URL!).origin).digest("hex").slice(0, 20);
  const company = createHash("sha256").update(companyId).digest("hex").slice(0, 12);
  const at = nextMinute();
  const scheduledFor = new Date(at);
  try {
    const reservation = await reserveWorkspaceSchedule(companyId, scheduledFor);
    if (reservation.status === "scheduled") return { status: "scheduled" as const, at: reservation.at };
    if (reservation.status !== "reserved") return { status: reservation.status };
  } catch {
    return { status: "unavailable" as const };
  }

  const schedule = {
    GroupName: process.env.AWS_SCHEDULER_GROUP, Name: `alineo-sweep-${origin}-${company}-${at.slice(0, 16).replace(/\D/g, "")}`,
    ScheduleExpression: `at(${at.slice(0, 19)})`, ScheduleExpressionTimezone: "UTC",
    FlexibleTimeWindow: { Mode: "OFF" as const }, State: "ENABLED" as const,
    ActionAfterCompletion: "DELETE" as const, Target,
  };
  let client: SchedulerClient | undefined;
  let status: "scheduled" | "failed" = "scheduled";
  try {
    client = new SchedulerClient({ region: process.env.AWS_REGION, endpoint: fixtureAwsEndpoint(), maxAttempts: 1 });
    try { await client.send(new CreateScheduleCommand(schedule), { abortSignal: AbortSignal.timeout(10_000) }); }
    catch (error) {
      // The same workspace already has a run scheduled for that minute.
      if ((error as { name?: string }).name !== "ConflictException") throw error;
    }
  } catch {
    status = "failed";
  } finally {
    client?.destroy();
  }

  try {
    await finishWorkspaceSchedule(companyId, scheduledFor, status);
  } catch {
    return { status: "unavailable" as const };
  }
  return status === "scheduled" ? { status, at } : { status };
}

export async function enableManagedSweep(runInitialSweep = false) {
  const token = sweepToken();
  const GroupName = process.env.AWS_SCHEDULER_GROUP;
  const Arn = process.env.ALINEO_SWEEP_FUNCTION_ARN;
  const RoleArn = process.env.AWS_SCHEDULER_EXECUTION_ROLE_ARN;
  if (!token || !GroupName || !Arn || !RoleArn || !process.env.AWS_REGION) return "unavailable";

  const fingerprint = createHash("sha256").update(new URL(process.env.ALINEO_APP_URL!).origin).digest("hex").slice(0, 20);
  const schedule = {
    GroupName, Name: `alineo-cadence-${fingerprint}`,
    ScheduleExpression: "cron(0 9 * * ? *)", ScheduleExpressionTimezone: "UTC",
    FlexibleTimeWindow: { Mode: "OFF" as const }, State: "ENABLED" as const,
    Target: { Arn, RoleArn, Input: JSON.stringify({ token }),
      RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 900 } },
  };
  let client: SchedulerClient | undefined;
  try {
    client = new SchedulerClient({ region: process.env.AWS_REGION, endpoint: fixtureAwsEndpoint(), maxAttempts: 1 });
    const options = () => ({ abortSignal: AbortSignal.timeout(10_000) });
    try { await client.send(new CreateScheduleCommand(schedule), options()); }
    catch (error) {
      if ((error as { name?: string }).name !== "ConflictException") throw error;
      await client.send(new UpdateScheduleCommand(schedule), options());
    }
    if (runInitialSweep) {
      const start = nextMinute();
      const first = {
        ...schedule,
        Name: `${schedule.Name}-first-${start.slice(0, 16).replace(/\D/g, "")}`,
        ScheduleExpression: `at(${start.slice(0, 19)})`,
        ActionAfterCompletion: "DELETE" as const,
      };
      try { await client.send(new CreateScheduleCommand(first), options()); }
      catch (error) {
        if ((error as { name?: string }).name !== "ConflictException") throw error;
      }
    }
    return "enabled";
  } catch {
    return "failed";
  } finally {
    client?.destroy();
  }
}

/**
 * Keeps the daily sweep enabled once Neander has provisioned managed scheduling. Runs after
 * startup without delaying it; the schedule write is idempotent, so every instance may try.
 */
export async function keepDailySweepEnabled(attempts = 5, pause = (ms: number) => new Promise(done => setTimeout(done, ms))) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const status = await enableManagedSweep(false);
    if (status !== "failed") return status;
    if (attempt < attempts) await pause(Math.min(5_000 * 2 ** (attempt - 1), 60_000));
  }
  return "failed" as const;
}
