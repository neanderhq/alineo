import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';

test('invitation entry points share the delivery budget and skip limited sends', async () => {
  const routes = [
    ['invitations', /await deliverInvitation\(request, created, context\.companyName, context\.session\.user\)/],
    ['invitations/[id]/resend', /await deliverInvitation\(request, \{ id, companyId: context\.companyId \}, context\.companyName, context\.session\.user, true\)/],
    ['imports/employees', /await deliverInvitation\(request, invitation, context\.companyName, context\.session\.user\)/],
  ];
  for (const [path, call] of routes) {
    assert.match(await readFile(new URL(`../app/api/${path}/route.ts`, import.meta.url), 'utf8'), call);
  }

  const dialect = new PgDialect();
  const attempts = [];
  const messages = [];
  const invitations = new Map();
  let recentFrom = 0;
  let inTransaction = false;
  let locked = false;
  const tx = {
    execute(query) {
      const { sql, params } = dialect.sqlToQuery(query);
      if (sql.includes('pg_advisory_xact_lock')) {
        assert.ok(inTransaction && !locked);
        locked = true;
        return;
      }
      assert.ok(inTransaction && locked);
      assert.match(sql, /interval '1 minute'/);
      assert.match(sql, /interval '24 hours'/);
      assert.deepEqual(params.slice(2), ['invitation_delivery_attempt']);
      const [recipient, companyId] = params;
      return { rows: [{
        recipient_recent: attempts.slice(recentFrom).some(attempt => attempt.recipient === recipient),
        workspace_count: attempts.filter(attempt => attempt.companyId === companyId).length,
        sender_count: attempts.length,
      }] };
    },
    select: () => ({ from: () => ({ where: condition => ({ for: () => {
      const [id, companyId] = dialect.sqlToQuery(condition).params;
      const row = invitations.get(id);
      return row?.companyId === companyId ? [row] : [];
    } }) }) }),
    insert: () => ({ values: entry => {
      assert.ok(inTransaction && locked);
      if (entry.action === 'invitation_delivery_attempt') {
        attempts.push({ companyId: entry.companyId, recipient: entry.details.recipient });
      }
    } }),
    update: () => ({ set: changes => ({ where: condition => {
      const [id] = dialect.sqlToQuery(condition).params;
      const row = invitations.get(id);
      Object.assign(row, changes);
      return { returning: () => [row] };
    } }) }),
  };
  const database = {
    update: tx.update,
    async transaction(callback, options) {
      assert.equal(options.isolationLevel, 'read committed');
      inTransaction = true;
      locked = false;
      try {
        return await callback(tx);
      } finally {
        inTransaction = false;
      }
    },
  };

  globalThis.invitationDeliveryFixture = {
    getDb: () => database,
    hasManagedEmail: () => true,
    sendInvitationEmail: ({ to }) => {
      assert.ok(!inTransaction);
      messages.push(to);
      return { status: 'sent', error: null };
    },
  };
  const peopleUrl = new URL('../server/people.ts', import.meta.url).href;
  const fixtures = new Map([['./db', 'getDb'], ['./email', 'hasManagedEmail'], ['./mailer', 'sendInvitationEmail']]);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const fixture = fixtures.get(specifier);
      if (context.parentURL === peopleUrl && fixture) {
        return nextResolve(`data:text/javascript,export const ${fixture}=globalThis.invitationDeliveryFixture.${fixture}`, context);
      }
      if (context.parentURL?.includes('/server/') && (specifier === './schema' || specifier === './auth-schema')) {
        return nextResolve(specifier + '.ts', context);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const { deliverInvitation } = await import(peopleUrl);
    const request = new Request('https://workspace.example.test');
    const inviter = { id: 'fictional-admin', name: 'Fictional Admin' };
    const addInvitation = (id, companyId, email) => {
      const invitation = { id, companyId, email, token: id, status: 'pending', expiresAt: new Date(Date.now() + 60_000) };
      invitations.set(id, invitation);
      return invitation;
    };
    const deliver = (invitation, resend = false) => deliverInvitation(request, invitation, 'Fictional Workspace', inviter, resend);
    for (let i = 0; i < 297; i++) attempts.push({ companyId: `workspace-${i % 3}` });

    const created = addInvitation('create', 'workspace-a', 'Invitee@example.test');
    const resend = { id: created.id, companyId: created.companyId };
    assert.equal((await deliver(created)).status, 'sent');
    assert.equal((await deliver(resend, true)).status, 'limited');
    assert.equal(created.token, 'create');

    const imported = addInvitation('import', 'workspace-b', 'invitee@example.test');
    assert.equal((await deliver(imported)).status, 'limited');
    assert.deepEqual(messages, [created.email]);

    recentFrom = attempts.length;
    assert.equal((await deliver(resend, true)).status, 'sent');
    assert.notEqual(created.token, 'create');
    recentFrom = attempts.length;
    assert.equal((await deliver(imported)).status, 'sent');
    const later = addInvitation('later', 'workspace-c', 'other@example.test');
    assert.equal((await deliver(later)).status, 'limited');
    assert.equal(attempts.length, 300);
    assert.deepEqual(messages, [created.email, created.email, imported.email]);

    attempts.splice(0, attempts.length, ...Array.from({ length: 100 }, () => ({ companyId: later.companyId })));
    assert.equal((await deliver(later)).status, 'limited');
    assert.equal(messages.length, 3);
  } finally {
    hooks.deregister();
    delete globalThis.invitationDeliveryFixture;
  }
});
