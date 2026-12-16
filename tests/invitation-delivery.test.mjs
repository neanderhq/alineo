import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { getTableName } from 'drizzle-orm';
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
  const minute = 60_000;
  const day = 24 * 60 * minute;
  const initialTime = Date.now();
  const priorityCompany = '00000000-0000-4000-8000-000000000001';
  let now = initialTime;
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
      assert.match(sql, /and\s+"audit_logs"\."created_at"\s*>\s*statement_timestamp\(\)\s*-\s*interval '1 minute'\),\s*false\)\s+as recipient_recent/);
      assert.match(sql, /where\s+\("audit_logs"\."action"\s+in\s+\(\$11,\s*\$12\)\s+and\s+"audit_logs"\."created_at"\s*>\s*statement_timestamp\(\)\s*-\s*interval '24 hours'\)/);
      assert.match(sql, /filter \(where not \("audit_logs"\."action" = \$9 and "audit_logs"\."company_id" in \(\$10\)\)\)/);
      const [recipient, companyId, inviterId] = params;
      const invitationAction = 'invitation_delivery_attempt';
      const notificationAction = 'notification_delivery_attempt';
      assert.deepEqual(params.slice(2), ['fictional-admin', invitationAction, companyId, invitationAction,
        inviterId, invitationAction, invitationAction, priorityCompany, invitationAction, notificationAction]);
      const dailyAttempts = attempts.filter(attempt => attempt.createdAt > now - day);
      const invitationAttempts = dailyAttempts.filter(attempt => attempt.action !== notificationAction);
      const workspaceAttempts = invitationAttempts.filter(attempt => attempt.companyId === companyId);
      return { rows: [{
        recipient_recent: invitationAttempts.some(attempt => attempt.recipient === recipient && attempt.createdAt > now - minute
          && (attempt.companyId === companyId || attempt.actorId === inviterId)),
        workspace_count: workspaceAttempts.length,
        inviter_count: invitationAttempts.filter(attempt => attempt.actorId === inviterId).length,
        sender_count: dailyAttempts.length,
        public_count: dailyAttempts.filter(attempt => attempt.action === notificationAction || attempt.companyId !== priorityCompany).length,
      }] };
    },
    select: (fields) => ({ from: table => getTableName(table) === 'companies' ? {
      where: condition => {
        assert.deepEqual(dialect.sqlToQuery(condition).params,[priorityCompany]);
        return [{ id: priorityCompany }];
      },
    } : ({
      innerJoin: () => ({ where: () => ({ limit: () => ({ for: () => [] }) }) }),
      where: condition => {
        const [id, companyId, expected] = dialect.sqlToQuery(condition).params;
        const row = invitations.get(id);
        const matching = row && row.companyId === companyId
          && (expected === undefined || expected === row.token || expected === row.email);
        return {
          for: () => matching ? [{ ...row }] : [],
          limit: () => matching && fields?.email ? [{ email: row.email }] : [],
        };
      },
    }) }),
    insert: () => ({ values: entry => {
      assert.ok(lock.release);
      if (entry.action === 'invitation_delivery_attempt') {
        pending.push({ companyId: entry.companyId, actorId: entry.actorId, recipient: entry.details.recipient, createdAt: now });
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
      if (context.parentURL?.includes('/server/') && (['./schema', './auth-schema', './invitation-token', './email-budget'].includes(specifier))) {
        return nextResolve(specifier + '.ts', context);
      }
      return nextResolve(specifier, context);
    },
  });
  const previousPriority = process.env.ALINEO_PRIORITY_INVITATION_WORKSPACES;
  process.env.ALINEO_PRIORITY_INVITATION_WORKSPACES = priorityCompany;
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
    for (let i = 0; i < 296; i++) {
      attempts.push({ companyId: i < 27 ? priorityCompany : `workspace-${i % 3}`, createdAt: now });
    }
    attempts[27] = { companyId: priorityCompany, createdAt: now, action: 'notification_delivery_attempt' };

    const created = addInvitation('create', priorityCompany, 'Invitee@example.test');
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
    assert.ok(expiredDelivery.url);
    assert.notEqual(new URL(expiredDelivery.url).searchParams.get('token'), 'expired');
    assert.equal(expiredDelivery.invitationStatus, 'pending');
    assert.deepEqual(messages, [created.email]);

    const repeated = addInvitation('repeat', 'workspace-b', 'invitee@example.test');
    const crossWorkspaceLimit = await deliver(repeated);
    assert.equal(crossWorkspaceLimit.status, 'limited');
    assert.ok(crossWorkspaceLimit.url);
    const imported = addInvitation('import', 'workspace-b', 'different-invitee@example.test');
    assert.equal((await deliver(imported)).status, 'sent');

    now += minute - 1;
    assert.equal((await deliver(resend, true)).status, 'limited');
    assert.deepEqual(messages, [created.email, imported.email]);
    now += 2;
    assert.equal((await deliver(resend, true)).status, 'sent');
    assert.notEqual(created.token, 'create');
    assert.equal(attempts.length, 299);

    const contenders = [
      addInvitation('concurrent-a', priorityCompany, 'first@example.test'),
      addInvitation('concurrent-b', 'workspace-b', 'second@example.test'),
    ];
    const results = await Promise.all(contenders.map(invitation => deliver(invitation)));
    assert.deepEqual(results.map(result => result.status).sort(), ['limited', 'sent']);
    const [winner] = contenders.filter((_, index) => results[index].status === 'sent');
    assert.deepEqual(attempts.slice(299), [{ companyId: winner.companyId, actorId: inviter.id, recipient: winner.email, createdAt: now }]);
    assert.deepEqual(messages, [created.email, imported.email, created.email, winner.email]);

    const later = addInvitation('later', 'workspace-c', 'other@example.test');
    now = initialTime + day - 1;
    assert.equal((await deliver(later)).status, 'limited');
    assert.equal(attempts.length, 300);
    assert.equal(messages.length, 4);
    now += 2;
    assert.equal((await deliver(later)).status, 'sent');
    assert.equal(attempts.length, 301);
    assert.deepEqual(messages.slice(4), [later.email]);

    attempts.splice(0, attempts.length, ...Array.from({ length: 100 }, () => ({ companyId: later.companyId, createdAt: now })));
    const workspaceInvite = addInvitation('workspace-limit', later.companyId, 'workspace@example.test');
    now += day - 1;
    assert.equal((await deliver(workspaceInvite)).status, 'limited');
    assert.equal(attempts.length, 100);
    assert.equal(messages.length, 5);
    now += 2;
    assert.equal((await deliver(workspaceInvite)).status, 'sent');
    assert.equal(attempts.length, 101);
    assert.deepEqual(messages.slice(5), [workspaceInvite.email]);

    attempts.length = 0;
    const failure = { status: 'failed', error: 'Simulated provider failure' };
    const failed = addInvitation('failed', priorityCompany, 'failed@example.test');
    const beforeFailure = messages.length;
    sendResult = () => failure;
    const failedDelivery = await deliver(failed);
    assert.equal(failedDelivery.status, 'failed');
    assert.equal(new URL(failedDelivery.url).searchParams.get('token'), failed.token);
    assert.deepEqual(attempts, [{ companyId: failed.companyId, actorId: inviter.id, recipient: failed.email, createdAt: now }]);
    assert.equal((await deliver({ id: failed.id, companyId: failed.companyId }, true)).status, 'limited');
    assert.equal(attempts.length, 1);
    assert.deepEqual(messages.slice(beforeFailure), [failed.email]);

    const renewed = addInvitation('renewed', priorityCompany, 'renewed@example.test');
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

    now += minute + 1;
    const renewal = await deliver({ id: renewed.id, companyId: renewed.companyId }, true);
    assert.equal(renewal.status, 'sent');
    assert.notEqual(renewed.token, older.token);
    completion.resolve(failure);
    const supersededDelivery = await olderDelivery;
    assert.equal(supersededDelivery.status, 'failed');
    assert.equal(supersededDelivery.url, undefined);
    assert.equal(renewed.emailDeliveryStatus, 'sent');
    assert.equal(renewed.emailError, null);

    now += minute + 1;
    const beforeStaleAttempts = attempts.length;
    const beforeStaleRequest = messages.length;
    assert.equal(await deliver(older), null);
    assert.equal(attempts.length, beforeStaleAttempts);
    assert.equal(messages.length, beforeStaleRequest);
  } finally {
    if (previousPriority === undefined) delete process.env.ALINEO_PRIORITY_INVITATION_WORKSPACES;
    else process.env.ALINEO_PRIORITY_INVITATION_WORKSPACES = previousPriority;
    hooks.deregister();
    delete globalThis.invitationDeliveryFixture;
  }
});
