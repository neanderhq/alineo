import { createHash, createHmac } from "node:crypto";
import { CreateScheduleCommand, SchedulerClient, UpdateScheduleCommand } from "@aws-sdk/client-scheduler";
import { fixtureAwsEndpoint } from "./provider-fixture";

function deploymentToken(scope: "reminders" | "reminder-schedule") {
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
      const start = new Date(Math.ceil((Date.now() + 90_000) / 60_000) * 60_000).toISOString();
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
