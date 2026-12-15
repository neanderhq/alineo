// Run only against a built app with a synthetic backup and its own disposable database.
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
export async function verifyRecovery({ backup, directory, sourceRoot, databaseUrl, origin, request, start, run, password, tenantId, inbox, recoveryOnly }) {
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
  const clients = [], passwords = new Map();
  async function client() {
    const context = await request.newContext({
      baseURL:origin,extraHTTPHeaders:{origin,'x-forwarded-for':`2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::1`},
    });
    clients.push(context);
    return context;
  }
  const attemptSignIn = (c, email, password) => c.post('/api/auth/sign-in/email', { data:{email,password} });
  const reset = (c, token, newPassword) => c.post('/api/auth/reset-password', { data:{token,newPassword} });
  async function signIn(email) {
    const c = await client();
    const result = await attemptSignIn(c,email,passwords.get(email));
    check(result.status()===200,'Verified native account authenticates after restore');
    return { client:c, user:(await result.json()).user };
  }
  async function recover(profile, isAdmin) {
    const { email, userId, name } = profile;
    const c = await client();
    const signup = await c.post('/api/auth/sign-up/email', { data:{ email, password, name } });
    check(signup.status()===202,'Restored user must verify their destination account');
    await verifyFixtureEmail(email,tenantId);
    const account = await fixtureAuth(tenantId).getUserByEmail(email);
    check((await attemptSignIn(c,email,password)).status()===409,'Verified signup cannot sign into an unlinked restored profile');
    check((await c.get('/api/workspace')).status()===401,'Unlinked profile cannot open the workspace');

    const readBinding = async () => (await db.query('SELECT managed_uid FROM "user" WHERE id=$1',[userId])).rows[0].managed_uid;
    const newPassword = randomBytes(24).toString('base64url');
    check((await c.post('/api/recovery-link',{data:{email}})).status()===200,'Request recovery through the sign-in screen endpoint');
    const message = inbox.findLast(item => item.Destination.ToAddresses.includes(email)
      && item.Content.Simple.Subject.Data === 'Reset your Alineo password');
    check(message,'Recovery email reached the disposable inbox');
    const { Text, Html } = message.Content.Simple.Body;
    const code = /^Reset code:\n([^\n]+)$/m.exec(Text.Data)?.[1];
    check(code,'Recovery code is delivered as text');
    const resetPage = new URL('/reset-password',origin).href;
    assert.deepEqual(Text.Data.match(/https?:\/\/[^\s]+/g), [resetPage]);
    assert.deepEqual([...Html.Data.matchAll(/href="([^"]+)"/g)].map(match => match[1]), [resetPage]);

    if (isAdmin) {
      const foreignLink = await fixtureAuth().generatePasswordResetLink(email);
      const foreignCode = new URL(foreignLink).searchParams.get('oobCode');
      check(foreignCode && foreignCode!==code,'Separate tenant issues an independent code for the same address');
      check((await reset(c,foreignCode,newPassword)).status()===400,'Reject a code from another tenant');
      check(await readBinding()===null,'Wrong-tenant reset cannot bind the profile');
      check((await attemptSignIn(c,email,newPassword)).status()===401,'Wrong-tenant reset leaves the new password unusable');
      check((await attemptSignIn(c,email,password)).status()===409,'Wrong-tenant reset retains the original credential');
      await verifyRevocation(c,email,userId,code,newPassword);
    } else {
      check((await reset(c,code,newPassword)).status()===200,'Mailbox recovery links the restored profile');
    }

    check(await readBinding()===account.uid,'Recovery links the original profile to the verified destination account');
    check((await c.get('/api/workspace')).status()===401,'Recovery alone does not issue an app session');
    if (isAdmin) {
      const replayPassword = randomBytes(24).toString('base64url');
      check((await reset(c,code,replayPassword)).status()===400,'Reject a previously used recovery code');
      check(await readBinding()===account.uid,'Replay leaves the profile binding intact');
      check((await attemptSignIn(c,email,replayPassword)).status()===401,'Replay cannot change the password');
      check((await attemptSignIn(c,email,password)).status()===401,'Pre-recovery password cannot sign in');
    }
    passwords.set(email,newPassword);
  }
  async function verifyRevocation(c,email,userId,code,newPassword) {
    const cookie = randomBytes(32).toString('base64url');
    const sessionId = createHash('sha256').update(cookie).digest('hex');
    await db.query(`INSERT INTO session (id,token,user_id,created_at,updated_at,expires_at)
      VALUES ($1,$1,$2,now(),now(),now()+interval '1 day')`,[sessionId,userId]);
    const oldSession = await client();
    const oldWorkspace = () => oldSession.get('/api/workspace',{headers:{cookie:'alineo.session='+cookie}});
    check((await oldWorkspace()).status()===401,'Historical cookie has no access before linking');

    async function waitForAdvisoryWaiters(required) {
      for (let attempt=0;attempt<150;attempt++) {
        await db.query('SELECT pg_stat_clear_snapshot()');
        const { rows:[row] } = await db.query(`SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event='advisory'
            AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`);
        if (row.waiting>=required) return true;
        await pause(50);
      }
      return false;
    }

    // Queue recovery first, then let sign-in authenticate and wait before the
    // recovery transaction can revoke the provider credential and bind the user.
    const racingClient = await client();
    let recovering, racing;
    await db.query('BEGIN');
    try {
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[email]);
      recovering = reset(c,code,newPassword);
      check(await waitForAdvisoryWaiters(1),'Recovery reaches the binding lock after resetting the provider password');
      racing = attemptSignIn(racingClient,email,newPassword);
      check(await waitForAdvisoryWaiters(2),'Sign-in authenticates before recovery revokes provider sessions');
    } finally {
      await db.query('ROLLBACK');
      await Promise.allSettled([recovering,racing]);
    }
    check((await recovering).status()===200,'Mailbox recovery completes after releasing the lock');
    const denied = await racing;
    check(denied.status()===401 && !denied.headers()['set-cookie'],'Sign-in authenticated before revocation cannot create a session');
    check((await racingClient.get('/api/workspace')).status()===401,'Racing sign-in cannot reach the workspace');
    check((await oldWorkspace()).status()===401,'Historical cookie cannot reach the recovered workspace');
    check(!(await db.query('SELECT id FROM session WHERE user_id=$1',[userId])).rowCount,
      'Recovery deletes the historical session and the racing sign-in creates none');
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
  try {
    await run(process.execPath,[join(sourceRoot,'.neander/migrate.mjs')],{cwd:sourceRoot,env});
    await restore(); let handover=await readPrivateHandover('Account handover is 0600');
    for (const table of ['check_in_reviews', 'report_views', 'check_in_batch_receipts']) {
      const portableState = await db.query('SELECT count(*)::int AS count FROM ' + table);
      check(portableState.rows[0].count === 0, 'Portable workspace export omits ' + table);
    }
    check(handover.users.length===backup.users.length && handover.users.every(entry=>entry.recoveryRequired&&!entry.temporaryPassword&&!entry.resetToken),
      'Private handover identifies unlinked profiles without portable credentials');
    check(['objectiveAccess','keyResultEditors','invitations','notifications'].every(k=>backup[k].length>0),'Nonempty ACL/editor/invite/notification fixtures');
    await compareDomain();
    await start(databaseUrl,origin);
    const resetPage = await (await client()).get('/reset-password');
    check(resetPage.status()===200 && (await resetPage.text()).includes('id="reset-code"'),
      'The clean reset page accepts the separately delivered code');
    const sessions=new Map(), roleUsers=new Map();
    for(const role of ['admin','manager','member','inactive']) {
      const membership=backup.companyMemberships.find(x=>role==='inactive'?!x.isActive:x.isActive&&x.role===role);
      const user=handover.users.find(x=>x.userId===membership.userId);roleUsers.set(role,user);
      await recover(user,role==='admin');
      const signed = await signIn(user.email);
      const c = signed.client;
      sessions.set(role,c);
      check(signed.user.id===user.userId,'Fresh sign-in retains the original profile ID');
      const workspace = await c.get('/api/workspace');
      check(workspace.status()===(role==='inactive'?403:200),'Restored role authorization');
      if(role!=='inactive') check((await workspace.json()).company.role===role,'Fresh sign-in retains the original workspace role');
      check((await c.get('/api/exports/backup')).status()===(role==='admin'?200:403),'Restored export authorization');
    }
    if(recoveryOnly) {
      console.log(`PASS: ${assertions} recovery assertions with a disposable identity tenant, inbox and PostgreSQL.`);
      return;
    }
    for (const profile of handover.users) {
      if (!passwords.has(profile.email)) await recover(profile,false);
    }
    const other=await client(), otherPassword=randomBytes(24).toString('base64url');
    const otherEmail=`unrelated-${randomUUID()}@alineo.test`;
    await createFixtureIdentity(otherEmail,otherPassword,'Unrelated Recovery Control',tenantId);
    const signin=await other.post('/api/auth/sign-in/email',{data:{email:otherEmail,password:otherPassword}});
    check(signin.status()===200,'Independent unrelated account control');
    const otherId=(await signin.json()).user.id;
    const previousManifest=await open(manifest,constants.O_RDONLY|constants.O_NOFOLLOW);
    try { await previousManifest.chmod(0o644); } finally { await previousManifest.close(); }
    await restore();handover=await readPrivateHandover('Repeat restore corrects existing handover permissions');
    check(handover.users.every(entry=>!entry.recoveryRequired),'Repeat restore retains the existing account bindings');
    for(const c of sessions.values())check((await c.get('/api/workspace')).status()===401,'Repeat restore revokes affected app sessions');
    const unrelated=await other.get('/api/auth/get-session');
    check(unrelated.status()===200&&(await unrelated.json()).user.id===otherId,'Unrelated session preserved');
    const admin=roleUsers.get('admin'),control=(await signIn(admin.email)).client;
    const wrong=await client();
    check((await wrong.post('/api/auth/sign-in/email',{data:{email:admin.email,password:'old-local-password'}})).status()===401,'Old local credentials rejected');
    for(const user of handover.users) {
      await signIn(user.email);
    }
    async function snapshot(){const out={};for(const table of tables)out[table]=(await db.query(`SELECT * FROM "${table}" ORDER BY id`)).rows;return out;}
    const before=await snapshot(),manifestBefore=await readFile(manifest),invalid=structuredClone(backup);
    invalid.auditLogs.push({...invalid.auditLogs[0],id:randomUUID(),cycleId:randomUUID()});
    const broken=join(directory,'invalid-late-backup.json');await writeFile(broken,JSON.stringify(invalid),{mode:0o600});
    const failed=await restore(broken,true);check(failed.code!==0,'Late SQL failure rejects recovery');
    assert.deepEqual(await snapshot(),before,'Late failure rolls back all eighteen tables including sessions/passwords');assertions++;
    assert.deepEqual(await readFile(manifest),manifestBefore,'Late failure preserves previous credential manifest');assertions++;
    check((await control.get('/api/workspace')).status()===200,'Rolled-back restore retains authenticated session');
    await signIn(admin.email);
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
    const restoredAdmin=(await signIn(admin.email)).client;
    const recipient=(await signIn(inactive.email)).client;
    check((await restoredAdmin.post('/api/invitations/'+invites[0].id+'/resend',{data:{}})).status()===410,
      'An expired invitation outside the restored backup cannot be resent');
    for(const invite of invites.slice(1)){
      check((await recipient.post('/api/invitations/accept',{data:{token:invite.token}})).status()===410,
        'An invitation invalidated after the backup cannot restore access');
      const saved=(await db.query('SELECT status,accepted_by FROM invitations WHERE id=$1',[invite.id])).rows[0];
      assert.deepEqual(saved,{status:invite.status==='pending'?'revoked':invite.status,accepted_by:invite.acceptedBy});
    }
    check((await recipient.get('/api/workspace')).status()===403,'The restored recipient is still inactive');
    console.log(`PASS: ${assertions} synthetic recovery assertions plus field/ID comparisons; native identity relinking, app session revocation, unrelated-session preservation, SQL rollback and 0600 handover.`);
  } finally {
    await Promise.allSettled(clients.map(c=>c.dispose()));
    await db.end();
  }
}
