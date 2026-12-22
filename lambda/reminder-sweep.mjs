// Managed Scheduler passes a project callback capability scoped to this function.
export async function handler(event) {
  if (!process.env.ALINEO_SWEEP_URL || typeof event?.token !== "string" || !/^[a-f0-9]{64}$/.test(event.token)) {
    throw new Error("Invalid Alineo reminder invocation");
  }
  const url = new URL(process.env.ALINEO_SWEEP_URL);
  if (event.company !== undefined) {
    // A workspace admin scheduled this run; the token is scoped to that one workspace.
    if (typeof event.company !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(event.company)) {
      throw new Error("Invalid Alineo reminder invocation");
    }
    url.searchParams.set("company", event.company);
  }
  const response = await fetch(url, {
    method: "POST", headers: { Authorization: `Bearer ${event.token}` },
    signal: AbortSignal.timeout(15_000), redirect: "error",
  });
  if (!response.ok) throw new Error(`Neander Goals & OKRs reminder sweep failed (${response.status})`);
  return { status: "completed" };
}
