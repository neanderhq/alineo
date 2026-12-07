import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

const origin = 'https://workspace.example.test';
let database;

export const getDb = () => database;
export const getRequestContext = async () => ({
  companyId: 'company', role: 'admin', isActive: true, session: { user: { id: 'first' } },
});
export const hasRole = (role, allowed) => allowed.includes(role);
export class IdentityError extends Error {}
export const sendInvitationEmail = () => assert.fail('This test does not send invitations');

test('concurrent employee imports preserve an active admin', { timeout: 5000 }, async () => {
  const members = ['first', 'second'].map((id) => ({ id, email: `${id}@example.test`, role: 'admin', active: true }));
  const bothPlansRead = Promise.withResolvers();
  let reads = 0;
  let lock = Promise.resolve();

  // Model the row lock and fresh read at the SQL boundary, without a running database.
  class MembershipPool extends pg.Pool {
    async query({ text }) {
      if (!text.includes('from "company_memberships"')) return { rows: [] };
      const rows = members.map(({ id, email, role, active }) => [id, id, email, role, null, '', active]);
      if (++reads === 2) bothPlansRead.resolve();
      await bothPlansRead.promise;
      return { rows };
    }

    async connect() {
      let unlock = () => {};
      return {
        async query({ text }, params) {
          if (text.startsWith('select')) {
            assert.match(text, /from "company_memberships".*for update/);
            const previous = lock;
            const next = Promise.withResolvers();
            lock = next.promise;
            unlock = next.resolve;
            await previous;
            return { rows: members.map(({ id, role, active }) => [id, role, active]) };
          }
          if (text.startsWith('update "company_memberships"')) {
            const member = members.find(({ id }) => id === params.at(-2));
            assert.ok(member);
            member.role = params[0];
          }
          return { rows: [] };
        },
        release: () => unlock(),
      };
    }
  }

  database = drizzle(new MembershipPool());
  const mocks = new Set(['db', 'identity-provider', 'mailer', 'request-context']);
  const serverRoot = new URL('../server/', import.meta.url);
  const csvModule = new URL('csv.ts', serverRoot).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return nextResolve('next/server.js', context);
      if (specifier.startsWith('@/server/') || (context.parentURL?.startsWith(serverRoot.href) && specifier.startsWith('./'))) {
        const name = specifier.split('/').at(-1);
        if (mocks.has(name)) return { url: import.meta.url, shortCircuit: true };
        return nextResolve(new URL(`${name}.ts`, serverRoot).href, context);
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url !== csvModule) return nextLoad(url, context);
      const { source } = nextLoad(url, { ...context, format: 'module' });
      return { format: 'module', source: stripTypeScriptTypes(String(source), { mode: 'transform' }) };
    },
  });
  const priorOrigin = process.env.ALINEO_APP_URL;
  process.env.ALINEO_APP_URL = origin;
  try {
    const { POST } = await import('../app/api/imports/employees/route.ts');
    const { EMPLOYEE_CSV_HEADERS } = await import('../server/csv.ts');
    const responses = await Promise.all(members.map(({ email }) => POST(new Request(`${origin}/api/imports/employees`, {
      method: 'POST',
      headers: { origin, 'content-type': 'text/csv' },
      body: `${EMPLOYEE_CSV_HEADERS.join(',')}\n${email},,member,,,,active`,
    }))));

    const succeeded = responses.find(({ status }) => status === 200);
    const rejected = responses.find(({ status }) => status === 409);
    assert.ok(succeeded);
    assert.ok(rejected);
    assert.equal((await succeeded.json()).updated, 1);
    assert.deepEqual(await rejected.json(), { error: 'Keep at least one active admin in the workspace.' });
    assert.deepEqual(members.map(({ active, role }) => active && role === 'admin'), responses.map((response) => response === rejected));
  } finally {
    hooks.deregister();
    if (priorOrigin === undefined) delete process.env.ALINEO_APP_URL;
    else process.env.ALINEO_APP_URL = priorOrigin;
  }
});
