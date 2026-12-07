import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Use the real handler and access rules with an in-memory persistence boundary.
const objective = { id: 'goal', visibility: 'restricted', ownerId: 'owner', createdBy: 'owner', progress: 20 };
const keyResult = { id: 'result', objectiveId: objective.id, title: 'Demo result', ownerId: 'owner', archivedAt: new Date(0) };
const audit = [];
const state = { objective, keyResult, audit };
const access = [
  { objectiveId: objective.id, userId: 'viewer', permission: 'viewer' },
  { objectiveId: objective.id, userId: 'editor', permission: 'editor' },
];
let userId;

export const NextResponse = Response;
export const contextOr401 = async () => ({ companyId: 'workspace', role: 'member', teamIds: [], session: { user: { id: userId } } });
export const isResponse = (value) => value instanceof Response;
export const errorResponse = (error, status) => Response.json({ error }, { status });
export const keyResults = Symbol('key_results');
export const objectives = Symbol('objectives');
export const objectiveAccess = Symbol('objective_access');
export const companyMemberships = Symbol('company_memberships');
export const teamMemberships = Symbol('team_memberships');
export const keyResultEditors = Symbol('key_result_editors');
function predicate() {}
export { predicate as and, predicate as eq, predicate as inArray, predicate as isNotNull, predicate as isNull };

const transaction = {
  select(fields) {
    return {
      from(table) {
        return {
          innerJoin() { return this; },
          where() {
            if (!fields.keyResult) return table === objectiveAccess ? access : [];
            return {
              for(lock, { of }) {
                assert.equal(lock, 'update');
                assert.deepEqual(of, [keyResults, objectives]);
                return { limit: () => [{ keyResult: { ...keyResult }, objective: { ...objective } }] };
              },
            };
          },
        };
      },
    };
  },
  update(table) {
    assert.equal(table, keyResults);
    return { set: (changes) => ({ where: () => Object.assign(keyResult, changes) }) };
  },
};

export const getDb = () => ({ transaction: (callback) => callback(transaction) });
export function refreshObjectiveProgress(executor, id) {
  assert.equal(executor, transaction);
  assert.equal(id, objective.id);
  objective.progress = 60;
}
export function recordAudit(executor, event) {
  assert.equal(executor, transaction);
  audit.push(event);
}

test('restoring a key result requires permission to view the goal and edit result content', async () => {
  const orgAccess = new URL('../server/org-access.ts', import.meta.url).href;
  const mockedModules = new Set([
    'next/server', 'drizzle-orm', '@/server/api-utils', '@/server/db',
    '@/server/okr-mutations', '@/server/people', '@/server/schema', './schema',
  ]);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@/server/org-access') return nextResolve(orgAccess, context);
      if (mockedModules.has(specifier)) return nextResolve(import.meta.url, context);
      return nextResolve(specifier, context);
    },
  });
  const { POST } = await import('../app/api/key-results/[id]/restore/route.ts').finally(() => hooks.deregister());
  const restore = (actor) => {
    userId = actor;
    return POST(undefined, { params: Promise.resolve({ id: keyResult.id }) });
  };
  const before = structuredClone(state);
  assert.equal((await restore('viewer')).status, 403);
  assert.deepEqual(state, before);
  assert.equal((await restore('member')).status, 404);
  assert.deepEqual(state, before);

  const restored = await restore('editor');
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), { restored: true });
  assert.equal(keyResult.archivedAt, null);
  assert.equal(objective.progress, 60);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'key_result_restored');
  assert.equal(audit[0].actorId, 'editor');
});
