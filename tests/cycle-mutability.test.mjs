import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("direct archive routes guard goals and key results against closed cycles before writing", () => {
  const archive = source("server/archive.ts");
  const mutations = source("server/okr-mutations.ts");
  assert.match(mutations, /function assertCycleNotClosed\([^\n]+\n\s*if \(status === "closed"\) throw new InputError\([^\n]+403\)/);
  assert.match(archive, /function loadArchivableObjective\([\s\S]*?assertCycleNotClosed\(cycle\.status, "goals"\);\s*return objective;/);
  assert.match(archive, /function loadArchivableKeyResult\([\s\S]*?assertCycleNotClosed\(cycle\.status, "key results"\);\s*return keyResult;/);
  assert.match(source("app/api/objectives/[id]/archive/route.ts"),
    /transaction\(async \(transaction\) => \{\s*const objective = await loadArchivableObjective\(transaction, context, id\);\s*await archiveObjectiveAndKeyResults\(/);
  assert.match(source("app/api/key-results/[id]/archive/route.ts"),
    /transaction\(async \(transaction\) => \{\s*const keyResult = await loadArchivableKeyResult\(transaction, context, id\);\s*await transaction\.update\(keyResults\)/);
});

test("check-in writes require an open, non-archived cycle", () => {
  const mutations = source("server/okr-mutations.ts");
  const patch = source("app/api/key-results/[id]/route.ts");
  assert.match(mutations, /function assertCycleAllowsCheckIn\([^\n]+\n\s*if \(cycle\.status === "closed" \|\| cycle\.archivedAt\) throw new InputError\([^\n]+403\)/);
  assert.match(mutations, /if \(cycle\.status !== "open"\) throw new InputError\([^\n]+403\)/);
  assert.match(mutations, /function lockCycleForMutation\([^\n]+\n\s*const \[cycle\] = await executor\.select\(\{ status: okrCycles\.status, archivedAt: okrCycles\.archivedAt \}\)/);
  assert.match(patch, /const cycleState = input\.current !== undefined && !archiving\s*\? await lockCycleForMutation\(transaction, context\.companyId, objective\.cycleId\)/);
  assert.match(patch, /if \(input\.current !== undefined\) assertCycleAllowsCheckIn\(cycleState\);[\s\S]*?transaction\.insert\(krCheckIns\)/);
  assert.ok(patch.indexOf("assertCycleAllowsCheckIn(cycleState)") < patch.indexOf("transaction.update(keyResults)"));
  assert.match(source("server/check-ins.ts"), /function prepareCheckIn\([\s\S]*?assertCycleAllowsCheckIn\(cycleState\);/);
  assert.match(source("app/api/key-results/[id]/check-ins/route.ts"), /await prepareCheckIn\([\s\S]*?await writeCheckIn\(/);
});
