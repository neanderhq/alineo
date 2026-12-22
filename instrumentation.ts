export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { keepDailySweepEnabled } = await import("./server/reminder-scheduling");
  // Never delay or fail startup: managed scheduling may still be provisioning.
  void keepDailySweepEnabled().then(
    status => console.info(`Neander Goals & OKRs daily reminders: ${status}`),
    () => console.warn("Alineo daily reminders: failed"),
  );
}
