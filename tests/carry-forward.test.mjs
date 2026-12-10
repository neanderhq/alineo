import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { mock, test } from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';

const companyId = randomUUID();
const managerId = 'fixture-manager';
const insert = mock.fn(() => assert.fail('A rejected selection must not insert any rows'));
let transaction;

export function getDb() {
  return { transaction: (callback) => callback(transaction) };
}

export function getRequestContext() {
  return { companyId, role: 'manager', isActive: true, teamIds: [], session: { user: { id: managerId } } };
}

export function hasRole(role, allowed) {
  return allowed.includes(role);
}

export class IdentityError extends Error {}
export const isLoopbackFixture = () => false;

export function sendInvitationEmail() {
  assert.fail('Carry-forward must not send invitations');
}

test('carry-forward rejects a mixed-visibility selection without writing rows', async (t) => {
  const server = new URL('../server/', import.meta.url);
  const stubs = new Set(['db', 'request-context', 'identity-provider', 'mailer']);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return nextResolve('next/server.js', context);
      const path = specifier.startsWith('@/server/')
        ? specifier.slice('@/server/'.length)
        : context.parentURL?.startsWith(server.href) && specifier.startsWith('./')
          ? specifier.slice(2) : null;
      if (path && !path.endsWith('.ts')) {
        return nextResolve(stubs.has(path) ? import.meta.url : new URL(`${path}.ts`, server).href, context);
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());

  const { POST } = await import('../app/api/cycles/[id]/carry-forward/route.ts');
  const { keyResultEditors, objectives, okrCycles } = await import('../server/schema.ts');
  const sourceCycleId = randomUUID();
  const targetCycleId = randomUUID();
  const visible = { id: randomUUID(), visibility: 'company', status: 'active', createdBy: managerId, ownerId: managerId };
  const hidden = { id: randomUUID(), visibility: 'restricted', status: 'active', createdBy: 'fixture-owner', ownerId: 'fixture-owner' };
  const hiddenCompleted = { ...hidden, id: randomUUID(), title: 'Restricted completed goal', status: 'completed', progress: '100.00' };
  const dialect = new PgDialect();
  transaction = {
    select: () => ({
      from(table) {
        const where = (condition) => {
          if (table === okrCycles) {
            return { for: () => [{ id: sourceCycleId, status: 'closed' }, { id: targetCycleId, status: 'open' }] };
          }
          if (table === objectives) {
            const { params } = dialect.sqlToQuery(condition);
            return [visible, hidden, hiddenCompleted].filter((goal) => params.includes(goal.id));
          }
          if (table === keyResultEditors) {
            const { sql, params } = dialect.sqlToQuery(condition);
            const companyPredicate = /"key_result_editors"\."company_id" = \$(\d+)/.exec(sql);
            assert.ok(companyPredicate, 'Key result editor access must be scoped to the selected company');
            assert.equal(params[Number(companyPredicate[1]) - 1], companyId);
          }
          return [];
        };
        return { where, innerJoin: () => ({ where }) };
      },
    }),
    insert,
  };

  const origin = 'https://alineo.example.test';
  const previousOrigin = process.env.ALINEO_APP_URL;
  process.env.ALINEO_APP_URL = origin;
  t.after(() => {
    if (previousOrigin === undefined) delete process.env.ALINEO_APP_URL;
    else process.env.ALINEO_APP_URL = previousOrigin;
  });
  const carryForward = (otherId) => POST(new Request(`${origin}/api/cycles/${sourceCycleId}/carry-forward`, {
    method: 'POST', headers: { origin }, body: JSON.stringify({ targetCycleId, objectiveIds: [visible.id, otherId] }),
  }), { params: Promise.resolve({ id: sourceCycleId }) });

  const unavailable = await carryForward(randomUUID());
  const mixed = await carryForward(hidden.id);
  const mixedCompleted = await carryForward(hiddenCompleted.id);
  assert.equal(unavailable.status, 400);
  assert.equal(mixed.status, unavailable.status);
  assert.equal(mixedCompleted.status, unavailable.status);
  const unavailableBody = await unavailable.json();
  assert.deepEqual(unavailableBody, { error: 'Some selected goals are not in this cycle.' });
  assert.deepEqual(await mixed.json(), unavailableBody);
  assert.deepEqual(await mixedCompleted.json(), unavailableBody);
  assert.equal(insert.mock.callCount(), 0);
});
