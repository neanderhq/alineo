import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

const origin = 'https://workspace.example.test';
const companyId = 'company';
const importActor = new AsyncLocalStorage();
let database;

export const getDb = () => database;
export const getRequestContext = async () => ({
  companyId, role: 'admin', isActive: true, session: { user: { id: importActor.getStore() } },
});
export const hasRole = (role, allowed) => allowed.includes(role);
export class IdentityError extends Error {}
export const isLoopbackFixture = () => false;
export const sendInvitationEmail = () => assert.fail('This test does not send invitations');

async function withEmployeeImports(run, { expectedPlanReads = 2, firstPlanLocksFirst = false } = {}) {
  const members = ['first', 'second'].map((id) => ({
    id, membershipId: `membership-${id}`, companyId, email: `${id}@example.test`, role: 'admin', active: true, jobTitle: '',
  }));
  const allMembers = [
    ...members,
    { id: 'outside', membershipId: 'membership-outside', companyId: 'other-company', email: 'outside@example.test', role: 'admin', active: true, jobTitle: '' },
  ];
  const firstPlanRead = Promise.withResolvers();
  const plansRead = Promise.withResolvers();
  const firstLockRequested = Promise.withResolvers();
  const bothLocksRequested = Promise.withResolvers();
  const writesByLockOrder = [];
  let reads = 0;
  let lockRequests = 0;
  let lock = Promise.resolve();
  let companyMemberships;

  const workspaceMembers = (text, params) => {
    const column = companyMemberships.companyId.name;
    assert.match(text, new RegExp(` where ("company_memberships"\\.)?"${column}" = \\$1(?: order by |$)`));
    assert.deepEqual(params, [companyId]);
    return allMembers.filter((member) => member.companyId === params[0]);
  };

  // Model the row lock and fresh read at the SQL boundary, without a running database.
  class MembershipPool extends pg.Pool {
    async query({ text }, params) {
      if (!text.includes('from "company_memberships"')) return { rows: [] };
      const rows = workspaceMembers(text, params).map(({ membershipId, id, email, role, active, jobTitle }) =>
        [membershipId, id, email, role, null, jobTitle, active]);
      const read = ++reads;
      if (read === 1) firstPlanRead.resolve();
      if (read === expectedPlanReads) plansRead.resolve();
      await plansRead.promise;
      if (firstPlanLocksFirst && read === 2) await firstLockRequested.promise;
      return { rows };
    }

    async connect() {
      let unlock = () => {};
      let locked = false;
      const writes = [];
      return {
        async query({ text }, params) {
          const write = text.match(/^(?:insert into|update|delete from) "([^"]+)"/);
          if (write) {
            assert.ok(locked, 'Import writes must follow the ordered membership lock query');
            writes.push(write[1]);
          }
          if (text.startsWith('begin')) {
            assert.equal(text, 'begin isolation level read committed');
          }
          if (text.startsWith('select') && text.includes('from "teams"')) return { rows: [] };
          if (text.startsWith('select')) {
            assert.match(text, /from "company_memberships".* order by ("company_memberships"\.)?"id" asc for update$/);
            const previous = lock;
            const next = Promise.withResolvers();
            lock = next.promise;
            unlock = next.resolve;
            firstLockRequested.resolve();
            if (++lockRequests === 2) bothLocksRequested.resolve();
            if (firstPlanLocksFirst) await bothLocksRequested.promise;
            await previous;
            locked = true;
            writesByLockOrder.push(writes);
            return { rows: workspaceMembers(text, params).map(({ membershipId, id, role, active }) => [membershipId, id, role, active]) };
          }
          if (text.startsWith('update "company_memberships"')) {
            const member = members.find(({ membershipId }) => membershipId === params.at(-2));
            assert.ok(member);
            const set = text.split(' where ', 1)[0];
            const changes = new Map([...set.matchAll(/"([^"]+)" = \$(\d+)/g)]
              .map(([, column, parameter]) => [column, params[Number(parameter) - 1]]));
            const activeColumn = companyMemberships.isActive.name;
            assert.ok(changes.has('role') || changes.has(activeColumn) || changes.has('job_title'));
            if (changes.has('role')) member.role = changes.get('role');
            if (changes.has(activeColumn)) member.active = changes.get(activeColumn);
            if (changes.has('job_title')) member.jobTitle = changes.get('job_title');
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
    ({ companyMemberships } = await import('../server/schema.ts'));
    const { POST } = await import('../app/api/imports/employees/route.ts');
    const { EMPLOYEE_CSV_HEADERS } = await import('../server/csv.ts');
    const importEmployees = (rows, actorId = 'first') => {
      const request = new Request(`${origin}/api/imports/employees`, {
        method: 'POST',
        headers: { origin, 'content-type': 'text/csv' },
        body: [EMPLOYEE_CSV_HEADERS.join(','), ...rows].join('\n'),
      });
      return importActor.run(actorId, () => POST(request));
    };
    await run(members, importEmployees, firstPlanRead.promise, writesByLockOrder);
  } finally {
    hooks.deregister();
    if (priorOrigin === undefined) delete process.env.ALINEO_APP_URL;
    else process.env.ALINEO_APP_URL = priorOrigin;
  }
}

test('concurrent employee imports preserve an active admin', { timeout: 5000 }, () =>
  withEmployeeImports(async (members, importEmployees) => {
    const responses = await Promise.all(members.map(({ id, email }) => importEmployees([
      `${email},,member,,,,active`,
    ], id)));

    const succeeded = responses.find(({ status }) => status === 200);
    const rejected = responses.find(({ status }) => status === 409);
    assert.ok(succeeded);
    assert.ok(rejected);
    assert.equal((await succeeded.json()).updated, 1);
    assert.deepEqual(await rejected.json(), { error: 'Keep at least one active admin in the workspace.' });
    assert.deepEqual(members.map(({ active, role }) => active && role === 'admin'), responses.map((response) => response === rejected));
  }));

test('employee import hands off admin access to an inactive member', { timeout: 5000 }, () =>
  withEmployeeImports(async ([first, second], importEmployees) => {
    second.role = 'member';
    second.active = false;

    const response = await importEmployees([
      `${second.email},,admin,,,,active`,
      `${first.email},,member,,,,active`,
    ]);

    assert.equal(response.status, 200);
    const { updated, errors } = await response.json();
    assert.equal(updated, 2);
    assert.deepEqual(errors, []);
    assert.deepEqual(
      [first.role, first.active, second.role, second.active],
      ['member', true, 'admin', true],
    );
  }, { expectedPlanReads: 1 }));

test('conflicting employee import writes neither teams nor audit entries', { timeout: 5000 }, () =>
  withEmployeeImports(async ([first, second], importEmployees, firstPlanRead, writesByLockOrder) => {
    const initialImport = importEmployees([`${first.email},,member,,,,active`]);
    await firstPlanRead;
    const [succeeded, rejected] = await Promise.all([
      initialImport,
      importEmployees([
        `${first.email},,,,Operations,,active`,
        `${second.email},,member,,,,active`,
      ], second.id),
    ]);

    assert.equal(succeeded.status, 200);
    assert.equal(rejected.status, 409);
    assert.deepEqual(await rejected.json(), { error: 'Keep at least one active admin in the workspace.' });
    assert.deepEqual(writesByLockOrder[1], [], 'The rejected transaction must issue no writes');
    assert.equal(second.role, 'admin');
  }, { firstPlanLocksFirst: true }));

test('profile and role imports lock memberships in the same order', { timeout: 5000 }, () =>
  withEmployeeImports(async ([first, second], importEmployees) => {
    const [profile, role] = await Promise.all([
      importEmployees([
        `${second.email},,,,,Second title,active`,
        `${first.email},,,,,First title,active`,
      ], second.id),
      importEmployees([`${first.email},,member,,,,active`]),
    ]);

    assert.equal(profile.status, 200);
    assert.equal(role.status, 200);
    assert.equal((await profile.json()).updated, 2);
    assert.equal((await role.json()).updated, 1);
    assert.deepEqual([first.jobTitle, second.jobTitle], ['First title', 'Second title']);
    assert.deepEqual([first.role, second.role], ['member', 'admin']);
  }));

for (const deactivateFirst of [false, true]) {
  const firstAction = deactivateFirst ? 'deactivation' : 'demotion';
  test(`concurrent deactivation and demotion preserve an active admin when ${firstAction} locks first`, { timeout: 5000 }, () =>
    withEmployeeImports(async ([first, second], importEmployees, firstPlanRead, writesByLockOrder) => {
      const demote = [`${first.email},,member,,,,active`];
      const deactivate = [`${second.email},,,,,,inactive`];
      const [firstRows, secondRows] = deactivateFirst ? [deactivate, demote] : [demote, deactivate];
      const initialImport = importEmployees(firstRows, deactivateFirst ? first.id : second.id);
      await firstPlanRead;
      const [succeeded, rejected] = await Promise.all([initialImport, importEmployees(secondRows)]);

      assert.equal(succeeded.status, 200);
      assert.equal(rejected.status, deactivateFirst ? 409 : 403);
      assert.equal((await succeeded.json()).updated, 1);
      assert.deepEqual(await rejected.json(), {
        error: deactivateFirst ? 'Keep at least one active admin in the workspace.' : 'Only admins can import staff.',
      });
      assert.deepEqual(writesByLockOrder[1], [], 'The rejected transaction must issue no writes');
      assert.deepEqual(
        [first.role, first.active, second.role, second.active],
        deactivateFirst ? ['admin', true, 'admin', false] : ['member', true, 'admin', true],
      );
    }, { firstPlanLocksFirst: true }));
}

for (const revocation of ['demotion', 'deactivation']) {
  test(`queued employee import issues no writes after caller ${revocation}`, { timeout: 5000 }, () =>
    withEmployeeImports(async ([first, second], importEmployees, firstPlanRead, writesByLockOrder) => {
      const revoke = revocation === 'demotion'
        ? `${first.email},,member,,,,active`
        : `${first.email},,,,,,inactive`;
      const initialImport = importEmployees([revoke], second.id);
      await firstPlanRead;
      const [succeeded, rejected] = await Promise.all([
        initialImport,
        importEmployees([
          `${second.email},,,,Operations,,active`,
          'new@example.test,New Hire,member,,Operations,,active',
        ]),
      ]);

      assert.equal(succeeded.status, 200);
      assert.equal((await succeeded.json()).updated, 1);
      assert.equal(rejected.status, 403);
      assert.deepEqual(await rejected.json(), { error: 'Only admins can import staff.' });
      assert.deepEqual(writesByLockOrder[1], [], 'The rejected transaction must issue no writes');
      assert.deepEqual(
        [first.role, first.active, second.role, second.active],
        revocation === 'demotion' ? ['member', true, 'admin', true] : ['admin', false, 'admin', true],
      );
    }, { firstPlanLocksFirst: true }));
}
