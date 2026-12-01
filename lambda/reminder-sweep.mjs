// Managed Scheduler passes a project callback capability scoped to this function.
export async function handler(event) {
  if (!process.env.ALINEO_SWEEP_URL || typeof event?.token !== "string" || !/^[a-f0-9]{64}$/.test(event.token)) {
    throw new Error("Invalid Alineo reminder invocation");
  }
  const response = await fetch(process.env.ALINEO_SWEEP_URL, {
    method: "POST", headers: { Authorization: `Bearer ${event.token}` },
    signal: AbortSignal.timeout(15_000), redirect: "error",
  });
  if (!response.ok) throw new Error(`Alineo reminder sweep failed (${response.status})`);
  return { status: "completed" };
}
