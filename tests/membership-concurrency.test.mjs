import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

const databaseUrl = process.env.ALINEO_MEMBERSHIP_TEST_DATABASE_URL;
const origin = 'https://workspace.example.test';
let database;
let companyId;
let actorId;
export const getDb = () => database;
export const getRequestContext = async () => ({
  companyId, role: 'admin', isActive: true, session: { user: { id: actorId, name: "Fixture admin" } },
});
export const hasRole = (role, allowed) => allowed.includes(role);
export const sendInvitationEmail = () => assert.fail('The profile import must not send invitations');

test('profile imports share the membership lock order with demotion and check-in requests', {
  skip: !databaseUrl,
  timeout: 10000,
}, async (t) => {
  const root = new URL('../server/', import.meta.url);
  const stubs = new Set(['db', 'request-context', 'mailer']);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'next/server') return next('next/server.js', context);
      const name = specifier.startsWith('@/server/') ? specifier.slice(9)
        : context.parentURL?.startsWith(root.href) && specifier.startsWith('./') ? specifier.slice(2) : '';
      if (!name || name.endsWith('.ts')) return next(specifier, context);
      return next(stubs.has(name) ? import.meta.url : new URL(name + '.ts', root).href, context);
    },
  });
  t.after(() => hooks.deregister());
  const previousOrigin = process.env.ALINEO_APP_URL;
  process.env.ALINEO_APP_URL = origin;
  t.after(() => {
    if (previousOrigin === undefined) delete process.env.ALINEO_APP_URL;
    else process.env.ALINEO_APP_URL = previousOrigin;
  });

  const pool = new pg.Pool({ connectionString: databaseUrl, max: 5, statement_timeout: 6000 });
  t.after(() => pool.end());
  database = drizzle(pool);
  const { POST } = await import('../app/api/imports/employees/route.ts');
  const { PATCH } = await import('../app/api/members/[id]/route.ts');
  const { POST: requestCheckIn } = await import('../app/api/check-in-queue/route.ts');
  companyId = randomUUID();
  actorId = randomUUID();
  const target = randomUUID();
  const actorEmail = `${actorId}@example.test`;
  const [firstId, lastId] = [randomUUID(), randomUUID()].sort();
  await pool.query('INSERT INTO companies (id,name) VALUES ($1,$2)', [companyId, 'Fixture workspace']);
  await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3),($4,$5,$6)',
    [actorId, 'Fixture admin', actorEmail, target, 'Second admin', `${target}@example.test`]);
  await pool.query(`INSERT INTO company_memberships (id,company_id,user_id,role)
    VALUES ($1,$3,$4,'admin'),($2,$3,$5,'admin')`, [firstId, lastId, companyId, target, actorId]);

  const cycle = randomUUID();
  const goal = randomUUID();
  const result = randomUUID();
  await pool.query(`INSERT INTO okr_cycles (id,company_id,name,start_date,end_date,status,created_by)
    VALUES ($1,$2,'Fixture cycle',current_date-30,current_date+30,'open',$3)`,[cycle,companyId,actorId]);
  await pool.query(`INSERT INTO objectives (id,company_id,cycle_id,title,created_by)
    VALUES ($1,$2,$3,'Fixture goal',$4)`,[goal,companyId,cycle,actorId]);
  await pool.query(`INSERT INTO key_results
    (id,company_id,objective_id,title,metric_type,direction,baseline,target,current,owner_id,created_at)
    VALUES ($1,$2,$3,'Fixture result','numeric','increasing',0,10,1,$4,now()-interval '30 days')`,
    [result,companyId,goal,target]);

  const blocker = await pool.connect();
  const pending = [];
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM company_memberships WHERE id=$1 FOR UPDATE', [firstId]);
    const waitForLocks = async (expected) => {
      for (let i=0;i<100;i++) {
        await blocker.query('SELECT pg_stat_clear_snapshot()');
        const { rows:[{count}] } = await blocker.query(`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE wait_event_type='Lock' AND (query LIKE '%company_memberships%order by%for update' OR query LIKE '%company_memberships%for share%')`);
        if (count === expected) return;
        await delay(20);
      }
      const noReply = Symbol('no reply');
      const replies = await Promise.all(pending.map(request => Promise.race([request, delay(10, noReply)])));
      const results = await Promise.all(replies.map(async response =>
        response === noReply ? 'pending' : `${response.status}: ${await response.clone().text()}`));
      assert.fail(`Expected ${expected} membership operations to be queued: ${results.join(', ')}`);
    };
    pending.push(POST(new Request(origin + '/api/imports/employees', {
      method: 'POST', headers: { origin, 'content-type': 'text/csv' },
      body: `email,name,role,manager_email,team_name,job_title,status\n${actorEmail},,,,,Operations,`,
    })));
    await waitForLocks(1);
    pending.push(PATCH(new Request(origin + '/api/members/' + firstId, {
      method: 'PATCH', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'member' }),
    }), { params: Promise.resolve({ id: firstId }) }));
    await waitForLocks(2);
    await blocker.query('COMMIT');

    const [imported, changed] = await Promise.all(pending);
    assert.equal(imported.status, 200, await imported.clone().text());
    assert.equal(changed.status, 200, await changed.clone().text());
    assert.deepEqual((await pool.query('SELECT role,job_title FROM company_memberships WHERE company_id=$1 ORDER BY id',
      [companyId])).rows, [{ role: 'member', job_title: '' }, { role: 'admin', job_title: 'Operations' }]);

    await pool.query('UPDATE company_memberships SET manager_id=$1 WHERE id=$2', [actorId, firstId]);
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM company_memberships WHERE id=$1 FOR UPDATE', [firstId]);
    const profileUpdate = POST(new Request(origin + '/api/imports/employees', {
      method: 'POST', headers: { origin, 'content-type': 'text/csv' },
      body: `email,name,role,manager_email,team_name,job_title,status\n${actorEmail},,,,,Finance,`,
    }));
    pending.push(profileUpdate);
    await waitForLocks(1);
    const checkIn = requestCheckIn(new Request(origin + '/api/check-in-queue', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'request', cycleId: cycle, resultId: result }),
    }));
    pending.push(checkIn);
    await waitForLocks(2);
    await blocker.query('COMMIT');
    const [profile, checkInResponse] = await Promise.all([profileUpdate, checkIn]);
    assert.equal(profile.status, 200, await profile.clone().text());
    assert.equal(checkInResponse.status, 200, await checkInResponse.clone().text());
    assert.deepEqual(await checkInResponse.json(), { created: true });
    assert.deepEqual((await pool.query('SELECT recipient_id,entity_id FROM notifications WHERE company_id=$1',
      [companyId])).rows, [{ recipient_id: target, entity_id: result }]);
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await Promise.allSettled(pending);
    await pool.query('DELETE FROM companies WHERE id=$1', [companyId]);
    await pool.query('DELETE FROM "user" WHERE id=ANY($1)', [[actorId, target]]);
  }
});
