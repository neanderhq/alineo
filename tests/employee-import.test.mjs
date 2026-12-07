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

async function withConcurrentImports(run) {
  const members = ['first', 'second'].map((id) => ({
    id, email: `${id}@example.test`, role: 'admin', active: true, jobTitle: '',
  }));
  const bothPlansRead = Promise.withResolvers();
  let reads = 0;
  let lock = Promise.resolve();

  // Model the row lock and fresh read at the SQL boundary, without a running database.
  class MembershipPool extends pg.Pool {
    async query({ text }) {
      if (!text.includes('from "company_memberships"')) return { rows: [] };
      const rows = members.map(({ id, email, role, active, jobTitle }) => [id, id, email, role, null, jobTitle, active]);
      if (++reads === 2) bothPlansRead.resolve();
      await bothPlansRead.promise;
      return { rows };
    }

    async connect() {
      let unlock = () => {};
      let locked = false;
      return {
        async query({ text }, params) {
          if (text.startsWith('begin')) {
            assert.equal(text, 'begin isolation level read committed');
          }
          if (text.startsWith('select')) {
            assert.match(text, /from "company_memberships".* order by ("company_memberships"\.)?"id" asc for update$/);
            const previous = lock;
            const next = Promise.withResolvers();
            lock = next.promise;
            unlock = next.resolve;
            await previous;
            locked = true;
            return { rows: members.map(({ id, role, active }) => [id, role, active]) };
          }
          if (text.startsWith('update "company_memberships"')) {
            assert.ok(locked, 'Membership updates must follow the ordered lock query');
            const member = members.find(({ id }) => id === params.at(-2));
            assert.ok(member);
            if (text.includes('"role" =')) member.role = params[0];
            else {
              assert.match(text, /"job_title" =/);
              member.jobTitle = params[0];
            }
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
    const importEmployees = (rows) => POST(new Request(`${origin}/api/imports/employees`, {
      method: 'POST',
      headers: { origin, 'content-type': 'text/csv' },
      body: [EMPLOYEE_CSV_HEADERS.join(','), ...rows].join('\n'),
    }));
    await run(members, importEmployees);
  } finally {
    hooks.deregister();
    if (priorOrigin === undefined) delete process.env.ALINEO_APP_URL;
    else process.env.ALINEO_APP_URL = priorOrigin;
  }
}

test('concurrent employee imports preserve an active admin', { timeout: 5000 }, () =>
  withConcurrentImports(async (members, importEmployees) => {
    const responses = await Promise.all(members.map(({ email }) => importEmployees([
      `${email},,member,,,,active`,
    ])));

    const succeeded = responses.find(({ status }) => status === 200);
    const rejected = responses.find(({ status }) => status === 409);
    assert.ok(succeeded);
    assert.ok(rejected);
    assert.equal((await succeeded.json()).updated, 1);
    assert.deepEqual(await rejected.json(), { error: 'Keep at least one active admin in the workspace.' });
    assert.deepEqual(members.map(({ active, role }) => active && role === 'admin'), responses.map((response) => response === rejected));
  }));

test('profile and role imports lock memberships in the same order', { timeout: 5000 }, () =>
  withConcurrentImports(async ([first, second], importEmployees) => {
    const [profile, role] = await Promise.all([
      importEmployees([
        `${second.email},,,,,Second title,active`,
        `${first.email},,,,,First title,active`,
      ]),
      importEmployees([`${first.email},,member,,,,active`]),
    ]);

    assert.equal(profile.status, 200);
    assert.equal(role.status, 200);
    assert.equal((await profile.json()).updated, 2);
    assert.equal((await role.json()).updated, 1);
    assert.deepEqual([first.jobTitle, second.jobTitle], ['First title', 'Second title']);
    assert.deepEqual([first.role, second.role], ['member', 'admin']);
  }));
