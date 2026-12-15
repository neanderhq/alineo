import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { getTableColumns, getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { resolve as resolveTypeScript } from "../scripts/import-meta-url.js";

const origin = "https://alineo.example.test";
const editor = { userId: "editor", role: "member", managerId: null, isActive: true };
const owner = { ...editor, userId: "owner" };
let context = { ...editor, companyId: "company", teamIds: [], session: { user: { id: editor.userId } } };
let database;
export let recordAudit;
export let clearStaleRequests;
export const getDb = () => database;
export const getRequestContext = async () => context;
export const hasRole = (role, roles) => roles.includes(role);

const root = new URL("../", import.meta.url);
const sourceDirectories = ["app/", "lib/", "server/"].map((path) => new URL(path, root).href);
const stubs = new Map([
  [new URL("server/db.ts", root).href, "getDb"],
  [new URL("server/request-context.ts", root).href, "getRequestContext, hasRole"],
  [new URL("server/people.ts", root).href, "recordAudit"],
  [new URL("server/reminders.ts", root).href, "clearStaleRequests"],
]);
const transform = new Set(["objectives", "identity-provider"].map((name) => new URL(`server/${name}.ts`, root).href));
const dialect = new PgDialect();

function filterRows(rows, tables, condition) {
  if (!rows.length) return rows;
  const { sql, params } = dialect.sqlToQuery(condition);
  const columns = new Map(tables.map((table) => [getTableName(table), Object.entries(getTableColumns(table))]));
  const predicates = sql.replace(/^\((.*)\)$/, "$1").split(" and ").map((clause) => {
    const predicate = /^"([^"]+)"\."([^"]+)" (?:= \$(\d+)|(is (?:not )?null)|in \(((?:\$\d+(?:, )?)+)\))$/.exec(clause);
    assert.ok(predicate, `Unsupported WHERE clause: ${clause}`);
    const [, table, column, parameter, nullTest, list] = predicate;
    const property = columns.get(table)?.find(([, definition]) => definition.name === column)?.[0];
    assert.ok(property, `Unknown column: ${column}`);
    if (nullTest) return (row) => (row[property] === null) === (nullTest === "is null");
    if (parameter) return (row) => row[property] === params[Number(parameter) - 1];
    const values = list.split(", ").map((placeholder) => params[Number(placeholder.slice(1)) - 1]);
    return (row) => values.includes(row[property]);
  });
  return rows.filter((row) => predicates.every((matches) => matches(row)));
}

test("goal archive and restore require privacy permission and preserve standalone result archives", async (t) => {
  recordAudit = t.mock.fn(async () => {});
  clearStaleRequests = t.mock.fn(async () => {});
  const previousOrigin = process.env.ALINEO_APP_URL;
  process.env.ALINEO_APP_URL = origin;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith("@/")) return next(new URL(`${specifier.slice(2)}.ts`, root).href, context);
      if (sourceDirectories.some((directory) => context.parentURL?.startsWith(directory))) {
        return resolveTypeScript(specifier, context, next);
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      const exports = stubs.get(url);
      if (exports) {
        return { format: "module", shortCircuit: true, source: `export { ${exports} } from ${JSON.stringify(import.meta.url)};` };
      }
      if (transform.has(url)) {
        const source = stripTypeScriptTypes(readFileSync(new URL(url), "utf8"), { mode: "transform" });
        return { format: "module", shortCircuit: true, source };
      }
      return next(url, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    if (previousOrigin === undefined) delete process.env.ALINEO_APP_URL;
    else process.env.ALINEO_APP_URL = previousOrigin;
  });

  const { POST } = await import("../app/api/objectives/[id]/archive/route.ts");
  const { PATCH } = await import("../app/api/objectives/[id]/route.ts");
  const { POST: restoreGoal } = await import("../app/api/objectives/[id]/restore/route.ts");
  const { POST: archiveResult } = await import("../app/api/key-results/[id]/archive/route.ts");
  const { loadArchivableObjective, loadEditableObjective } = await import("../server/archive.ts");
  const { companyMemberships, keyResultEditors, keyResults, objectiveAccess, objectives, okrCycles } = await import("../server/schema.ts");
  const { canEditObjective, canManagePrivacy, canViewObjective, loadObjectiveAccessFacts, viewerFromContext } = await import("../server/org-access.ts");
  assert.equal(loadEditableObjective, loadArchivableObjective);
  const goal = {
    id: "11111111-1111-4111-8111-111111111111",
    companyId: context.companyId, cycleId: "open-cycle",
    ownerId: owner.userId, createdBy: owner.userId, visibility: "restricted", version: 1, archivedAt: null,
  };
  const foreignGoal = { ...goal, id: "22222222-2222-4222-8222-222222222222", companyId: "other-company" };
  const unrelatedGoal = { ...goal, id: "33333333-3333-4333-8333-333333333333" };
  const results = ["first", "second"].map((id) => ({
    id, companyId: goal.companyId, objectiveId: goal.id, ownerId: goal.ownerId,
    progress: "25.00", archivedAt: null, archivedWithObjective: false,
  }));
  const standalone = { ...results[0], id: "standalone", progress: "100.00" };
  const untouchedResults = [
    { ...results[0], id: "previously-archived", archivedAt: new Date("2025-01-01T00:00:00Z") },
    { ...results[0], id: "unrelated", objectiveId: unrelatedGoal.id },
  ];
  const initialUntouchedResults = untouchedResults.map((result) => ({ ...result }));
  const rows = new Map([
    [objectives, [goal, foreignGoal, unrelatedGoal]],
    [okrCycles, [{ id: goal.cycleId, companyId: goal.companyId, status: "open", archivedAt: null }]],
    [keyResults, [...results, standalone, ...untouchedResults]],
    [companyMemberships, [editor, owner].map((member) => ({ ...member, companyId: goal.companyId }))],
    [objectiveAccess, [{ companyId: goal.companyId, objectiveId: goal.id, userId: editor.userId, permission: "editor" }]],
  ]);
  database = {
    select(fields) {
      return {
        from(table) {
          let selected = rows.get(table) ?? [];
          const tables = [table];
          const query = {
            innerJoin(joined) {
              tables.push(joined);
              if (table === keyResultEditors && joined === keyResults) {
                selected = selected.map((editor) => ({
                  ...rows.get(keyResults).find((result) => result.id === editor.keyResultId),
                  ...editor,
                }));
              }
              return query;
            },
            where(condition) {
              selected = filterRows(selected, tables, condition);
              return query;
            },
            for(mode, options) {
              if (table === objectives && fields?.objective) {
                assert.equal(mode, "no key update");
                assert.equal(options.of, objectives);
              }
              return query;
            },
            limit(count) {
              selected = selected.slice(0, count);
              return query;
            },
            then: (resolve) => resolve(fields?.objective
              ? selected.map((objective) => ({ objective, cycleStatus: "open" }))
              : selected),
          };
          return query;
        },
      };
    },
    transaction: (run) => run(database),
    update: t.mock.fn((table) => ({
      set: (values) => ({
        where: async (condition) => {
          const matching = filterRows(rows.get(table), [table], condition);
          matching.forEach((row) => Object.assign(row, values));
          return { rowCount: matching.length };
        },
      }),
    })),
  };

  const facts = await loadObjectiveAccessFacts(database, context.companyId, goal.id, goal.ownerId);
  const viewer = viewerFromContext(context);
  assert.equal(canEditObjective(goal, viewer, facts), true);
  assert.equal(canManagePrivacy(goal, viewer, facts), false);

  for (const [method, handler, body, error] of [
    ["PATCH", PATCH, JSON.stringify({ version: goal.version, archived: true }), "Only the goal owner, managers and admins can change ownership, privacy or archive a goal."],
    ["POST", POST, undefined, "You cannot archive or restore this goal."],
  ]) {
    const request = new Request(origin, { method, headers: { origin }, body });
    const response = await handler(request, { params: Promise.resolve({ id: goal.id }) });
    assert.equal(response.status, 403, method);
    assert.deepEqual(await response.json(), { error }, method);
    assert.equal(goal.archivedAt, null, method);
    assert.deepEqual(results.map((result) => result.archivedAt), [null, null], method);
    assert.equal(database.update.mock.callCount(), 0, method);
  }

  context = { ...context, ...owner, session: { user: { id: owner.userId } } };
  const foreignRequest = new Request(origin, { method: "POST", headers: { origin } });
  const foreignResponse = await POST(foreignRequest, { params: Promise.resolve({ id: foreignGoal.id }) });
  assert.equal(foreignResponse.status, 404);
  assert.deepEqual(await foreignResponse.json(), { error: "Goal not found." });
  assert.equal(foreignGoal.archivedAt, null);
  assert.equal(database.update.mock.callCount(), 0);
  assert.equal(recordAudit.mock.callCount(), 0);
  assert.equal(clearStaleRequests.mock.callCount(), 0);

  const request = new Request(origin, { method: "POST", headers: { origin } });
  rows.set(objectiveAccess, []);
  rows.set(keyResultEditors, [{ companyId: goal.companyId, keyResultId: standalone.id, userId: editor.userId }]);
  const editorCanView = async () => canViewObjective(
    goal, viewer, await loadObjectiveAccessFacts(database, goal.companyId, goal.id, goal.ownerId),
  );
  assert.equal(await editorCanView(), true);
  const standaloneResponse = await archiveResult(request, { params: Promise.resolve({ id: standalone.id }) });
  assert.equal(standaloneResponse.status, 200);
  const standaloneArchivedAt = standalone.archivedAt;
  assert.ok(standaloneArchivedAt instanceof Date);
  assert.equal(await editorCanView(), false);

  recordAudit.mock.resetCalls();
  clearStaleRequests.mock.resetCalls();
  const response = await POST(request, { params: Promise.resolve({ id: goal.id }) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { archived: true });
  assert.ok(goal.archivedAt instanceof Date);
  assert.deepEqual(results.map((result) => result.archivedAt), [goal.archivedAt, goal.archivedAt]);
  assert.deepEqual(untouchedResults, initialUntouchedResults);

  assert.equal(recordAudit.mock.callCount(), 1);
  const [auditTransaction, auditEntry] = recordAudit.mock.calls[0].arguments;
  assert.equal(auditTransaction, database);
  assert.equal(auditEntry.actorId, owner.userId);
  assert.equal(auditEntry.action, "objective_archived");
  assert.equal(auditEntry.entityId, goal.id);
  assert.equal(clearStaleRequests.mock.callCount(), 1);
  assert.deepEqual(clearStaleRequests.mock.calls[0].arguments, [database, context.companyId]);

  const restoreParams = { params: Promise.resolve({ id: goal.id }) };
  const ownerContext = context;
  context = { ...context, ...editor, session: { user: { id: editor.userId } } };
  assert.equal((await restoreGoal(request, restoreParams)).status, 403);
  context = ownerContext;

  async function assertSelectiveRestore(independentArchiveDate) {
    goal.progress = "99.00";
    const restored = await restoreGoal(request, restoreParams);
    assert.equal(restored.status, 200);
    assert.equal(goal.archivedAt, null);
    assert.deepEqual(results.map((result) => result.archivedAt), [null, null]);
    assert.ok(results.every((result) => result.archivedWithObjective === false));
    assert.equal(standalone.archivedAt, independentArchiveDate);
    assert.equal(goal.progress, "25.00");
    assert.equal(await editorCanView(), false);
    assert.deepEqual(untouchedResults, initialUntouchedResults);
  }

  await assertSelectiveRestore(standaloneArchivedAt);

  // Feed the migrated legacy rows through the same restore handler. The
  // independent archive has an identical millisecond and its own audit event.
  const legacy = new DatabaseSync(":memory:");
  t.after(() => legacy.close());
  legacy.exec(`
    CREATE TABLE objectives (id TEXT, company_id TEXT, archived_at TEXT);
    CREATE TABLE key_results (id TEXT, objective_id TEXT, company_id TEXT, archived_at TEXT);
    CREATE TABLE audit_logs (company_id TEXT, entity_type TEXT, entity_id TEXT, action TEXT);
  `);
  const legacyArchiveDate = new Date("2025-02-01T00:00:00Z");
  legacy.prepare("INSERT INTO objectives VALUES (?, ?, ?)").run(goal.id, goal.companyId, legacyArchiveDate.toISOString());
  legacy.prepare("INSERT INTO audit_logs VALUES (?, ?, ?, ?)").run(goal.companyId, "objective", goal.id, "objective_archived");
  legacy.prepare("INSERT INTO audit_logs VALUES (?, ?, ?, ?)").run(goal.companyId, "key_result", standalone.id, "key_result_archived");
  for (const result of [...results, standalone]) {
    legacy.prepare("INSERT INTO key_results VALUES (?, ?, ?, ?)").run(result.id, goal.id, goal.companyId, legacyArchiveDate.toISOString());
    result.archivedAt = legacyArchiveDate;
  }
  legacy.exec(readFileSync(new URL("../drizzle/0008_key_result_archive_provenance.sql", import.meta.url), "utf8"));
  const provenance = legacy.prepare("SELECT archived_with_objective FROM key_results WHERE id = ?");
  for (const result of [...results, standalone]) {
    result.archivedWithObjective = Boolean(provenance.get(result.id).archived_with_objective);
  }
  goal.archivedAt = legacyArchiveDate;
  await assertSelectiveRestore(legacyArchiveDate);
});
