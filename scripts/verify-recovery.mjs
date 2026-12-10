// Run only from the built-image test harness, with a synthetic backup and own DB.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import pg from 'pg';
import { createFixtureIdentity, enrollFixturePassword } from './native-fixtures.mjs';
import { createInvitationToken } from '../server/invitation-token.ts';
pg.types.setTypeParser(1082, value => value);
const collections = { users:'user',companyMemberships:'company_memberships',teamMemberships:'team_memberships',teams:'teams',cycles:'okr_cycles',objectives:'objectives',keyResults:'key_results',checkIns:'kr_check_ins',comments:'goal_comments',auditLogs:'audit_logs',objectiveAccess:'objective_access',keyResultEditors:'key_result_editors',invitations:'invitations',notifications:'notifications' };
const tables = ['companies','user','account','session','verification','company_memberships','team_memberships','teams','okr_cycles','objectives','key_results','kr_check_ins','goal_comments','audit_logs','objective_access','key_result_editors','invitations','notifications'];
export async function verifyRecovery({ backup, directory, sourceRoot, databaseUrl, origin, request, start, run, password }) {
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
  async function signIn(email,password) {
    const profile=(await db.query('SELECT managed_uid FROM "user" WHERE lower(email)=$1',[email])).rows[0];
    if(profile&&!profile.managed_uid)await enrollFixturePassword(origin,email,password);
    const c=await client();const r=await c.post('/api/auth/sign-in/email',{data:{email,password}});
    check(r.status()===200,'Verified native account authenticates after restore');return c;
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
    check(handover.users.length===backup.users.length && handover.users.every(entry=>!entry.temporaryPassword&&!entry.resetToken),'Private handover identifies profiles without portable credentials');
    for(const profile of handover.users) await createFixtureIdentity(profile.email,password,profile.name);
    check(['objectiveAccess','keyResultEditors','invitations','notifications'].every(k=>backup[k].length>0),'Nonempty ACL/editor/invite/notification fixtures');
    await compareDomain();
    await start(databaseUrl,origin);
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
    await enrollFixturePassword(origin,otherEmail,otherPassword);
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
    for(const c of [...sessions.values(),other,control,wrong])await c.dispose();
    console.log(`PASS: ${assertions} synthetic recovery assertions plus field/ID comparisons; native identity relinking, app session revocation, unrelated-session preservation, SQL rollback and 0600 handover.`);
  } finally {await db.end();}
}
