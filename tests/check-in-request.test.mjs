import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Exercise the handler with in-memory dependencies and no application server.
export const NextResponse = Response;
export const errorResponse = (error, status) => Response.json({ error }, { status });
export const contextOr401 = () => ({ companyId: 'workspace' });
export const isResponse = (value) => value instanceof Response;
export const isUuid = (value) => /^[0-9a-f-]{36}$/.test(value);
export const readJson = (request) => request.json();
export const viewerFromContext = () => ({ userId: 'viewer' });
export const loadOrgChart = () => new Map();
export const loadObjectiveAccessFacts = () => ({});
export const canViewObjective = (goal) => goal.visibility === 'company';
export const canRequestCheckIn = () => true;
export const viewerFromChart = () => ({ userId: 'owner' });
export const checkInRequestKey = () => 'request';
export const deliverNotificationEmails = () => {};

const notifications = [];
export function createNotifications(_database, entries) {
  notifications.push(...entries);
  return entries;
}

export const objectives = { id: 'objectives.id' };
export const keyResults = { id: 'keyResults.id' };
export const okrCycles = { id: 'okrCycles.id' };
export const user = { id: 'user.id' };
export const eq = (field, value) => ({ field, value });
export const and = (...conditions) => conditions.filter(Boolean);
export const isNull = () => {};
export const notInArray = () => {};
export const or = () => {};
export const sql = () => {};

const rows = new Map();
export const getDb = () => ({
  select: () => ({
    from: (table) => ({
      innerJoin() { return this; },
      where(conditions) {
        const idCondition = [conditions].flat().find(({ field }) => field === table.id);
        return { limit: () => rows.get(table)?.get(idCondition?.value) ?? [] };
      },
    }),
  }),
});

test('hidden check-in targets have the same response as missing targets', async () => {
  const route = new URL('../app/api/reminders/request/route.ts', import.meta.url);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === route.href) return { url: import.meta.url, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  let post;
  try {
    ({ POST: post } = await import(route.href));
  } finally {
    hooks.deregister();
  }

  const objective = { id: randomUUID(), cycleId: randomUUID(), ownerId: 'owner', visibility: 'restricted' };
  const keyResult = { id: randomUUID(), ownerId: 'owner' };
  rows.set(objectives, new Map([[objective.id, [objective]]]));
  rows.set(keyResults, new Map([[keyResult.id, [{ objective, keyResult }]]]));

  async function request(field, id) {
    const response = await post(new Request('https://alineo.example.test', {
      method: 'POST',
      body: JSON.stringify({ [field]: id, email: false }),
    }));
    return { status: response.status, body: await response.text() };
  }

  for (const [field, id] of [['objectiveId', objective.id], ['keyResultId', keyResult.id]]) {
    const missing = await request(field, randomUUID());
    assert.equal(missing.status, 404);
    for (const [status, cycleStatus, archivedAt, progress] of [
      ['draft', 'draft', null, '0'],
      ['active', 'open', null, '0'],
      ['completed', 'open', null, '0'],
      ['cancelled', 'open', null, '0'],
      ['active', 'closed', null, '0'],
      ['active', 'open', new Date(), '0'],
      ['active', 'open', null, '100'],
    ]) {
      objective.status = status;
      keyResult.progress = progress;
      rows.set(okrCycles, new Map([[objective.cycleId, [{ status: cycleStatus, archivedAt }]]]));
      assert.deepEqual(await request(field, id), missing, `${field}: ${status}/${cycleStatus}/${Boolean(archivedAt)}/${progress}`);
    }
  }
  assert.deepEqual(notifications, []);
});
