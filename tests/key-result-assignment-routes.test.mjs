import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import '../scripts/register-loader.mjs';

const moduleUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const doubles = moduleUrl(`
  let fixture;
  export function useFixture(value) { fixture = value; }
  export const contextOr401 = async () => fixture.context;
  export const errorResponse = (error, status) => Response.json({ error }, { status });
  export const isResponse = (value) => value instanceof Response;
  export const isUuid = (value) => /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  export const readJson = (request) => request.json();
  export const getDb = () => ({ transaction: (run) => run(fixture.transaction) });
  export const notifyNewOwners = () => fixture.unexpectedEffect('owner notification');
  export const deliverNotificationEmails = () => fixture.unexpectedEffect('email delivery');
  export const recordAudit = () => fixture.unexpectedEffect('audit');
  export const refreshObjectiveProgress = () => fixture.unexpectedEffect('goal progress');
  export const recomputeKeyResultFromCheckIns = () => fixture.unexpectedEffect('key result progress');
  export const todayWithinCycle = () => fixture.unexpectedEffect('check-in');
  export const assertCycleAllowsCheckIn = () => fixture.unexpectedEffect('check-in cycle check');
  export const assertCycleNotClosed = status => {
    if (status !== 'open') fixture.unexpectedEffect('editing outside the open fixture cycle');
  };
  export const lockCycleForMutation = () => fixture.unexpectedEffect('cycle mutation lock');
`);

// Keep the route handlers, input parsing and access checks on their real modules.
register(moduleUrl(`
  const boundaries = new Set(['api-utils', 'db', 'notifications', 'people', 'okr-mutations']);
  export function resolve(specifier, context, nextResolve) {
    const parent = decodeURIComponent(context.parentURL ?? '');
    if (parent.endsWith('/server/objectives.ts') && specifier === './api-utils') {
      return { url: ${JSON.stringify(doubles)}, shortCircuit: true };
    }
    if (parent.endsWith('/api/key-results/route.ts') || parent.endsWith('/api/key-results/[id]/route.ts')) {
      if (specifier === 'next/server') return nextResolve('next/server.js', context);
      if (specifier.startsWith('@/server/')) {
        const name = specifier.slice('@/server/'.length);
        if (boundaries.has(name)) return { url: ${JSON.stringify(doubles)}, shortCircuit: true };
        return nextResolve('../server/' + name, { ...context, parentURL: ${JSON.stringify(import.meta.url)} });
      }
    }
    return nextResolve(specifier, context);
  }
`), import.meta.url);

const { useFixture } = await import(doubles);
const { POST } = await import('../app/api/key-results/route.ts');
const { PATCH } = await import('../app/api/key-results/[id]/route.ts');
const { companyMemberships, keyResultEditors, keyResults, objectiveAccess, objectives, teamMemberships, teams } =
  await import('../server/schema');

const objective = {
  id: '00000000-0000-4000-8000-000000000001', cycleId: 'cycle', title: 'Private goal',
  visibility: 'restricted', teamId: null, ownerId: 'owner', createdBy: 'owner',
};
const keyResult = { id: '00000000-0000-4000-8000-000000000002', ownerId: 'owner', version: 1 };

function assignmentFixture(recipientId) {
  const effects = [];
  function unexpectedEffect(effect) {
    effects.push(effect);
    assert.fail(`Unexpected ${effect} for a denied assignment`);
  }
  const context = { companyId: 'workspace', session: { user: { id: 'editor' } }, role: 'member', teamIds: [] };
  const members = ['owner', 'editor', 'assignee', 'excluded'].map((userId) => ({
    userId, role: 'member', managerId: null, isActive: true,
  }));
  const row = { objective, keyResult, cycleStatus: 'open' };
  const transaction = {
    select(selection) {
      return {
        from(table) {
          let rows;
          if (table === objectives) rows = [selection ? row : objective];
          else if (table === keyResults && selection.keyResult) rows = [row];
          else if (table === companyMemberships && selection.active) rows = members.map(member=>({...member,active:member.isActive}));
          else if (table === companyMemberships) rows = selection.role ? members : [{ userId: recipientId }];
          else if (table === objectiveAccess) rows = [{ objectiveId: objective.id, userId: 'editor', permission: 'editor' }];
          else if (table === keyResults) rows = [{ objectiveId: objective.id, ownerId: 'assignee' }];
          else if (table === teamMemberships || table === keyResultEditors || table === teams) rows = [];
          else assert.fail('Unexpected table in assignment authorization');

          const query = Promise.resolve(rows);
          for (const method of ['innerJoin', 'where', 'orderBy', 'for', 'limit']) query[method] = () => query;
          return query;
        },
      };
    },
    insert: () => unexpectedEffect('insert'),
    update: () => unexpectedEffect('update'),
    delete: () => unexpectedEffect('delete'),
  };
  return { context, transaction, unexpectedEffect, effects };
}

for (const method of ['POST', 'PATCH']) {
  for (const recipientId of ['excluded', 'assignee']) {
    for (const role of ['owner', 'editor']) {
      test(`${method} denies a new ${role} assignment for ${recipientId} without writing or notifying`, async () => {
        const fixture = assignmentFixture(recipientId);
        useFixture(fixture);
        const assignment = role === 'owner' ? { ownerId: recipientId } : { editorIds: [recipientId] };
        const body = method === 'POST'
          ? { objectiveId: objective.id, title: 'New key result', metricType: 'numeric', direction: 'increasing', baseline: 0, target: 1, ownerId: null, ...assignment }
          : { version: keyResult.version, ...assignment };
        const request = new Request('http://localhost/api/key-results', { method, body: JSON.stringify(body) });
        const response = method === 'POST'
          ? await POST(request)
          : await PATCH(request, { params: Promise.resolve({ id: keyResult.id }) });

        assert.equal(response.status, 403);
        assert.deepEqual(await response.json(), { error: 'You do not have permission to grant access to this goal.' });
        assert.deepEqual(fixture.effects, []);
      });
    }
  }
}
