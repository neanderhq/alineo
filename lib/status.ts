import type { CycleStatus, GoalStatus } from "@/app/types";

type Tone = "success" | "warning" | "destructive" | "info" | "outline";

/** Soft badge colour for a cycle: open is live, draft is pending, closed is done. */
export function cycleTone(status: CycleStatus | string): Tone {
  return status === "open" ? "success" : status === "draft" ? "warning" : "outline";
}

export function goalTone(status: GoalStatus): Tone {
  return status === "active" ? "success" : status === "completed" ? "info" : status === "cancelled" ? "destructive" : "outline";
}

/** "objective_created" → "Objective created". */
export function humanize(value: string) {
  const text = value.replaceAll("_", " ").replaceAll(".", " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
