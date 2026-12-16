// Run only from the built-image test harness, with a synthetic backup and own DB.
import assert from 'node:assert/strict';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import pg from 'pg';
import { createFixtureIdentity, fixtureAuth, verifyFixtureEmail } from './native-fixtures.mjs';
import { createInvitationToken } from '../server/invitation-token.ts';
pg.types.setTypeParser(1082, value => value);
const collections = { users:'user',companyMemberships:'company_memberships',teamMemberships:'team_memberships',teams:'teams',cycles:'okr_cycles',objectives:'objectives',keyResults:'key_results',checkIns:'kr_check_ins',comments:'goal_comments',auditLogs:'audit_logs',objectiveAccess:'objective_access',keyResultEditors:'key_result_editors',invitations:'invitations',notifications:'notifications' };
const tables = ['companies','user','account','session','verification','company_memberships','team_memberships','teams','okr_cycles','objectives','key_results','kr_check_ins','goal_comments','audit_logs','objective_access','key_result_editors','invitations','notifications'];
export async function verifyRecovery({ backup, directory, sourceRoot, databaseUrl, origin, request, start, run, password, fixtures }) {
  backup = structuredClone(backup);
  const adminId = backup.companyMemberships.find(m => m.isActive && m.role === 'admin').userId;
  // Use a distinct tenant identity so provider revocation cannot affect the source workspace's fixture.
  const historicalEmail = `historical-${randomUUID()}@alineo.test`;
  backup.users.find(profile => profile.id === adminId).email = historicalEmail;
  backup.staff.find(profile => profile.userId === adminId).email = historicalEmail;
  const db = new pg.Client({ connectionString:databaseUrl }); await db.connect();
  const fixture = join(directory,'fictional-backup.json'), cwd = join(directory,'restore-work'); await mkdir(cwd);
  await writeFile(fixture,JSON.stringify(backup),{mode:0o600});
  const manifest = join(cwd,'docs/recovery/recovery-credentials.json');
  const env = { PATH:process.env.PATH, HOME:process.env.HOME, DATABASE_URL:databaseUrl };
  let assertions=0;
  const check = (value,label) => { assert.ok(value,label); assertions++; };
  async function readPrivateHandover(label) {
    const file=await open(manifest,constants.O_RDONLY|constants.O_NOFOLLOW);
    try {
      check(((await file.stat()).mode & 0o777)===0o600,label);
      return JSON.parse(await file.readFile('utf8'));
    } finally { await file.close(); }
  }
  async function restore(path=fixture,allowFailure=false) { return run(process.execPath,[join(sourceRoot,'scripts/restore-backup.mjs'),path],{cwd,env,allowFailure}); }
  async function client() { return request.newContext({baseURL:origin,extraHTTPHeaders:{origin,'x-forwarded-for':`2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::1`}}); }
  async function signIn(email,password) { const c=await client();const r=await c.post('/api/auth/sign-in/email',{data:{email,password}});check(r.status()===200,'Verified native account authenticates after restore');return c; }
  async function verifyHistoricalAccount() {
    const recovery = await client(), oldSignIn = await client();
    const oldPassword = randomBytes(24).toString('base64url');
    const credentials = { email: historicalEmail, password: oldPassword };
    const signInPath = '/api/auth/sign-in/email';
    const resetPath = '/api/auth/reset-password';
    const profileState = async () => (await db.query(
      'SELECT managed_uid, (SELECT count(*)::int FROM session WHERE user_id=$1) AS sessions FROM "user" WHERE id=$1',
      [adminId],
    )).rows[0];
    try {
      check((await recovery.post('/api/auth/sign-up/email', { data: { ...credentials, name: 'Historical fixture' } })).status() === 202,
        'Signup requires mailbox verification');
      await verifyFixtureEmail(historicalEmail);
      const denied = await oldSignIn.post(signInPath, { data: credentials });
      check(denied.status() === 409 && !denied.headers()['set-cookie'], 'Verified signup cannot open a historical session');
      check((await oldSignIn.get('/api/workspace')).status() === 401, 'Historical workspace requires an authorized session');
      assert.deepEqual(await profileState(), { managed_uid: null, sessions: 0 });

      const legacyCookie = randomBytes(32).toString('base64url');
      const hash = createHash('sha256').update(legacyCookie).digest('hex');
      await db.query(`INSERT INTO session (id, token, user_id, expires_at, created_at, updated_at)
        VALUES ($1, $1, $2, now() + interval '1 day', now(), now())`, [hash, adminId]);

      const otherTenant = await fixtures.otherTenantAuth();
      await otherTenant.createUser({ email: historicalEmail, password: oldPassword });
      const wrongCode = new URL(await otherTenant.generatePasswordResetLink(historicalEmail)).searchParams.get('oobCode');
      assert.ok(wrongCode, 'The unrelated tenant issued a disposable code');
      check((await recovery.post(resetPath, { data: { token: wrongCode, newPassword: password } })).status() === 400,
        'A different tenant cannot authorize historical recovery');
      assert.deepEqual(await profileState(), { managed_uid: null, sessions: 1 });

      check((await recovery.post('/api/recovery-link', { data: { email: historicalEmail } })).status() === 200,
        'Public recovery requests a reset email');
      const mail = fixtures.inbox.findLast(message => message.Destination.ToAddresses.includes(historicalEmail));
      const body = mail?.Content.Simple.Body;
      const code = body?.Text.Data.match(/^Code: (\S+)$/m)?.[1];
      assert.ok(code, 'The managed email fixture delivered a one-time code');
      check(body.Html.Data.includes(`href="${origin}/reset-password"`)
        && [...(body.Text.Data + body.Html.Data).matchAll(/https?:\/\/[^\s"<>]+/g)].every(([url]) => !url.includes(code)),
        'The recovery email keeps the code out of links');

      async function waitForAdvisoryLocks(count) {
        for (let attempt = 0; attempt < 100; attempt++) {
          const { rows: [row] } = await db.query(`SELECT count(*)::int AS waiting FROM pg_locks
            WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND locktype = 'advisory' AND NOT granted`);
          if (row.waiting >= count) return true;
          await pause(50);
        }
        return false;
      }
      await db.query('BEGIN');
      let reset, racing, resetWaiting, signInWaiting;
      try {
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [historicalEmail]);
        reset = recovery.post(resetPath, { data: { token: code, newPassword: password }, timeout: 15000 });
        resetWaiting = await waitForAdvisoryLocks(1);
        if (resetWaiting) {
          racing = oldSignIn.post(signInPath, { data: credentials, timeout: 15000 });
          signInWaiting = await waitForAdvisoryLocks(2);
        }
      } finally {
        await db.query('ROLLBACK');
      }
      const [resetResponse, racingResponse] = await Promise.all([reset, racing]);
      check(resetWaiting, 'Recovery waits for the profile lock');
      check(signInWaiting, 'The sign-in establishes provider authentication before recovery');
      check(resetResponse.status() === 200 && !resetResponse.headers()['set-cookie'], 'Mailbox recovery changes the credential without opening a session');
      check(racingResponse.status() === 401 && !racingResponse.headers()['set-cookie'], 'Recovery rejects sign-in authenticated before revocation');
      check((await recovery.get('/api/workspace', { headers: { cookie: 'alineo.session=' + legacyCookie } })).status() === 401,
        'An old app cookie cannot open the restored workspace');
      const uid = (await fixtureAuth().getUserByEmail(historicalEmail)).uid;
      assert.deepEqual(await profileState(), { managed_uid: uid, sessions: 0 });
      check((await recovery.post(resetPath, { data: { token: code, newPassword: oldPassword } })).status() === 400,
        'The reset code cannot be replayed');
      assert.deepEqual(await profileState(), { managed_uid: uid, sessions: 0 });
      check((await oldSignIn.post(signInPath, { data: credentials })).status() === 401, 'The signup password is invalid after recovery');

      const fresh = await signIn(historicalEmail, password);
      try {
        const session = await (await fresh.get('/api/auth/get-session')).json();
        const workspace = await (await fresh.get('/api/workspace')).json();
        check(session.user.id === adminId && workspace.company.id === backup.company.id && workspace.company.role === 'admin',
          'Fresh sign-in restores the original profile and administrator role');
      } finally { await fresh.dispose(); }
    } finally {
      await Promise.all([recovery.dispose(), oldSignIn.dispose()]);
    }
  }
  async function compareDomain() {
    for(const [key,table] of Object.entries(collections)) {
      const actual=(await db.query(`SELECT * FROM "${table}"`)).rows, expected=backup[key]||[];
      const byId=new Map(actual.filter(x=> key==='users' ? expected.some(e=>e.id===x.id):x.company_id===backup.company.id).map(x=>[x.id,x]));
      check(byId.size===expected.length,`Restored ${key} record IDs`);
      for(const row of expected) {
        const saved=byId.get(row.id);assert.ok(saved,`${key} ID retained`);
        for(const [field,value] of Object.entries(row)) {
          const column=field.replace(/[A-Z]/g,l=>'_'+l.toLowerCase());
          if(!(column in saved))continue;
          let a=saved[column],b=value;
          if(a instanceof Date)a=a.toISOString();
          if(['progress','baseline','target','current','value'].includes(field)&&a!==null&&b!==null){a=Number(a);b=Number(b);}
          assert.deepEqual(a,b,`${key}.${field} preserved`);
        }
      }
    }
  }
  async function verifyLegacyArchives(admin, member) {
    const legacy = structuredClone(backup);
    for (const result of legacy.keyResults) delete result.archivedWithObjective;
    const goalId = randomUUID();
    const concurrentGoalId = randomUUID();
    const reopenedGoalId = randomUUID();
    const companyId = backup.company.id;
    const cycleId = backup.cycles.find(cycle => cycle.status === 'open' && !cycle.archivedAt).id;
    const priorRestore = '2026-01-09T00:00:00.000Z';
    // Both archive transactions started before the first one stamped the
    // results. The retry waited for the lock and stamped the goal afterward.
    const archiveStarted = '2026-01-09T23:59:59.000100Z';
    const retryStarted = '2026-01-09T23:59:59.000200Z';
    const first = '2026-01-10T00:00:00.000Z';
    const retry = '2026-01-10T00:00:00.500Z';
    legacy.objectives.push({
      id: goalId, companyId, cycleId, title: 'Legacy archived goal', level: 'individual',
      ownerId: admin.userId, createdBy: admin.userId, visibility: 'restricted', archivedAt: retry,
    });
    legacy.objectives.push({
      id: concurrentGoalId, companyId, cycleId, title: 'Legacy goal archived after a concurrent restore',
      level: 'individual', ownerId: admin.userId, createdBy: admin.userId, visibility: 'restricted', archivedAt: retry,
    });
    legacy.objectives.push({
      id: reopenedGoalId, companyId, cycleId, title: 'Legacy goal with a previously reopened result',
      level: 'individual', ownerId: admin.userId, createdBy: admin.userId, visibility: 'restricted', archivedAt: retry,
    });
    function addResult(title, archivedAt, progress, provenance, objectiveId = goalId) {
      const result = { id: randomUUID(), companyId, objectiveId, title, archivedAt, progress };
      if (provenance !== undefined) result.archivedWithObjective = provenance;
      legacy.keyResults.push(result);
      return result.id;
    }
    function event(entityType, entityId, action, createdAt) {
      legacy.auditLogs.push({
        id: randomUUID(), companyId, cycleId, entityType, entityId, action,
        actorId: admin.userId, reason: 'Fictional legacy history', createdAt,
      });
    }
    const reopened = addResult('Previously reopened result', retry, 30, undefined, reopenedGoalId);
    const retained = addResult('Standalone archive with a retained cascade in its history', retry, 100);
    const reopenedWithGoal = addResult('Result reopened by an earlier goal restore', first, 30);
    const cascaded = addResult('Result from first goal archive', first, 20);
    const matched = addResult('Result with the final archive timestamp', retry, 30);
    const standalone = addResult('Independent archive at the same millisecond', retry, 90);
    const ambiguous = addResult('Archive from an earlier goal archive period', '2026-01-08T00:00:00.000Z', 80);
    const tiedRestore = addResult('Standalone archive tied with the earlier goal restore', first, 100);
    const overlapping = addResult('Standalone archive with overlapping restore history', first, 100);
    const concurrentCascade = addResult('Cascade written after a concurrent restore', retry, 30, undefined, concurrentGoalId);
    const concurrentStandalone = addResult('Standalone archive with matching write timestamp', retry, 100, undefined, concurrentGoalId);
    event('key_result', reopened, 'key_result_archived', '2026-01-07T00:00:00.000Z');
    event('key_result', reopened, 'key_result_restored', '2026-01-09T12:00:00.000Z');
    event('objective', reopenedGoalId, 'objective_archived', retryStarted);
    // The explicit restore could have cleared a cascade left under an active
    // goal by an old import. Preserve the standalone archive in that case,
    // even with the same stored timestamp as the current goal archive.
    event('key_result', retained, 'key_result_archived', '2026-01-09T11:59:59.999Z');
    event('key_result', retained, 'key_result_restored', '2026-01-09T12:00:00.000Z');
    event('key_result', reopenedWithGoal, 'key_result_archived', '2026-01-07T00:00:00.000Z');
    event('key_result', tiedRestore, 'key_result_archived', priorRestore);
    // The standalone archive started before the restore, but could have
    // written afterward. The audit starts alone cannot order those writes.
    event('key_result', overlapping, 'key_result_archived', '2026-01-08T23:59:59.999Z');
    event('key_result', standalone, 'key_result_archived', '2026-01-07T00:00:00.000Z');
    event('key_result', standalone, 'key_result_restored', '2026-01-09T12:00:00.000Z');
    event('key_result', standalone, 'key_result_archived', retry);
    event('objective', goalId, 'objective_archived', '2026-01-08T00:00:00.000Z');
    event('objective', goalId, 'objective_restored', priorRestore);
    event('objective', goalId, 'objective_archived', archiveStarted);
    event('objective', goalId, 'objective_archived', retryStarted);
    // The archive waited for the cycle lock and wrote after the restore.
    event('objective', concurrentGoalId, 'objective_archived', archiveStarted);
    event('objective', concurrentGoalId, 'objective_restored', first);
    event('key_result', concurrentStandalone, 'key_result_archived', retry);
    const restoredIds = [cascaded, matched];
    const archivedIds = [standalone, ambiguous, tiedRestore, overlapping, reopenedWithGoal, retained];
    for (const keyResultId of [...archivedIds, concurrentStandalone]) {
      legacy.keyResultEditors.push({ id: randomUUID(), companyId, keyResultId, userId: member.userId });
    }

    async function assertSelectiveRestore(label, targetGoalId, expectedRestored, expectedArchived, expectedProgress) {
      const manager = await signIn(admin.email, password);
      const editor = await signIn(member.email, password);
      try {
        const response = await manager.post('/api/objectives/' + targetGoalId + '/restore', { data: {} });
        check(response.status() === 200, label + ' allows an authorized goal restore');
        const { rows } = await db.query('SELECT id, archived_at FROM key_results WHERE objective_id=$1', [targetGoalId]);
        const byId = new Map(rows.map(row => [row.id, row.archived_at]));
        for (const id of expectedRestored) assert.equal(byId.get(id), null, label + ' restores a cascade result');
        for (const id of expectedArchived) assert.ok(byId.get(id), label + ' preserves an independent or ambiguous archive');
        const { rows: [goal] } = await db.query('SELECT progress FROM objectives WHERE id=$1', [targetGoalId]);
        assert.equal(Number(goal.progress), expectedProgress, label + ' rolls up only active results');
        const workspace = await editor.get('/api/workspace');
        assert.equal(workspace.status(), 200);
        assert.ok(!(await workspace.json()).cycles.some(cycle => cycle.objectives.some(goal => goal.id === targetGoalId)),
          label + ' keeps the editor of independent or ambiguous archives out of the goal');
      } finally {
        await Promise.all([manager.dispose(), editor.dispose()]);
      }
    }

    // Load the fixture into the recovery database, then run the committed
    // migration against its legacy table shape and history.
    const beforeMigration = structuredClone(legacy);
    for (const result of beforeMigration.keyResults) result.archivedWithObjective = false;
    const migrationFixture = join(directory, 'before-archive-migration.json');
    await writeFile(migrationFixture, JSON.stringify(beforeMigration), { mode: 0o600 });
    await restore(migrationFixture);
    // A legacy restore could rewind rows while retaining a later goal
    // restore in the live audit log. It belongs to a different archive state.
    await db.query(`
      INSERT INTO audit_logs (company_id, cycle_id, actor_id, entity_type, entity_id, action, reason, created_at)
      VALUES ($1, $2, $3, 'objective', $4, 'objective_restored', 'Fictional later restore', $5)
    `, [companyId, cycleId, admin.userId, goalId, '2026-01-11T00:00:00.000Z']);
    const migration = await readFile(join(sourceRoot, 'drizzle/0008_key_result_archive_provenance.sql'), 'utf8');
    await db.query('BEGIN');
    try {
      await db.query('DROP FUNCTION backfill_legacy_key_result_archives(uuid[], jsonb)');
      await db.query('ALTER TABLE key_results DROP COLUMN archived_with_objective');
      for (const statement of migration.split('--> statement-breakpoint')) await db.query(statement);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    }
    await assertSelectiveRestore('Legacy migration', goalId, restoredIds, archivedIds, 25);
    await assertSelectiveRestore('Legacy migration with concurrent restore', concurrentGoalId, [concurrentCascade], [concurrentStandalone], 30);
    await assertSelectiveRestore('Legacy migration with explicit restore', reopenedGoalId, [reopened], [], 30);

    // Archive a destination-only child with the current goal. Importing an
    // earlier goal snapshot must prevent that child from joining its cascade.
    const destinationOnly = randomUUID();
    await db.query(`INSERT INTO key_results
      (id, company_id, objective_id, title, metric_type, direction, baseline, target, current, progress)
      VALUES ($1,$2,$3,'Destination-only result','numeric','increasing',0,100,100,100)`,
    [destinationOnly, companyId, goalId]);
    await db.query(`INSERT INTO key_result_editors (company_id, key_result_id, user_id)
      VALUES ($1,$2,$3)`, [companyId, destinationOnly, member.userId]);
    const manager = await signIn(admin.email, password);
    try {
      assert.equal((await manager.post('/api/objectives/' + goalId + '/archive', { data: {} })).status(), 200);
      const { rows: [result] } = await db.query('SELECT archived_with_objective FROM key_results WHERE id=$1', [destinationOnly]);
      assert.equal(result.archived_with_objective, true);
    } finally {
      await manager.dispose();
    }

    // Import uses the backup's history and preserves its explicit flags.
    const explicitTrue = addResult('Explicit cascade flag', '2026-01-06T00:00:00.000Z', 25, true);
    const explicitFalse = addResult('Explicit standalone flag', retry, 100, false);
    const legacyFixture = join(directory, 'legacy-archive-backup.json');
    await writeFile(legacyFixture, JSON.stringify(legacy), { mode: 0o600 });
    await restore(legacyFixture);
    await assertSelectiveRestore('Legacy backup recovery', goalId, [...restoredIds, explicitTrue],
      [...archivedIds, explicitFalse, destinationOnly], 25);
    await assertSelectiveRestore('Legacy backup with concurrent restore', concurrentGoalId, [concurrentCascade], [concurrentStandalone], 30);
    await assertSelectiveRestore('Legacy backup with explicit restore', reopenedGoalId, [reopened], [], 30);
  }
  try {
    await run(process.execPath,[join(sourceRoot,'.neander/migrate.mjs')],{cwd:sourceRoot,env});
    await restore(); let handover=await readPrivateHandover('Account handover is 0600');
    for (const table of ['check_in_reviews', 'report_views', 'check_in_batch_receipts']) {
      const portableState = await db.query('SELECT count(*)::int AS count FROM ' + table);
      check(portableState.rows[0].count === 0, 'Portable workspace export omits ' + table);
    }
    check(handover.users.length===backup.users.length && handover.users.every(entry=>!entry.temporaryPassword&&!entry.resetToken),'Private handover identifies profiles without portable credentials');
    for (const profile of handover.users.filter(entry => entry.userId !== adminId)) {
      const identity = await createFixtureIdentity(profile.email, password, profile.name);
      await db.query('UPDATE "user" SET managed_uid=$1 WHERE id=$2', [identity.uid, profile.userId]);
    }
    check(['objectiveAccess','keyResultEditors','invitations','notifications'].every(k=>backup[k].length>0),'Nonempty ACL/editor/invite/notification fixtures');
    await compareDomain();
    await start(databaseUrl,origin);
    await verifyHistoricalAccount();
    const sessions=new Map(), roleUsers=new Map();
    for(const role of ['admin','manager','member','inactive']) {
      const membership=backup.companyMemberships.find(x=>role==='inactive'?!x.isActive:x.isActive&&x.role===role);
      const user=handover.users.find(x=>x.userId===membership.userId);roleUsers.set(role,user);
      const c=await signIn(user.email,password);sessions.set(role,c);
      check((await c.get('/api/workspace')).status()===(role==='inactive'?403:200),'Restored role authorization');
      check((await c.get('/api/exports/backup')).status()===(role==='admin'?200:403),'Restored export authorization');
    }
    const other=await client(), otherPassword=randomBytes(24).toString('base64url');
    const otherEmail=`unrelated-${randomUUID()}@alineo.test`;
    await createFixtureIdentity(otherEmail,otherPassword,'Unrelated Recovery Control');
    const signin=await other.post('/api/auth/sign-in/email',{data:{email:otherEmail,password:otherPassword}});
    check(signin.status()===200,'Independent unrelated account control');
    const otherId=(await signin.json()).user.id;
    const previousManifest=await open(manifest,constants.O_RDONLY|constants.O_NOFOLLOW);
    try { await previousManifest.chmod(0o644); } finally { await previousManifest.close(); }
    await restore();handover=await readPrivateHandover('Repeat restore corrects existing handover permissions');
    for(const c of sessions.values())check((await c.get('/api/workspace')).status()===401,'Repeat restore revokes affected app sessions');
    const unrelated=await other.get('/api/auth/get-session');
    check(unrelated.status()===200&&(await unrelated.json()).user.id===otherId,'Unrelated session preserved');
    const admin=roleUsers.get('admin'),control=await signIn(admin.email,password);
    const wrong=await client();
    check((await wrong.post('/api/auth/sign-in/email',{data:{email:admin.email,password:'old-local-password'}})).status()===401,'Old local credentials rejected');
    for(const user of handover.users) {
      const c=await signIn(user.email,password);await c.dispose();
    }
    async function snapshot(){const out={};for(const table of tables)out[table]=(await db.query(`SELECT * FROM "${table}" ORDER BY id`)).rows;return out;}
    const before=await snapshot(),manifestBefore=await readFile(manifest),invalid=structuredClone(backup);
    invalid.auditLogs.push({...invalid.auditLogs[0],id:randomUUID(),cycleId:randomUUID()});
    const broken=join(directory,'invalid-late-backup.json');await writeFile(broken,JSON.stringify(invalid),{mode:0o600});
    const failed=await restore(broken,true);check(failed.code!==0,'Late SQL failure rejects recovery');
    assert.deepEqual(await snapshot(),before,'Late failure rolls back all eighteen tables including sessions/passwords');assertions++;
    assert.deepEqual(await readFile(manifest),manifestBefore,'Late failure preserves previous credential manifest');assertions++;
    check((await control.get('/api/workspace')).status()===200,'Rolled-back restore retains authenticated session');
    const stillWorks=await signIn(admin.email,password);await stillWorks.dispose();
    // Compare only the restored company; the independent control account remains outside it.
    await compareDomain();

    const inactive=roleUsers.get('inactive');
    const revision=randomUUID();
    const invitationBackup=structuredClone(backup);
    invitationBackup.companyMemberships.find(m=>m.userId===inactive.userId).invitationRevision=revision;
    const invites=['expired','accepted','revoked','pending'].map(status=>({
      id:randomUUID(),companyId:backup.company.id,email:inactive.email,name:inactive.name,
      role:'admin',token:createInvitationToken(revision),invitedBy:admin.userId,status,
      expiresAt:new Date(Date.now()+(status==='expired'?-60_000:60_000)).toISOString(),
      acceptedBy:status==='accepted'?inactive.userId:null,
      acceptedAt:status==='accepted'?new Date().toISOString():null,
    }));
    for (const invite of invites) {
      await db.query(`
        INSERT INTO invitations(id,company_id,email,name,role,token,invited_by,status,expires_at,accepted_by,accepted_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      `,[invite.id,invite.companyId,invite.email,invite.name,invite.role,invite.token,invite.invitedBy,
        invite.status,invite.expiresAt,invite.acceptedBy,invite.acceptedAt]);
      if(invite.status!=='expired') invitationBackup.invitations.push({
        ...invite,status:'pending',acceptedBy:null,acceptedAt:null,
      });
    }
    await db.query('UPDATE company_memberships SET invitation_revision=$1 WHERE company_id=$2 AND user_id=$3',
      [revision,backup.company.id,inactive.userId]);
    const invitationFixture=join(directory,'invitation-rewind-backup.json');
    await writeFile(invitationFixture,JSON.stringify(invitationBackup),{mode:0o600});
    async function membershipWaiters(required) {
      for(let attempt=0;attempt<100;attempt++){
        await db.query('SELECT pg_stat_clear_snapshot()');
        const {rows:[row]}=await db.query(`SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND query ILIKE '%company_memberships%for update%'`);
        if(row.waiting>=required)return true;
        await pause(50);
      }
      return false;
    }
    await db.query('BEGIN');
    let waitForRestore, resend;
    try {
      await db.query('UPDATE company_memberships SET invitation_revision=$1 WHERE company_id=$2 AND user_id=$3',
        [randomUUID(),backup.company.id,inactive.userId]);
      waitForRestore=restore(invitationFixture);
      check(await membershipWaiters(1),'Recovery waits for the pending membership edit');
      resend=control.post('/api/invitations/'+invites[0].id+'/resend',{data:{},timeout:15000});
      check(await membershipWaiters(2),'Resend waits for membership before it locks the invitation');
      await db.query('COMMIT');
    } finally {
      await db.query('ROLLBACK');
      await waitForRestore;
    }
    check((await resend).status()===410,'A concurrent resend cannot renew the revoked link');
    const restoredAdmin=await signIn(admin.email,password);
    const recipient=await signIn(inactive.email,password);
    try {
      check((await restoredAdmin.post('/api/invitations/'+invites[0].id+'/resend',{data:{}})).status()===410,
        'An expired invitation outside the restored backup cannot be resent');
      for(const invite of invites.slice(1)){
        check((await recipient.post('/api/invitations/accept',{data:{token:invite.token}})).status()===410,
          'An invitation invalidated after the backup cannot restore access');
        const saved=(await db.query('SELECT status,accepted_by FROM invitations WHERE id=$1',[invite.id])).rows[0];
        assert.deepEqual(saved,{status:invite.status==='pending'?'revoked':invite.status,accepted_by:invite.acceptedBy});
      }
      check((await recipient.get('/api/workspace')).status()===403,'The restored recipient is still inactive');
    } finally {
      await Promise.all([restoredAdmin.dispose(),recipient.dispose()]);
    }
    await verifyLegacyArchives(admin, roleUsers.get('member'));
    for(const c of [...sessions.values(),other,control,wrong])await c.dispose();
    console.log(`PASS: ${assertions} synthetic recovery assertions plus field/ID comparisons; native identity relinking, app session revocation, unrelated-session preservation, SQL rollback and 0600 handover.`);
  } finally {await db.end();}
}
