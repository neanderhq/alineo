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
  let sendResult;
  const locks = new Map();
  const update = () => ({ set: changes => ({ where: condition => {
    const [id, token] = dialect.sqlToQuery(condition).params;
    const row = invitations.get(id);
    if (!row || (token !== undefined && row.token !== token)) return { returning: () => [] };
    Object.assign(row, changes);
    return { returning: () => [{ ...row }] };
  } }) });
  const createTransaction = (pending, lock) => ({
    async execute(query) {
      const { sql, params } = dialect.sqlToQuery(query);
      if (sql.includes('pg_advisory_xact_lock')) {
        assert.ok(!lock.release);
        const key = JSON.stringify([sql, params]);
        while (locks.has(key)) await locks.get(key);
        let release;
        locks.set(key, new Promise(resolve => { release = resolve; }));
        lock.release = () => {
          locks.delete(key);
          release();
        };
        return;
      }
      assert.ok(lock.release);
      assert.match(sql, /interval '1 minute'/);
      assert.match(sql, /interval '24 hours'/);
      assert.match(sql, /bool_or\([^\n]+\n\s+and ([^\n]+) = \$2\n[\s\S]+?filter \(where \1 = \$3\)/);
      const [recipient, companyId] = params;
      assert.deepEqual(params.slice(2), [companyId, 'invitation_delivery_attempt']);
      return { rows: [{
        recipient_recent: attempts.slice(recentFrom).some(attempt => attempt.companyId === companyId && attempt.recipient === recipient),
        workspace_count: attempts.filter(attempt => attempt.companyId === companyId).length,
        sender_count: attempts.length,
      }] };
    },
    select: () => ({ from: () => ({ where: condition => ({ for: () => {
      const [id, companyId, token] = dialect.sqlToQuery(condition).params;
      const row = invitations.get(id);
      if (!row || row.companyId !== companyId || (token !== undefined && row.token !== token)) return [];
      return [{ ...row }];
    } }) }) }),
    insert: () => ({ values: entry => {
      assert.ok(lock.release);
      if (entry.action === 'invitation_delivery_attempt') {
        pending.push({ companyId: entry.companyId, recipient: entry.details.recipient });
      }
    } }),
    update,
  });
  const database = {
    update,
    async transaction(callback, options) {
      assert.equal(options.isolationLevel, 'read committed');
      const pending = [];
      const lock = {};
      try {
        const result = await callback(createTransaction(pending, lock));
        attempts.push(...pending);
        return result;
      } finally {
        lock.release?.();
      }
    },
  };

  globalThis.invitationDeliveryFixture = {
    getDb: () => database,
    hasManagedEmail: () => true,
    sendInvitationEmail: ({ to }) => {
      const recipient = to.trim().toLowerCase();
      const committed = attempts.filter(attempt => attempt.recipient === recipient);
      const sent = messages.filter(email => email.trim().toLowerCase() === recipient);
      assert.ok(committed.length > sent.length);
      messages.push(to);
      return sendResult?.() ?? { status: 'sent', error: null };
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
    for (let i = 0; i < 296; i++) attempts.push({ companyId: `workspace-${i % 3}` });

    const created = addInvitation('create', 'workspace-a', 'Invitee@example.test');
    const resend = { id: created.id, companyId: created.companyId };
    const delivered = await deliver(created);
    assert.equal(delivered.status, 'sent');
    const originalExpiry = created.expiresAt.getTime();
    const limited = await deliver(resend, true);
    assert.equal(limited.status, 'limited');
    assert.equal(limited.url, delivered.url);
    assert.equal(new URL(limited.url).searchParams.get('token'), 'create');
    assert.equal(created.token, 'create');
    assert.equal(created.expiresAt.getTime(), originalExpiry);
    assert.equal(created.status, 'pending');
    assert.equal(created.emailDeliveryStatus, 'sent');
    assert.equal(created.emailError, null);

    const expired = addInvitation('expired', created.companyId, created.email);
    expired.status = 'expired';
    expired.expiresAt = new Date(0);
    const expiredDelivery = await deliver({ id: expired.id, companyId: expired.companyId }, true);
    assert.equal(expiredDelivery.status, 'limited');
    assert.equal(expiredDelivery.url, undefined);
    assert.deepEqual(messages, [created.email]);

    const imported = addInvitation('import', 'workspace-b', 'invitee@example.test');
    assert.equal((await deliver(imported)).status, 'sent');

    recentFrom = attempts.length;
    assert.equal((await deliver(resend, true)).status, 'sent');
    assert.notEqual(created.token, 'create');
    assert.equal(attempts.length, 299);

    const contenders = [
      addInvitation('concurrent-a', 'workspace-a', 'first@example.test'),
      addInvitation('concurrent-b', 'workspace-b', 'second@example.test'),
    ];
    const results = await Promise.all(contenders.map(invitation => deliver(invitation)));
    assert.deepEqual(results.map(result => result.status).sort(), ['limited', 'sent']);
    const [winner] = contenders.filter((_, index) => results[index].status === 'sent');
    assert.deepEqual(attempts.slice(299), [{ companyId: winner.companyId, recipient: winner.email }]);
    assert.deepEqual(messages, [created.email, imported.email, created.email, winner.email]);

    const later = addInvitation('later', 'workspace-c', 'other@example.test');
    assert.equal((await deliver(later)).status, 'limited');
    assert.equal(attempts.length, 300);
    assert.equal(messages.length, 4);

    attempts.splice(0, attempts.length, ...Array.from({ length: 100 }, () => ({ companyId: later.companyId })));
    assert.equal((await deliver(later)).status, 'limited');
    assert.equal(messages.length, 4);

    attempts.length = 0;
    recentFrom = 0;
    const failure = { status: 'failed', error: 'Simulated provider failure' };
    const failed = addInvitation('failed', 'workspace-a', 'failed@example.test');
    const beforeFailure = messages.length;
    sendResult = () => failure;
    assert.equal((await deliver(failed)).status, 'failed');
    assert.deepEqual(attempts, [{ companyId: failed.companyId, recipient: failed.email }]);
    assert.equal((await deliver({ id: failed.id, companyId: failed.companyId }, true)).status, 'limited');
    assert.equal(attempts.length, 1);
    assert.deepEqual(messages.slice(beforeFailure), [failed.email]);

    const renewed = addInvitation('renewed', 'workspace-a', 'renewed@example.test');
    const older = { ...renewed };
    const started = Promise.withResolvers();
    const completion = Promise.withResolvers();
    sendResult = () => {
      started.resolve();
      return completion.promise;
    };
    const olderDelivery = deliver(older);
    await Promise.race([started.promise, olderDelivery]);
    sendResult = undefined;

    recentFrom = attempts.length;
    const renewal = await deliver({ id: renewed.id, companyId: renewed.companyId }, true);
    assert.equal(renewal.status, 'sent');
    assert.notEqual(renewed.token, older.token);
    completion.resolve(failure);
    assert.equal((await olderDelivery).status, 'failed');
    assert.equal(renewed.emailDeliveryStatus, 'sent');
    assert.equal(renewed.emailError, null);

    recentFrom = attempts.length;
    const beforeStaleRequest = messages.length;
    assert.equal(await deliver(older), null);
    assert.equal(attempts.length, recentFrom);
    assert.equal(messages.length, beforeStaleRequest);
  } finally {
    hooks.deregister();
    delete globalThis.invitationDeliveryFixture;
  }
});
