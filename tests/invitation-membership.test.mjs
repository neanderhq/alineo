import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { createInvitationToken } from '../server/invitation-token.ts';

const sourceUrl = process.env.ALINEO_INVITATION_TEST_DATABASE_URL;
const restoreUrl = process.env.ALINEO_INVITATION_RESTORE_DATABASE_URL;
const origin = 'https://workspace.example.test';
let database, companyId, admin, recipient;
export const getDb = () => database;
export const getRequestContext = async () => ({
  companyId, companyName: 'Invitation test', role: 'admin', isActive: true, session: { user: admin },
});
export const hasRole = (role, allowed) => allowed.includes(role);
export const headers = async () => new Headers();
export const getSession = async () => ({ user: recipient });
export const cookieOptions = () => ({ httpOnly: true });
export const sendInvitationEmail = async () => ({ status: 'in_app_only', error: null });

test('member changes retire older invites and a valid invite survives a portable restore', {
  skip: !sourceUrl || !restoreUrl,
  timeout: 15000,
}, async (t) => {
  assert.notEqual(sourceUrl, restoreUrl);
  const root = new URL('../server/', import.meta.url);
  const stubs = new Set(['db', 'request-context', 'mailer', 'auth']);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'next/headers') return next(import.meta.url, context);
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

  const source = new pg.Pool({ connectionString: sourceUrl });
  const restored = new pg.Pool({ connectionString: restoreUrl });
  t.after(async () => { await Promise.all([source.end(), restored.end()]); });
  database = drizzle(source);
  const { POST: invite } = await import('../app/api/invitations/route.ts');
  const { POST: accept } = await import('../app/api/invitations/accept/route.ts');
  const { POST: resend } = await import('../app/api/invitations/[id]/resend/route.ts');
  const { PATCH: update } = await import('../app/api/members/[id]/route.ts');
  const { GET: exportBackup } = await import('../app/api/exports/backup/route.ts');
  const request = (path, method, body) => new Request(origin + path, {
    method, headers: { origin, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  });
  const parameters = (id) => ({ params: Promise.resolve({ id }) });
  const change = async (memberId, body) => {
    const response = await update(request('/api/members/' + memberId, 'PATCH', body), parameters(memberId));
    assert.equal(response.status, 200, await response.text());
  };
  const createInvite = async (email, role) => {
    const response = await invite(request('/api/invitations', 'POST', { email, role }));
    assert.equal(response.status, 201, await response.clone().text());
    const { invitation, inviteUrl } = await response.json();
    return { id: invitation.id, token: new URL(inviteUrl).searchParams.get('token') };
  };
  const useInvite = (token) => accept(request('/api/invitations/accept', 'POST', { token }));
  const account = (name) => ({ id: randomUUID(), name, email: randomUUID() + '@example.test' });
  const addMember = async (person, role, active, managerId = null) => {
    await source.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [person.id, person.name, person.email]);
    const { rows:[row] } = await source.query(`INSERT INTO company_memberships (company_id,user_id,role,is_active,manager_id)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`, [companyId, person.id, role, active, managerId]);
    return row.id;
  };
  companyId = randomUUID();
  admin = account('Fixture admin');
  const resender = account('Resend fixture');
  recipient = account('Accept fixture');
  await source.query('INSERT INTO companies (id,name) VALUES ($1,$2)', [companyId, 'Invitation test']);
  await addMember(admin, 'admin', true);
  const resendMember = await addMember(resender, 'member', false);
  const acceptMember = await addMember(recipient, 'member', false, admin.id);

  const staleResend = await createInvite(resender.email, 'admin');
  const staleAccept = await createInvite(recipient.email, 'admin');
  for (const memberId of [resendMember, acceptMember]) {
    await change(memberId, { role: 'admin', isActive: true });
    await change(memberId, { role: 'member', isActive: false });
  }
  const reply = await resend(request('/api/invitations/' + staleResend.id + '/resend', 'POST'), parameters(staleResend.id));
  assert.equal(reply.status, 410, await reply.text());
  const rejected = await useInvite(staleAccept.token);
  assert.equal(rejected.status, 410, await rejected.text());
  assert.deepEqual((await source.query('SELECT DISTINCT role,is_active FROM company_memberships WHERE id=ANY($1)',
    [[resendMember, acceptMember]])).rows, [{ role: 'member', is_active: false }]);

  const fresh = await createInvite(recipient.email, 'member');
  const { rows: [before] } = await source.query(
    'SELECT invitation_revision FROM company_memberships WHERE id=$1', [acceptMember],
  );
  const editor = await source.connect();
  let exporting;
  try {
    await editor.query('BEGIN');
    await editor.query('LOCK TABLE invitations IN ACCESS EXCLUSIVE MODE');
    exporting = exportBackup();
    let waiting = false;
    for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
      await editor.query('SELECT pg_stat_clear_snapshot()');
      const { rows: [state] } = await editor.query(`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
          AND query ILIKE '%from "invitations"%'
      ) AS waiting`);
      waiting = state.waiting;
      if (!waiting) await delay(25);
    }
    assert.ok(waiting, 'The export must reach the locked invitation read');
    const newRevision = randomUUID();
    await editor.query('UPDATE company_memberships SET invitation_revision=$1 WHERE id=$2', [newRevision, acceptMember]);
    await editor.query('UPDATE invitations SET token=$1 WHERE id=$2', [createInvitationToken(newRevision), fresh.id]);
    await editor.query('COMMIT');
  } finally {
    await editor.query('ROLLBACK');
    editor.release();
    await exporting;
  }
  const snapshot = await (await exporting).json();
  assert.equal(snapshot.companyMemberships.find(row => row.id === acceptMember).invitationRevision, before.invitation_revision);
  assert.equal(snapshot.invitations.find(row => row.id === fresh.id).token, fresh.token);
  const absent = await createInvite(resender.email, 'admin');
  assert.ok(!snapshot.invitations.some(invitation => invitation.id === absent.id));
  await change(resendMember, { role: 'manager', isActive: false });
  const scratch = await mkdtemp(join(tmpdir(), 'alineo-invite-restore-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const file = join(scratch, 'backup.json');
  await writeFile(file, JSON.stringify(snapshot), { mode: 0o600 });
  const restore = fileURLToPath(new URL('../scripts/restore-backup.mjs', import.meta.url));
  const restoreInto = url => promisify(execFile)(process.execPath, [restore, file], {
    cwd: scratch, env: { ...process.env, DATABASE_URL: url },
  });
  await restoreInto(sourceUrl);
  const originalRecipient = recipient;
  recipient = resender;
  try {
    const blocked = await useInvite(absent.token);
    assert.equal(blocked.status, 410, await blocked.text());
    assert.deepEqual((await source.query('SELECT role,is_active FROM company_memberships WHERE id=$1',
      [resendMember])).rows, [{ role: 'member', is_active: false }]);
  } finally { recipient = originalRecipient; }

  await restoreInto(restoreUrl);
  database = drizzle(restored);
  const accepted = await useInvite(fresh.token);
  assert.equal(accepted.status, 200, await accepted.text());
  assert.deepEqual((await restored.query('SELECT role,is_active FROM company_memberships WHERE user_id=$1',
    [recipient.id])).rows, [{ role: 'member', is_active: true }]);
});
