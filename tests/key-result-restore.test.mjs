import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Use the real handler and access rules with an in-memory persistence boundary.
const companyId = 'workspace';
const objective = { id: 'goal', companyId, cycleId: 'cycle', visibility: 'restricted', ownerId: 'owner', createdBy: 'owner', progress: 20, archivedAt: null };
const keyResult = { id: 'result', companyId, objectiveId: objective.id, title: 'Demo result', ownerId: 'owner', archivedAt: new Date(0) };
const audit = [];
const state = { objective, keyResult, audit, progressRefreshes: 0 };
const access = [
  { objectiveId: objective.id, userId: 'viewer', permission: 'viewer' },
  { objectiveId: objective.id, userId: 'editor', permission: 'editor' },
];
const members = ['owner', 'editor', 'viewer', 'member'].map((userId) => ({
  id: userId, companyId, userId, role: 'member', managerId: null, isActive: true,
}));
let retainedEditors = [];
let userId;
let cycleStatus = 'open';

export const NextResponse = Response;
export const contextOr401 = async () => ({ companyId, role: 'member', teamIds: [], session: { user: { id: userId } } });
export const isResponse = (value) => value instanceof Response;
export const errorResponse = (error, status) => Response.json({ error }, { status });
export const keyResults = {
  id: (row) => row.keyResult.id,
  companyId: (row) => row.keyResult.companyId,
  objectiveId: (row) => row.keyResult.objectiveId,
  archivedAt: (row) => row.keyResult.archivedAt,
};
export const objectives = {
  id: (row) => row.objective.id,
  companyId: (row) => row.objective.companyId,
  archivedAt: (row) => row.objective.archivedAt,
};
export const objectiveAccess = Symbol('objective_access');
export const companyMemberships = {
  id: (row) => row.id,
  companyId: (row) => row.companyId,
  userId: (row) => row.userId,
  isActive: (row) => row.isActive,
};
export const teamMemberships = Symbol('team_memberships');
export const teams = Symbol('teams');
export const keyResultEditors = { userId: Symbol('editor_id') };
export const and = (...predicates) => (row) => predicates.every((predicate) => predicate(row));
export const asc = (column) => column;
export const eq = (column, value) => (row) => column(row) === (typeof value === 'function' ? value(row) : value);
export const isNotNull = (column) => (row) => column(row) != null;
export const isNull = (column) => (row) => column(row) == null;
export function inArray() {}

const transaction = {
  select(fields) {
    return {
      from(table) {
        let join = () => true;
        return {
          innerJoin(joinedTable, predicate) {
            if (table === keyResultEditors) {
              assert.equal(joinedTable, keyResults);
              return this;
            }
            if (table === teamMemberships) {
              assert.equal(joinedTable, teams);
              return this;
            }
            assert.equal(joinedTable, objectives);
            join = predicate;
            return this;
          },
          where(predicate) {
            if (!fields.keyResult) {
              if (table === objectiveAccess) return access;
              if (table === companyMemberships && fields.active) return {
                orderBy() { return this; },
                for(lock) {
                  assert.equal(lock,'share');
                  return members.filter(predicate).map(member=>({userId:member.userId,active:member.isActive}));
                },
              };
              if (table === teams) return { orderBy() { return this; }, for() { return []; } };
              if (table === companyMemberships && fields.id) return {
                for(lock) {
                  assert.equal(lock, 'share');
                  return { limit: (count) => members.filter(predicate).slice(0, count) };
                },
              };
              if (table === companyMemberships) return members;
              if (table === keyResultEditors && !fields.objectiveId) return retainedEditors;
              return [];
            }
            return {
              for(lock, { of }) {
                assert.equal(lock, 'update');
                assert.deepEqual(of, [keyResults, objectives]);
                return {
                  limit(count) {
                    const row = { keyResult: { ...keyResult }, objective: { ...objective } };
                    return [row].filter((candidate) => join(candidate) && predicate(candidate)).slice(0, count);
                  },
                };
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
export class InputError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
export function lockCycleForMutation(executor, workspace, cycleId) {
  assert.equal(executor, transaction);
  assert.equal(workspace, companyId);
  assert.equal(cycleId, objective.cycleId);
  return { status: cycleStatus };
}
export function assertCycleNotClosed(status, records) {
  if (status === 'closed') throw new InputError(`This cycle is closed; ${records} cannot be changed.`, 403);
}
export function refreshObjectiveProgress(executor, id) {
  assert.equal(executor, transaction);
  assert.equal(id, objective.id);
  state.progressRefreshes += 1;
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
    '@/server/objectives', '@/server/okr-mutations', '@/server/people', '@/server/schema', './schema',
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

  for (const record of [keyResult, objective]) {
    record.companyId = 'other-workspace';
    const beforeRestore = structuredClone(state);
    const response = await restore('editor');
    assert.equal(response.status, 404, `${record.id} belongs to another workspace`);
    assert.deepEqual(state, beforeRestore);
    record.companyId = companyId;
  }

  objective.archivedAt = new Date(0);
  const archivedGoalState = structuredClone(state);
  assert.equal((await restore('editor')).status, 404);
  assert.deepEqual(state, archivedGoalState);
  objective.archivedAt = null;

  for (const assignment of [{ ownerId: 'member', editors: [] }, { ownerId: 'owner', editors: [{ userId: 'member' }] }]) {
    keyResult.ownerId = assignment.ownerId;
    retainedEditors = assignment.editors;
    const unchanged = structuredClone(state);
    const response = await restore('editor');
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /grant access/);
    assert.deepEqual(state, unchanged);
  }
  keyResult.ownerId = 'owner';
  retainedEditors = [{ userId: 'viewer' }];

  cycleStatus = 'closed';
  const closedState = structuredClone(state);
  const blocked = await restore('editor');
  assert.equal(blocked.status, 403);
  assert.match((await blocked.json()).error, /cycle is closed/);
  assert.deepEqual(state, closedState);

  cycleStatus = 'open';
  const restored = await restore('editor');
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), { restored: true });
  assert.equal(keyResult.archivedAt, null);
  assert.equal(objective.progress, 60);
  assert.equal(state.progressRefreshes, 1);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'key_result_restored');
  assert.equal(audit[0].actorId, 'editor');

  const afterRestore = structuredClone(state);
  assert.equal((await restore('editor')).status, 404);
  assert.deepEqual(state, afterRestore);
});
