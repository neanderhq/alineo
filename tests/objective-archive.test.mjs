import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import test from "node:test";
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
const postRoute = new URL("app/api/objectives/[id]/archive/route.ts", root).href;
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

test("goal archiving requires privacy permission and includes the goal's key results", async (t) => {
  recordAudit = t.mock.fn(async () => {});
  clearStaleRequests = t.mock.fn(async () => {});
  const previousOrigin = process.env.ALINEO_APP_URL;
  process.env.ALINEO_APP_URL = origin;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const dependency = context.parentURL === postRoute && postDependencies.get(specifier);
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
  const { PATCH } = await import("../app/api/objectives/[id]/route.ts");
  const { companyMemberships, keyResults, objectiveAccess, objectives } = await import("../server/schema.ts");
  const { canEditObjective, canManagePrivacy, loadObjectiveAccessFacts, viewerFromContext } = await import("../server/org-access.ts");
  const goal = {
    id: "11111111-1111-4111-8111-111111111111",
    ownerId: owner.userId, createdBy: owner.userId, visibility: "restricted", version: 1, archivedAt: null,
  };
  const results = ["first", "second"].map((id) => ({ id, objectiveId: goal.id, ownerId: goal.ownerId, archivedAt: null }));
  const rows = new Map([
    [objectives, [goal]],
    [keyResults, results],
    [companyMemberships, [editor, owner]],
    [objectiveAccess, [{ objectiveId: goal.id, userId: editor.userId, permission: "editor" }]],
  ]);
  database = {
    select(fields) {
      return {
        from(table) {
          const selected = fields?.objective ? [{ objective: goal, cycleStatus: "open" }] : rows.get(table) ?? [];
          const query = {
            innerJoin: () => query,
            where: () => query,
            for: () => query,
            limit: () => query,
            then: (resolve) => resolve(selected),
          };
          return query;
        },
      };
    },
    transaction: (run) => run(database),
    update: t.mock.fn((table) => ({
      set: (values) => ({ where: async () => rows.get(table).forEach((row) => Object.assign(row, values)) }),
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
  const request = new Request(origin, { method: "POST", headers: { origin } });
  const response = await POST(request, { params: Promise.resolve({ id: goal.id }) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { archived: true });
  assert.ok(goal.archivedAt instanceof Date);
  assert.deepEqual(results.map((result) => result.archivedAt), [goal.archivedAt, goal.archivedAt]);

  assert.equal(recordAudit.mock.callCount(), 1);
  const [auditTransaction, auditEntry] = recordAudit.mock.calls[0].arguments;
  assert.equal(auditTransaction, database);
  assert.equal(auditEntry.actorId, owner.userId);
  assert.equal(auditEntry.action, "objective_archived");
  assert.equal(auditEntry.entityId, goal.id);
  assert.equal(clearStaleRequests.mock.callCount(), 1);
  assert.deepEqual(clearStaleRequests.mock.calls[0].arguments, [database, context.companyId]);
});
