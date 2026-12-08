import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInThisContext } from "node:vm";
import ts from "typescript";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

function loadModule(path, modules) {
  const { outputText } = ts.transpileModule(source(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const load = runInThisContext(`(function (require, exports) {\n${outputText}\n})`, { filename: path });
  load((specifier) => {
    const name = specifier.replace(/^(?:@\/server\/|\.\/)/, "");
    assert.ok(Object.hasOwn(modules, name), `Unexpected import ${specifier}`);
    return modules[name];
  }, exports);
  return exports;
}

async function assertMutationResponse(
  entity, method, body, committedCycle, expectedError, action = method === "POST" ? "archive" : "",
) {
  const id = "00000000-0000-4000-8000-000000000001";
  const context = { companyId: "company", session: { user: { id: "owner" } } };
  const objective = { id, cycleId: "cycle", ownerId: "owner", version: 1, archivedAt: null };
  const keyResult = { id, objectiveId: id, ownerId: "owner", version: 1, archivedAt: null };
  const cycle = {
    id: "cycle", status: "open", archivedAt: null,
    startDate: "2026-01-01", endDate: "2026-12-31",
  };
  const schema = {
    objectives: {}, keyResults: {}, keyResultEditors: {}, okrCycles: {}, krCheckIns: {},
    confidenceLevel: { enumValues: ["on_track"] },
  };
  const cycleLocks = [];
  const ledgerInserts = [];
  let transactionCount = 0;
  const transaction = {
    select(selection) {
      return {
        from(table) {
          return {
            innerJoin() { return this; },
            where() {
              return table === schema.keyResultEditors ? Promise.resolve([]) : this;
            },
            for(mode) {
              if (table === schema.okrCycles) cycleLocks.push(mode);
              return this;
            },
            async limit() {
              if (table === schema.okrCycles) return [{ ...cycle }];
              if (selection) return [{ objective, keyResult, cycle: { ...cycle }, cycleStatus: cycle.status }];
              return [table === schema.objectives ? objective : keyResult];
            },
          };
        },
      };
    },
    update() { assert.fail("A rejected request must not update a goal or key result"); },
    insert(table) {
      assert.equal(expectedError, undefined, "A rejected request must not insert a ledger or audit entry");
      assert.equal(table, schema.krCheckIns);
      assert.deepEqual(cycleLocks, ["share"]);
      return {
        values(entry) {
          ledgerInserts.push(entry);
          return { returning: async () => [{ id, ...entry }] };
        },
      };
    },
  };

  // Commit the cycle change after the route reads the records, before it checks the cycle under lock.
  const loadAccessFacts = async () => {
    Object.assign(cycle, committedCycle);
    return {};
  };
  class InputError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  const access = {
    canEditKeyResult: () => true,
    canEditObjective: () => true,
    viewerFromContext: () => ({}),
    loadAccessIndex: async () => {
      const facts = await loadAccessFacts();
      return { factsFor: () => facts };
    },
  };
  const modules = {
    "drizzle-orm": { and() {}, eq() {}, isNull() {} },
    "next/server": { NextResponse: Response },
    "api-utils": {
      contextOr401: async () => context,
      errorResponse: (error, status) => Response.json({ error }, { status }),
      isResponse: (value) => value instanceof Response,
      isUuid: () => true,
      readJson: (request) => request.json(),
    },
    db: { getDb: () => ({
      async transaction(run) {
        assert.equal(++transactionCount, 1, "The route must use a single transaction");
        return run(transaction);
      },
    }) },
    notifications: {},
    "okr-math": { calculateProgress: () => 0 },
    "org-access": access,
    objectives: {
      ...access,
      canManagePrivacy: () => true,
      canViewObjective: () => true,
      InputError,
      loadObjectiveAccessFacts: loadAccessFacts,
      parseObjectiveInput: () => ({}),
      parseKeyResultInput: ({ current }) => current === undefined ? {} : { current },
    },
    people: {},
    reminders: {},
    "request-context": {},
    schema,
  };
  modules["okr-mutations"] = loadModule("server/okr-mutations.ts", modules);
  modules.archive = loadModule("server/archive.ts", modules);
  if (action === "check-ins") {
    modules["okr-mutations"] = {
      ...modules["okr-mutations"],
      recomputeKeyResultFromCheckIns: async () => ({ keyResult }),
      refreshObjectiveProgress: async () => {},
    };
    modules.notifications.resolveNotifications = async () => {};
    modules["check-ins"] = loadModule("server/check-ins.ts", modules);
  }

  const path = `app/api/${entity}/[id]${action ? `/${action}` : ""}/route.ts`;
  const route = loadModule(path, modules);
  const request = new Request("https://example.test", { method, body: JSON.stringify(body) });
  const response = await route[method](request, { params: Promise.resolve({ id }) });
  assert.equal(transactionCount, 1);
  assert.deepEqual(cycleLocks, ["share"]);
  if (expectedError === undefined) {
    assert.equal(response.status, 201);
    assert.equal(ledgerInserts.length, 1);
    assert.equal((await response.json()).checkIn.value, "1");
  } else {
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: expectedError });
    assert.deepEqual(ledgerInserts, []);
  }
}

for (const [entity, records] of [["objectives", "goals"], ["key-results", "key results"]]) {
  for (const method of ["POST", "PATCH"]) {
    test(`${method} ${entity} archive rejects a cycle closed before the guard acquires its lock`, async () => {
      await assertMutationResponse(entity, method, { archived: true, version: 1 },
        { status: "closed" }, `This cycle is closed; ${records} cannot be changed.`);
    });
  }
}

test("key result PATCH cannot append a check-in to an archived open cycle", async () => {
  await assertMutationResponse("key-results", "PATCH", { current: 1, version: 1 },
    { archivedAt: new Date() }, "This cycle is closed; check-ins are locked.");
});

for (const [transition, committedCycle] of [
  ["closes", { status: "closed" }],
  ["is archived", { archivedAt: new Date() }],
]) {
  test(`check-in POST rejects a cycle that ${transition} before the guard acquires its lock`, async () => {
    await assertMutationResponse("key-results", "POST", { value: 1, version: 1 },
      committedCycle, "This cycle is closed; check-ins are locked.", "check-ins");
  });
}

test("check-in POST locks the cycle in the transaction that inserts the ledger entry", async () => {
  await assertMutationResponse("key-results", "POST", { value: 1, version: 1 },
    {}, undefined, "check-ins");
});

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
  assert.match(mutations, /function lockCycleForMutation\([^\n]+\n\s*const \[cycle\] = await executor\.select\(\{ status: okrCycles\.status, archivedAt: okrCycles\.archivedAt \}\)[^;]*\.for\("share"\)\.limit\(1\)/);
  assert.match(patch, /const cycleState = archiving \|\| input\.current !== undefined\s*\? await lockCycleForMutation\(transaction, context\.companyId, objective\.cycleId\)/);
  assert.match(patch, /if \(input\.current !== undefined\) assertCycleAllowsCheckIn\(cycleState\);[\s\S]*?transaction\.insert\(krCheckIns\)/);
  assert.ok(patch.indexOf("assertCycleAllowsCheckIn(cycleState)") < patch.indexOf("transaction.update(keyResults)"));
  assert.match(source("server/check-ins.ts"), /function prepareCheckIn\([\s\S]*?assertCycleAllowsCheckIn\(cycleState\);/);
  assert.match(source("app/api/key-results/[id]/check-ins/route.ts"), /await prepareCheckIn\([\s\S]*?await writeCheckIn\(/);
});
