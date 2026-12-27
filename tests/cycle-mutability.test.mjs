import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

function source(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

const fixtures = new Map();
let fixtureId = 0;
export const fixtureDependency = (id, name) => fixtures.get(id)[name];

async function loadModule(path, modules) {
  const id = String(++fixtureId);
  fixtures.set(id, modules);
  const file = new URL(`../${path}`, import.meta.url);
  file.searchParams.set("cycleFixture", id);
  const localPath = fileURLToPath(file);
  const isFixture = (url) => url?.startsWith("file:") && fileURLToPath(url) === localPath
    && new URL(url).searchParams.get("cycleFixture") === id;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!isFixture(context.parentURL) || specifier === "node:timers/promises") return next(specifier, context);
      const name = specifier.replace(/^(?:@\/server\/|\.\/)/, "");
      assert.ok(Object.hasOwn(modules, name), `Unexpected import ${specifier}`);
      const bindings = Object.keys(modules[name]).map((key) => `export const ${key} = dependency.${key};`);
      const stub = `import { fixtureDependency } from ${JSON.stringify(import.meta.url)};
        const dependency = fixtureDependency(${JSON.stringify(id)}, ${JSON.stringify(name)});
        ${bindings.join("\n")}`;
      return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
    },
    load(url, context, next) {
      if (!isFixture(url)) return next(url, context);
      return { format: "module", source: stripTypeScriptTypes(source(path), { mode: "transform" }), shortCircuit: true };
    },
  });
  try {
    return await import(file.href);
  } finally {
    hooks.deregister();
    fixtures.delete(id);
  }
}

async function assertMutationResponse(
  entity, method, body, committedCycle, expectedError, action = method === "POST" ? "archive" : "",
) {
  const id = "00000000-0000-4000-8000-000000000001";
  const context = { companyId: "company", session: { user: { id: "owner" } } };
  const objective = { id, cycleId: "cycle", ownerId: "owner", version: 1, archivedAt: null };
  const keyResult = {
    id, objectiveId: id, ownerId: "owner", version: 1, archivedAt: null,
    baseline: "0", target: "2", current: "0", confidence: "on_track",
  };
  const cycle = {
    id: "cycle", status: "open", archivedAt: null,
    startDate: "2026-01-01", endDate: "2026-12-31",
  };
  const schema = {
    objectives: {}, keyResults: {}, keyResultEditors: {}, okrCycles: {}, krCheckIns: {},
    confidenceLevel: { enumValues: ["on_track"] }, user: {},
  };
  const cycleLocks = [];
  const ledgerInserts = [];
  const updates = [];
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
              if (selection) return [{
                objective, keyResult, cycle: { ...cycle }, cycleStatus: cycle.status,
                cycleStartDate: cycle.startDate, cycleEndDate: cycle.endDate,
              }];
              return [table === schema.objectives ? objective : keyResult];
            },
          };
        },
      };
    },
    update(table) {
      assert.equal(expectedError, undefined, "A rejected request must not update a goal or key result");
      assert.deepEqual(cycleLocks, ["share"]);
      assert.ok(table === schema.objectives || table === schema.keyResults);
      return {
        set(fields) {
          return {
            where() {
              updates.push({ table, fields });
              const row = table === schema.objectives ? objective : keyResult;
              Object.assign(row, fields);
              return { returning: async () => [{ ...row }] };
            },
          };
        },
      };
    },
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
    canManagePrivacy: () => true,
    canUpdateObjectivePrivacy: () => true,
    lockActiveGoalActor: async () => true,
    viewerFromContext: () => ({}),
    loadAccessIndex: async () => {
      const facts = await loadAccessFacts();
      return { factsFor: () => facts };
    },
  };
  const modules = {
    "drizzle-orm": { and() {}, eq() {}, isNull() {}, isNotNull() {}, sql() {} },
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
    notifications: { deliverNotificationEmails: async () => {}, resolveNotifications: async () => {}, notifyNewOwners: async () => [] },
    "okr-math": await loadModule("server/okr-math.ts", {}),
    "org-access": access,
    objectives: {
      ...access,
      canAssignKeyResultUsers: () => true,
      assertActiveMembers: async () => {},
      assertActiveTeam: async () => {},
      assertConsistentGoal: () => {},
      assertValidParent: async () => {},
      canManagePrivacy: () => true,
      canViewObjective: () => true,
      InputError,
      isIsoDate: (value) => /^\d{4}-\d{2}-\d{2}$/.test(value),
      loadObjectiveAccessFacts: loadAccessFacts,
      viewerFromChart: () => ({}),
      parseObjectiveInput: () => ({}),
      parseKeyResultInput: ({ current }) => current === undefined ? {} : { current },
      replaceKeyResultEditors: async () => {},
      replaceObjectiveAccess: async () => {},
      visibleParentLink: async () => ({}),
    },
    people: { recordAudit: async () => {
      assert.equal(expectedError, undefined, "A rejected request must not insert an audit entry");
    } },
    reminders: { clearStaleRequests: async () => {} },
    "request-context": { hasRole: () => true },
    schema,
  };
  modules["okr-mutations"] = {
    ...await loadModule("server/okr-mutations.ts", modules),
    recomputeKeyResultFromCheckIns: async () => ({ keyResult }),
    refreshObjectiveProgress: async () => {},
  };
  modules.archive = await loadModule("server/archive.ts", modules);
  if (action === "check-ins") {
    modules["../lib/dates"] = await loadModule("lib/dates.ts", {});
    modules["check-ins"] = await loadModule("server/check-ins.ts", modules);
  }

  const path = `app/api/${entity}/[id]${action ? `/${action}` : ""}/route.ts`;
  const route = await loadModule(path, modules);
  const request = new Request("https://example.test", { method, body: JSON.stringify(body) });
  const response = await route[method](request, { params: Promise.resolve({ id }) });
  assert.equal(transactionCount, 1);
  assert.deepEqual(cycleLocks, ["share"]);
  if (expectedError !== undefined) {
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: expectedError });
    assert.deepEqual(updates, []);
    assert.deepEqual(ledgerInserts, []);
  } else if (body.archived) {
    assert.equal(response.status, 200);
    const archived = updates.filter(({ fields }) => fields.archivedAt instanceof Date);
    const expectedTables = entity === "objectives" ? [schema.objectives, schema.keyResults] : [schema.keyResults];
    assert.equal(archived.length, expectedTables.length);
    expectedTables.forEach((table, index) => assert.equal(archived[index].table, table));
    assert.deepEqual(ledgerInserts, []);
    const payload = await response.json();
    if (method === "POST") {
      assert.deepEqual(payload, { archived: true });
    } else {
      const record = entity === "objectives" ? payload.objective : payload.keyResult;
      assert.equal(record.archivedAt, archived[0].fields.archivedAt.toISOString());
    }
  } else {
    assert.equal(response.status, method === "POST" ? 201 : 200);
    assert.equal(ledgerInserts.length, 1);
    assert.equal(ledgerInserts[0].keyResultId, id);
    assert.equal(ledgerInserts[0].cycleId, cycle.id);
    assert.equal(ledgerInserts[0].value, "1");
    if (method === "POST") assert.equal((await response.json()).checkIn.value, "1");
  }
}

for (const [entity, records] of [["objectives", "goals"], ["key-results", "key results"]]) {
  for (const method of ["POST", "PATCH"]) {
    test(`${method} ${entity} archive rejects a cycle closed before the guard acquires its lock`, async () => {
      await assertMutationResponse(entity, method, { archived: true, version: 1 },
        { status: "closed" }, `This cycle is closed; ${records} cannot be changed.`);
    });
    test(`${method} ${entity} archive writes the archive timestamp in an open cycle`, async () => {
      await assertMutationResponse(entity, method, { archived: true, version: 1 }, {});
    });
  }
}

test("key result PATCH cannot append a check-in to an archived open cycle", async () => {
  await assertMutationResponse("key-results", "PATCH", { current: 1, version: 1 },
    { archivedAt: new Date() }, "This cycle is closed; check-ins are locked.");
});

test("key result PATCH appends one check-in to an open cycle", async () => {
  await assertMutationResponse("key-results", "PATCH", { current: 1, version: 1 }, {});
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

for (const change of ["close", "archive"]) {
  test(`PostgreSQL makes a cycle ${change} wait for a guarded goal archive to commit`, {
    skip: !process.env.TEST_DATABASE_URL && "Set TEST_DATABASE_URL to a PostgreSQL test database",
  }, async () => {
    const [{ default: pg }, { drizzle }, orm, { boolean, pgSchema, text, timestamp }] = await Promise.all([
      import("pg"), import("drizzle-orm/node-postgres"), import("drizzle-orm"), import("drizzle-orm/pg-core"),
    ]);
    const { eq, sql } = orm;
    const fixture = pgSchema(`cycle_mutability_${randomUUID().replaceAll("-", "")}`);
    const okrCycles = fixture.table("cycles", {
      id: text("id").primaryKey(), companyId: text("company_id"), status: text("status"), archivedAt: timestamp("archived_at"),
    });
    const objectives = fixture.table("objectives", {
      id: text("id").primaryKey(), companyId: text("company_id"), cycleId: text("cycle_id"),
      archivedAt: timestamp("archived_at"), updatedAt: timestamp("updated_at"),
    });
    const keyResults = fixture.table("key_results", {
      id: text("id").primaryKey(), objectiveId: text("objective_id"),
      archivedAt: timestamp("archived_at"), archivedWithObjective: boolean("archived_with_objective"),
      updatedAt: timestamp("updated_at"),
    });
    const pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 2 });
    const db = drizzle(pool);
    const schemaName = sql.identifier(fixture.schemaName);
    const modules = {
      "drizzle-orm": orm,
      db: { getDb: () => db },
      "okr-math": await loadModule("server/okr-math.ts", {}),
      schema: { okrCycles, objectives, keyResults, krCheckIns: {} },
      objectives: { InputError: Error },
      "org-access": {
        canEditKeyResult: () => true,
        canEditObjective: () => true,
        canManagePrivacy: () => true,
        loadAccessIndex: async () => ({ factsFor: () => ({}) }),
        viewerFromContext: () => ({}),
      },
    };
    modules["okr-mutations"] = await loadModule("server/okr-mutations.ts", modules);
    const { loadArchivableObjective, archiveObjectiveAndKeyResults } = await loadModule("server/archive.ts", modules);

    try {
      await db.transaction(async (transaction) => {
        await transaction.execute(sql`CREATE SCHEMA ${schemaName}`);
        await transaction.execute(sql`CREATE TABLE ${okrCycles} (
          id text PRIMARY KEY, company_id text, status text, archived_at timestamp
        )`);
        await transaction.execute(sql`CREATE TABLE ${objectives} (
          id text PRIMARY KEY, company_id text, cycle_id text, archived_at timestamp, updated_at timestamp
        )`);
        await transaction.execute(sql`CREATE TABLE ${keyResults} (
          id text PRIMARY KEY, objective_id text, archived_at timestamp, archived_with_objective boolean, updated_at timestamp
        )`);
        await transaction.insert(okrCycles).values({ id: "cycle", companyId: "company", status: "open" });
        await transaction.insert(objectives).values({ id: "goal", companyId: "company", cycleId: "cycle" });
        await transaction.insert(keyResults).values({ id: "result", objectiveId: "goal" });
      });
      let client;
      let transition;
      try {
        client = await pool.connect();
        const { rows: [{ pid }] } = await client.query("SELECT pg_backend_pid() AS pid");
        const transitionDb = drizzle(client);
        await db.transaction(async (transaction) => {
          const objective = await loadArchivableObjective(transaction, { companyId: "company" }, "goal");
          assert.equal(objective.archivedAt, null);

          let transitionFinished = false;
          transition = transitionDb.transaction(async (other) => {
            await other.execute(sql`SET LOCAL statement_timeout = '10s'`);
            const [cycle] = await other.update(okrCycles)
              .set(change === "close" ? { status: "closed" } : { archivedAt: new Date() })
              .where(eq(okrCycles.id, "cycle")).returning();
            const [goal] = await other.select().from(objectives).where(eq(objectives.id, "goal"));
            const [result] = await other.select().from(keyResults).where(eq(keyResults.id, "result"));
            return { cycle, goal, result };
          }, { isolationLevel: "read committed" }).finally(() => { transitionFinished = true; });
          void transition.catch(() => {});

          const deadline = performance.now() + 5_000;
          for (;;) {
            const { rows: [{ blocked }] } = await transaction.execute(
              sql`SELECT pg_backend_pid() = ANY(pg_blocking_pids(${pid})) AS blocked`,
            );
            if (blocked) break;
            assert.ok(!transitionFinished, "The cycle update completed before the goal archive wrote");
            assert.ok(performance.now() < deadline, "PostgreSQL did not report the cycle update waiting on the archive");
            await delay(20);
          }

          await archiveObjectiveAndKeyResults(transaction, objective.id);
        });

        const { cycle, goal, result } = await transition;
        assert.equal(cycle.status, change === "close" ? "closed" : "open");
        if (change === "archive") assert.ok(cycle.archivedAt instanceof Date);
        assert.ok(goal.archivedAt instanceof Date, "The cycle transition must see the committed goal archive");
        assert.ok(result.archivedAt instanceof Date, "The cycle transition must see the committed key result archive");
      } finally {
        await transition?.catch(() => {});
        client?.release();
        await db.execute(sql`DROP SCHEMA ${schemaName} CASCADE`);
      }
    } finally {
      await pool.end();
    }
  });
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
  assert.match(mutations, /function lockCycleForMutation\([^\n]+\n\s*const \[cycle\] = await executor\.select\(\{ status: okrCycles\.status, archivedAt: okrCycles\.archivedAt \}\)[^;]*\.for\("share"\)\.limit\(1\)/);
  assert.match(patch, /const cycleState = archiving \|\| input\.current !== undefined\s*\? await lockCycleForMutation\(transaction, context\.companyId, objective\.cycleId\)/);
  assert.match(patch, /if \(input\.current !== undefined\) assertCycleAllowsCheckIn\(cycleState\);[\s\S]*?transaction\.insert\(krCheckIns\)/);
  assert.ok(patch.indexOf("assertCycleAllowsCheckIn(cycleState)") < patch.indexOf("transaction.update(keyResults)"));
  assert.match(source("server/check-ins.ts"), /function prepareCheckIn\([\s\S]*?assertCycleAllowsCheckIn\(cycleState\);/);
  assert.match(source("app/api/key-results/[id]/check-ins/route.ts"), /await prepareCheckIn\([\s\S]*?await writeCheckIn\(/);
});
