import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { getTableColumns, getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { resolve as resolveTypeScript } from "../scripts/import-meta-url.js";

const origin = "https://alineo.example.test";
const editor = { userId: "editor", role: "member", managerId: null, isActive: true };
const owner = { ...editor, userId: "owner" };
const resultEditor = { ...editor, userId: "result-editor" };
let context = { ...editor, companyId: "company", teamIds: [], session: { user: { id: editor.userId } } };
let database;
export let recordAudit;
export let clearStaleRequests;
export const getDb = () => database;
export const getRequestContext = async () => context;
export const hasRole = (role, roles) => roles.includes(role);

const root = new URL("../", import.meta.url);
const postRoutes = new Set(["objectives/[id]/archive", "objectives/[id]/restore", "key-results/[id]/archive"]
  .map((path) => fileURLToPath(new URL(`app/api/${path}/route.ts`, root))));
const postDependencies = new Map([
  ["@/server/people", "recordAudit"],
  ["@/server/reminders", "clearStaleRequests"],
]);
const sourceDirectories = ["app/", "lib/", "server/"].map((path) => new URL(path, root).href);
const stubs = new Map([
  [new URL("server/db.ts", root).href, "getDb"],
  [new URL("server/request-context.ts", root).href, "getRequestContext, hasRole"],
]);
const transform = new Set(["objectives", "identity-provider"].map((name) => new URL(`server/${name}.ts`, root).href));
const dialect = new PgDialect();

function filterRows(rows, table, condition, joinedTable) {
  if (!rows.length) return rows;
  const { sql, params } = dialect.sqlToQuery(condition);
  const predicates = sql.replace(/^\((.*)\)$/, "$1").split(" and ").map((clause) => {
    const predicate = /^"([^"]+)"\."([^"]+)" (?:= \$(\d+)|(is (?:not )?null)|in \(((?:\$\d+(?:, )?)+)\))$/.exec(clause);
    assert.ok(predicate, `Unsupported WHERE clause: ${clause}`);
    const [, tableName, column, parameter, nullCheck, list] = predicate;
    const isJoined = tableName !== getTableName(table);
    const columns = Object.entries(getTableColumns(isJoined ? joinedTable : table));
    const property = columns.find(([, definition]) => definition.name === column)?.[0];
    assert.ok(property, `Unknown column: ${column}`);
    const value = (row) => (isJoined ? row.keyResult : row)[property];
    if (nullCheck) return (row) => (value(row) === null) === (nullCheck === "is null");
    if (parameter) return (row) => value(row) === params[Number(parameter) - 1];
    const values = list.split(", ").map((placeholder) => params[Number(placeholder.slice(1)) - 1]);
    return (row) => values.includes(value(row));
  });
  return rows.filter((row) => predicates.every((matches) => matches(row)));
}

test("goal archiving requires privacy permission and goal restore preserves independent result archives", async (t) => {
  recordAudit = t.mock.fn(async () => {});
  clearStaleRequests = t.mock.fn(async () => {});
  const previousOrigin = process.env.ALINEO_APP_URL;
  process.env.ALINEO_APP_URL = origin;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const fromPost = context.parentURL?.startsWith("file:") && postRoutes.has(fileURLToPath(context.parentURL));
      const dependency = fromPost && postDependencies.get(specifier);
      if (dependency) {
        const source = `export { ${dependency} } from ${JSON.stringify(import.meta.url)};`;
        return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
      }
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
  const { POST: restoreGoal } = await import("../app/api/objectives/[id]/restore/route.ts");
  const { POST: archiveResult } = await import("../app/api/key-results/[id]/archive/route.ts");
  const { PATCH } = await import("../app/api/objectives/[id]/route.ts");
  const { loadArchivableObjective, loadEditableObjective } = await import("../server/archive.ts");
  const { companyMemberships, keyResultEditors, keyResults, objectiveAccess, objectives, okrCycles } = await import("../server/schema.ts");
  const { canEditObjective, canManagePrivacy, loadObjectiveAccessFacts, loadVisibleObjective, viewerFromContext } = await import("../server/org-access.ts");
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
  const independent = { ...results[0], id: "independent", progress: "100.00" };
  const untouchedResults = [
    { ...results[0], id: "previously-archived", archivedAt: new Date("2025-01-01T00:00:00Z") },
    { ...results[0], id: "unrelated", objectiveId: unrelatedGoal.id },
  ];
  const initialUntouchedResults = untouchedResults.map((result) => ({ ...result }));
  const rows = new Map([
    [objectives, [goal, foreignGoal, unrelatedGoal]],
    [okrCycles, [{ id: goal.cycleId, companyId: goal.companyId, status: "open", archivedAt: null }]],
    [keyResults, [...results, independent, ...untouchedResults]],
    [keyResultEditors, [{ companyId: goal.companyId, keyResultId: independent.id, userId: resultEditor.userId }]],
    [companyMemberships, [editor, owner, resultEditor].map((member) => ({ ...member, companyId: goal.companyId }))],
    [objectiveAccess, [{ companyId: goal.companyId, objectiveId: goal.id, userId: editor.userId, permission: "editor" }]],
  ]);
  database = {
    select(fields) {
      return {
        from(table) {
          let selected = rows.get(table) ?? [];
          const query = {
            innerJoin(joinedTable) {
              if (table === keyResultEditors) {
                assert.equal(joinedTable, keyResults);
                selected = selected.map((assignment) => ({
                  ...assignment,
                  keyResult: rows.get(keyResults).find((result) => result.id === assignment.keyResultId),
                })).filter((assignment) => assignment.keyResult);
              }
              return query;
            },
            where(condition) {
              selected = filterRows(selected, table, condition, table === keyResultEditors ? keyResults : undefined);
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
              : table === keyResultEditors
                ? selected.map(({ keyResult, userId }) => ({ objectiveId: keyResult.objectiveId, userId }))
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
          const matched = filterRows(rows.get(table), table, condition);
          for (const row of matched) Object.assign(row, values);
          return { rowCount: matched.length };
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

  const post = (handler, id) => handler(
    new Request(origin, { method: "POST", headers: { origin } }),
    { params: Promise.resolve({ id }) },
  );
  const resultEditorContext = { ...context, ...resultEditor, session: { user: { id: resultEditor.userId } } };
  assert.ok(await loadVisibleObjective(database, resultEditorContext, goal.id));
  assert.equal((await post(archiveResult, independent.id)).status, 200);
  assert.ok(independent.archivedAt instanceof Date);
  const independentlyArchivedAt = independent.archivedAt;
  assert.equal(await loadVisibleObjective(database, resultEditorContext, goal.id), null);

  const response = await post(POST, goal.id);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { archived: true });
  assert.ok(goal.archivedAt instanceof Date);
  assert.deepEqual(results.map((result) => result.archivedAt), [goal.archivedAt, goal.archivedAt]);
  assert.deepEqual(untouchedResults, initialUntouchedResults);

  assert.equal(recordAudit.mock.callCount(), 2);
  const [auditTransaction, auditEntry] = recordAudit.mock.calls[1].arguments;
  assert.equal(auditTransaction, database);
  assert.equal(auditEntry.actorId, owner.userId);
  assert.equal(auditEntry.action, "objective_archived");
  assert.equal(auditEntry.entityId, goal.id);
  assert.equal(clearStaleRequests.mock.callCount(), 2);
  assert.deepEqual(clearStaleRequests.mock.calls[1].arguments, [database, context.companyId]);

  assert.equal((await post(restoreGoal, goal.id)).status, 200);
  assert.equal(goal.archivedAt, null);
  assert.ok(results.every((result) => result.archivedAt === null));
  assert.equal(independent.archivedAt, independentlyArchivedAt);
  assert.deepEqual(untouchedResults, initialUntouchedResults);
  assert.equal(goal.progress, "25.00");
  assert.equal(await loadVisibleObjective(database, resultEditorContext, goal.id), null);
});
