// Real production-image, role, persistence and recovery verification.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, request } from 'playwright';
import pg from 'pg';
import { verifyRecovery } from './verify-recovery.mjs';
import { verifyCoreQuality } from './verify-core-quality.mjs';
import { verifyLateAnswers } from './verify-late-answers.mjs';
import { verifyClosingMotion } from './verify-closing-motion.mjs';
import { verifyTheme } from './verify-theme.mjs';
import { signInToDemoHome, verifyWorkflows } from './verify-workflows.mjs';
import { verifyFirstUse } from './verify-first-use.mjs';
import { verifyEmailQuality } from './verify-email-quality.mjs';
import { createFixtureIdentity, enableFixtureSchedule, fixtureAuth, startNativeFixtures } from './native-fixtures.mjs';
const exec=promisify(execFile);
const COMPANY='a11e0000-0000-4000-8000-000000000001', ROOT='c11e0000-0000-4000-8000-000000000001', PRIVATE='c11e0000-0000-4000-8000-000000000003', KR='d11e0000-0000-4000-8000-000000000004';
async function run(command,args,options={}) {
  const {allowFailure=false,...rest}=options;
  try {const r=await exec(command,args,{timeout:300000,maxBuffer:16*1024*1024,...rest});process.stdout.write(r.stdout);process.stderr.write(r.stderr);return {code:0};}
  catch(e){process.stdout.write(e.stdout||'');process.stderr.write(e.stderr||'');if(allowFailure)return {code:e.code||1};throw e;}
}
async function json(r,status=200){assert.equal(r.status(),status,await r.text());return r.json();}
async function main(){
  const image=process.env.NEANDER_TEMPLATE_IMAGE,url=process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
  const standalone=process.env.ALINEO_TEST_STANDALONE==='1';
  const password=randomBytes(30).toString('base64url');
  assert.ok((image||standalone)&&url,'Supply the built image and explicitly disposable database');
  assert.equal(process.env.DATABASE_URL,url);
  const origin=new URL(process.env.ALINEO_APP_URL ?? process.env.NEANDER_TEMPLATE_TEST_ORIGIN ?? 'http://127.0.0.1:8080');
  assert.ok(origin.protocol==='http:'&&['127.0.0.1','localhost'].includes(origin.hostname));
  assert.ok(['127.0.0.1','localhost'].includes(new URL(url).hostname));
  const root=resolve('.'),directory=await mkdtemp(join(tmpdir(),'alineo-check-')),runtimes=new Map();
  const db=new pg.Client({connectionString:url});
  await db.connect();
  let browser, fixtures, recoveryDatabase, emptyDatabase;

  async function ready(address) {
    for(let i=0;i<120;i++){try{if((await fetch(address+'/api/health')).ok)return;}catch{}await delay(500);}
    throw Error('Alineo runtime did not become ready');
  }
  async function stop(name) {
    const runtime=runtimes.get(name);
    if(!runtime) return;
    runtimes.delete(name);
    if(runtime.child){
      if(runtime.child.exitCode===null){
        const done=once(runtime.child,'exit');
        runtime.child.kill('SIGTERM');
        await done;
      }
      await runtime.log.close();
    } else {
      await exec('docker',['rm','--force',name],{timeout:30000}).catch(()=>{});
    }
  }
  async function start(connection,address,name='alineo-check-'+randomUUID().slice(0,12),priorityWorkspace='',managedScheduler=false){
    const runtimeUrl=new URL(connection);
    if(!standalone&&process.platform==='darwin') runtimeUrl.hostname='host.docker.internal';
    const environment={
      ...(standalone ? fixtures.environment : fixtures.containerEnvironment),
      DATABASE_URL:runtimeUrl.href, ALINEO_APP_URL:address,
      ALINEO_PRIORITY_INVITATION_WORKSPACES:priorityWorkspace,
    };
    const inheritedEnvironment = { ...process.env };
    const schedulerPreload = join(root, 'scripts', 'fixture-managed-scheduler.cjs');
    if (managedScheduler) {
      for (const key of Object.keys(inheritedEnvironment)) {
        if (key.startsWith('AWS_') || key === 'NODE_OPTIONS') delete inheritedEnvironment[key];
      }
      delete environment.AWS_ACCESS_KEY_ID;
      delete environment.AWS_SECRET_ACCESS_KEY;
      environment.AWS_EC2_METADATA_DISABLED = 'true';
      environment.AWS_CONFIG_FILE = '/dev/null';
      environment.AWS_SHARED_CREDENTIALS_FILE = '/dev/null';
    }
    const port=new URL(address).port||80;
    if(standalone){
      const log=await open(join(directory,name+'.log'),'a',0o600);
      const preload = managedScheduler ? ['--require', schedulerPreload] : [];
      const child=spawn(process.execPath,[...preload,'.next/standalone/server.js'],{
        cwd:root,env:{...inheritedEnvironment,...environment,PORT:String(port),HOSTNAME:'127.0.0.1'},stdio:['ignore',log.fd,log.fd],
      });
      runtimes.set(name,{child,log});
    }else{
      const bundle=join(directory,name+'.env');
      const preload = managedScheduler ? ['--mount', `type=bind,src=${schedulerPreload},dst=/run/secrets/fixture-managed-scheduler.cjs,readonly`] : [];
      if (managedScheduler) environment.NODE_OPTIONS = '--require=/run/secrets/fixture-managed-scheduler.cjs';
      await writeFile(bundle,Object.entries(environment).map(([key,value])=>key+'='+value).join('\n')+'\n',{mode:0o644});
      const network=process.platform==='linux'?['--network','host','--env',`PORT=${port}`]:['--publish',`127.0.0.1:${port}:8080`];
      await exec('docker',['run','--detach','--name',name,'--mount',`type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`,...preload,...network,image],{timeout:60000});
      runtimes.set(name,{});
    }
    try { await ready(address); }
    catch (error) {
      if (standalone) console.error(await (await import('node:fs/promises')).readFile(join(directory,name+'.log'),'utf8'));
      throw error;
    }
    return name;
  }
  const contexts=[];
  async function apiClient(address=origin.origin){const c=await request.newContext({baseURL:address,extraHTTPHeaders:{origin:address,'x-forwarded-for':`2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::1`}});contexts.push(c);return c;}
  async function login(role){const c=await apiClient();await json(await c.post('/api/auth/sign-in/email',{data:{email:role+'@alineo.test',password}}));return c;}
  try{
    fixtures=await startNativeFixtures();
    for (const [role,name] of Object.entries({admin:'Alex Morgan',manager:'Jordan Lee',member:'Casey Rivera',inactive:'Riley Brooks'})) {
      const email = role+'@alineo.test';
      const identity = await createFixtureIdentity(email,password,name);
      const fixture = await db.query('UPDATE "user" SET managed_uid=$1 WHERE id=$2 AND email=$3', [identity.uid, 'alineo-demo-'+role, email]);
      assert.equal(fixture.rowCount, 1, 'The seeded fixture has an explicitly bound managed identity');
    }
    if(!standalone) await run('pnpm',['exec','playwright','install',...(process.platform==='linux'?['--with-deps']:[]),'chromium']);
    browser=await chromium.launch();
    emptyDatabase='alineo_empty_'+randomUUID().replaceAll('-','');
    await db.query(`CREATE DATABASE "${emptyDatabase}"`);
    const emptyUrl=new URL(url);emptyUrl.pathname='/'+emptyDatabase;
    const emptyOrigin=new URL(origin);emptyOrigin.port=String(Number(origin.port||80)+2);
    await run('pnpm',['db:migrate'],{env:{...process.env,DATABASE_URL:emptyUrl.href}});
    await start(emptyUrl.href,emptyOrigin.origin);
    const emptyDb=new pg.Client({connectionString:emptyUrl.href});
    await emptyDb.connect();
    try { await verifyFirstUse({browser,origin:emptyOrigin.origin,db:emptyDb,fixtures}); }
    finally { await emptyDb.end(); }

    const name=await start(url,origin.origin);
    const before=(await db.query('SELECT id,title,version FROM objectives ORDER BY id')).rows, hashes=(await db.query('SELECT id,password FROM account ORDER BY id')).rows;
    assert.equal(before.length,3);assert.equal((await db.query('SELECT count(*)::int AS n FROM key_results')).rows[0].n,5);
    await run('pnpm',['db:seed']);assert.deepEqual((await db.query('SELECT id,title,version FROM objectives ORDER BY id')).rows,before);assert.deepEqual((await db.query('SELECT id,password FROM account ORDER BY id')).rows,hashes);
    const roles=new Map();for(const role of ['admin','manager','member','inactive']){const c=await login(role);roles.set(role,c);assert.equal((await c.get('/api/workspace')).status(),role==='inactive'?403:200);assert.equal((await c.get('/api/exports/backup')).status(),role==='admin'?200:403);}
    const admin=roles.get('admin'),member=roles.get('member'),anonymous=await apiClient();assert.equal((await anonymous.get('/api/workspace')).status(),401);
    const m=await json(await member.get('/api/workspace')),restricted=m.cycles.flatMap(c=>c.objectives).find(o=>o.id===PRIVATE);assert.ok(restricted&&!restricted.canEdit);assert.ok(restricted.keyResults.find(k=>k.id===KR).canCheckIn);
    assert.equal((await admin.post('/api/teams',{headers:{origin:'https://other.apps.neander.ai','content-type':'text/plain'},data:JSON.stringify({name:'Blocked cross-site team'})})).status(),403);
    assert.equal((await admin.post('/api/teams',{headers:{origin:''},data:{name:'Missing origin team'}})).status(),403);
    assert.equal((await anonymous.post('/api/recovery-link',{data:{email:'different-user@alineo.test'}})).status(),200,'Password recovery does not reveal account existence');
    assert.equal((await anonymous.post('/api/auth/sign-in/email',{data:{email:'admin@alineo.test',password:'Demo1234!'}})).status(),401,'Legacy passwords cannot authorize managed sessions');
    const stranger=await apiClient(),outsiderPassword=randomBytes(24).toString('base64url');
    const outsiderEmail=`independent-${randomUUID()}@alineo.test`;
    await createFixtureIdentity(outsiderEmail,outsiderPassword,'Independent Template User');
    await json(await stranger.post('/api/auth/sign-in/email',{data:{email:outsiderEmail,password:outsiderPassword}}));
    await json(await stranger.post('/api/workspaces',{data:{name:'Independent Template Workspace',first:true}}));
    const own=await json(await stranger.get('/api/workspace'));assert.notEqual(own.company.id,COMPANY);assert.equal(own.company.role,'admin');assert.ok(!own.cycles.flatMap(c=>c.objectives).some(o=>o.id===ROOT));
    assert.equal((await stranger.patch('/api/objectives/'+ROOT,{data:{title:'Unauthorized edit',version:1}})).status(),404);
    const context=await browser.newContext({viewport:{width:1500,height:1000}}),page=await context.newPage();page.setDefaultTimeout(20000);
    await signInToDemoHome(page, origin.origin, password);
    const capture=process.env.ALINEO_CAPTURE_DIRECTORY;if(capture){await mkdir(join(capture,'screenshots'),{recursive:true});await page.screenshot({animations:'disabled',path:join(capture,'thumbnail.png')});if(process.env.ALINEO_CAPTURE_HERO)await page.screenshot({animations:'disabled',path:join(root,'public/okrhome.png')});}
    for(const [path,heading,file] of [['goals','Goals','goals'],['team','Team','people'],['activity','Activity','activity']]){await page.goto(origin.origin+'/dashboard/'+path);await page.getByRole('heading',{name:heading,exact:true}).waitFor();if(path==='team')await page.getByRole('row').filter({hasText:'admin@alineo.test'}).waitFor();if(path==='goals'){await page.getByRole('button',{name:'List view',exact:true}).click();await page.getByRole('tab',{name:/^all goals$/i}).click();await page.getByText('Ship a clearer setup flow',{exact:true}).first().waitFor();}if(capture)await page.screenshot({animations:'disabled',path:join(capture,'screenshots',file+'.png')});}
    await page.setViewportSize({width:390,height:844});await page.goto(origin.origin+'/dashboard');await page.getByRole('heading',{name:'Home',exact:true}).waitFor();
    assert.equal(await page.getByRole('table',{name:'Average progress by cycle',exact:true}).count(),1,'Chart data remains available to assistive technology');
    const mobileLayout=await page.evaluate(()=>({width:window.innerWidth,scrollWidth:document.documentElement.scrollWidth,overflow:[...document.querySelectorAll('body *')].map(e=>({tag:e.tagName,classes:e.getAttribute('class'),right:e.getBoundingClientRect().right,width:e.getBoundingClientRect().width})).filter(e=>e.right>window.innerWidth+1).slice(-20)}));
    assert.ok(mobileLayout.scrollWidth<=mobileLayout.width+1,'Mobile dashboard has no horizontal page overflow: '+JSON.stringify(mobileLayout));
    await verifyCoreQuality({ page, origin: origin.origin, admin, member, workspace: await json(await admin.get('/api/workspace')) });
    const heldPage=await context.newPage();await heldPage.setViewportSize({width:1440,height:900});await verifyLateAnswers({page:heldPage,origin:origin.origin});await heldPage.close();
    const motionPage=await context.newPage();await verifyClosingMotion({page:motionPage,origin:origin.origin});await motionPage.close();
    const themePage=await context.newPage();await verifyTheme({page:themePage,origin:origin.origin});await themePage.close();

    const workspace=await json(await admin.get('/api/workspace')),goal=workspace.cycles.flatMap(c=>c.objectives).find(o=>o.id===ROOT),edited='Template edit '+randomUUID().slice(0,8);
    await json(await admin.patch('/api/objectives/'+ROOT,{data:{title:edited,version:goal.version}}));await run('pnpm',['db:seed']);await stop(name);await start(url,origin.origin,name);assert.equal((await json(await admin.get('/api/workspace'))).cycles.flatMap(c=>c.objectives).find(o=>o.id===ROOT).title,edited);
    await run(process.execPath,['--experimental-strip-types','--experimental-transform-types','--import','./scripts/register-loader.mjs','scripts/archive-restore.check.mts']);
    for(const script of ['test-goal-restore-live.mjs','test-req2-live.mjs','test-req3-status.mjs'])await run(process.execPath,['scripts/'+script,origin.origin]);
    await verifyWorkflows({ browser, origin: origin.origin, admin, manager: roles.get('manager'), member, stranger, login, db, anonymous, inactive: roles.get('inactive') });
    await context.close();

    // The pre-linked fixture keeps its profile ID after sign-in and reseed.
    assert.equal((await db.query('SELECT id FROM "user" WHERE managed_uid=$1',[(await fixtureAuth().getUserByEmail('member@alineo.test')).uid])).rows[0].id,'alineo-demo-member');
    const backup=await json(await admin.get('/api/exports/backup'));assert.equal(backup.company.id,COMPANY);
    recoveryDatabase='alineo_recovery_'+randomUUID().replaceAll('-','');await db.query(`CREATE DATABASE "${recoveryDatabase}"`);const recoveryUrl=new URL(url);recoveryUrl.pathname='/'+recoveryDatabase;const recoveryOrigin=new URL(origin);recoveryOrigin.port=String(Number(origin.port||80)+1);
    await verifyRecovery({backup,directory,sourceRoot:root,databaseUrl:recoveryUrl.href,origin:recoveryOrigin.origin,request,start,run,password,fixtures});
    await run(process.execPath,['--experimental-transform-types','--test','tests/invitation-membership.test.mjs'],{
      env:{...process.env,ALINEO_INVITATION_TEST_DATABASE_URL:url,ALINEO_INVITATION_RESTORE_DATABASE_URL:recoveryUrl.href},
    });
    await verifyEmailQuality({
      browser, origin:origin.origin, db, fixtures, admin, member, manager:roles.get('manager'), stranger,
      restart:async(priorityWorkspace)=>{await stop(name);await start(url,origin.origin,name,priorityWorkspace);},
    });
    await stop(name);
    await start(url, origin.origin, name, '', true);
    const peer = await apiClient();
    const peerEmail = `scheduler-${randomUUID()}@alineo.test`;
    await createFixtureIdentity(peerEmail, outsiderPassword, 'Scheduler Test Admin');
    await json(await peer.post('/api/auth/sign-in/email', { data: { email: peerEmail, password: outsiderPassword } }));
    await json(await peer.post('/api/workspaces', { data: { name: 'Scheduler Test Workspace', first: true } }));

    const existingSchedules = new Set(fixtures.schedules.keys());
    const schedule = client => client.post('/api/reminders/sweep', { data: { scheduleSweep: true } });
    const workspaceCalls = () => fixtures.managedScheduleRequests.filter(call => call.name.includes('/alineo-sweep-'));
    const simultaneous = await Promise.all([schedule(admin), schedule(admin)]);
    for (const response of simultaneous) {
      assert.ok([200, 409].includes(response.status()), await response.text());
    }
    const accepted = simultaneous.find(response => response.ok());
    assert.ok(accepted, 'One concurrent request accepts the workspace schedule');
    const scheduled = await json(accepted);
    assert.deepEqual(await json(await schedule(admin)), scheduled, 'A retry returns the accepted schedule');
    assert.equal(workspaceCalls().length, 1, 'Concurrent requests and a retry share one provider call');
    assert.equal(scheduled.status, 'scheduled');
    const createdSchedules = [...fixtures.schedules.keys()].filter(path => path.includes('/alineo-sweep-') && !existingSchedules.has(path));
    assert.equal(createdSchedules.length, 1, 'The built runtime creates one new workspace schedule');
    const [schedulePath] = createdSchedules;
    assert.ok(fixtures.managedSchedules.has(schedulePath), 'The workspace request uses the preloaded Scheduler client');
    const workspaceSchedule = fixtures.schedules.get(schedulePath);
    assert.equal(workspaceSchedule.ActionAfterCompletion, 'DELETE');
    assert.equal(workspaceSchedule.ScheduleExpression, `at(${scheduled.at.slice(0, 19)})`);
    assert.equal(JSON.parse(workspaceSchedule.Target.Input).company, COMPANY);
    console.log('PASS built runtime schedules one workspace sweep through the managed Scheduler preload without AWS credentials');

    // Fill all but one slot with synthetic attempts, including failures, on the disposable database.
    const expiringAttemptCompany = randomUUID();
    await db.query(`
      INSERT INTO reminder_schedule_attempts (company_id, scheduled_for, status)
      SELECT CASE WHEN slot = 1 THEN $1::uuid ELSE gen_random_uuid() END,
        statement_timestamp() + interval '2 minutes', 'failed'
      FROM generate_series(1, 8) AS slots(slot)
    `, [expiringAttemptCompany]);
    const competitors = await Promise.all([stranger, peer].map(async client => {
      const { company } = await json(await client.get('/api/workspace'));
      assert.equal(company.role, 'admin');
      return { client, companyId: company.id };
    }));
    assert.equal(new Set([COMPANY, ...competitors.map(({ companyId }) => companyId)]).size, 3,
      'The accepted schedule and both competing sessions belong to distinct workspaces');
    const competing = await Promise.all(competitors.map(async competitor => ({
      ...competitor, response: await schedule(competitor.client),
    })));
    assert.deepEqual(competing.map(({ response }) => response.status()).sort(), [200, 429]);
    const winner = competing.find(({ response }) => response.status() === 200);
    const limited = competing.find(({ response }) => response.status() === 429);
    assert.equal(limited.response.headers()['retry-after'], '60');
    assert.equal(workspaceCalls().length, 2, 'Only one workspace receives the remaining slot');
    assert.equal(workspaceCalls()[1].company, winner.companyId);
    assert.equal((await schedule(limited.client)).status(), 429);
    assert.deepEqual(await json(await schedule(admin)), scheduled, 'Accepted schedules can be retrieved while the shared budget is full');
    assert.equal(workspaceCalls().length, 2);

    const operatorCalls = fixtures.managedScheduleRequests.length;
    const operator = await enableFixtureSchedule(origin.origin);
    assert.equal(operator.status, 200, await operator.text());
    assert.ok(fixtures.managedScheduleRequests.slice(operatorCalls).some(call => call.name.includes('/alineo-cadence-')));
    console.log('PASS workspace scheduling shares one rolling budget across workspaces and leaves daily operator scheduling available');

    const expired = await db.query(`
      UPDATE reminder_schedule_attempts
      SET attempted_at = statement_timestamp() - interval '2 minutes'
      WHERE company_id = $1
    `, [expiringAttemptCompany]);
    assert.equal(expired.rowCount, 1, 'Exactly one synthetic attempt ages out');
    const reopened = await json(await schedule(limited.client), 200);
    assert.equal(reopened.status, 'scheduled');
    assert.equal(workspaceCalls().length, 3, 'The reopened slot allows exactly one more provider call');
    assert.equal(workspaceCalls()[2].company, limited.companyId);
    console.log('PASS workspace scheduling resumes after one attempt leaves the rolling window');
    console.log('PASS Alineo built runtime: '+(standalone?'standalone test process':'production image')+'; native provider fixtures, seeded/restart persistence, archive, notifications and recovery.');
  }finally{
    await browser?.close();
    for(const client of contexts) await client.dispose();
    for(const name of [...runtimes.keys()]) await stop(name);
    for(const name of [emptyDatabase,recoveryDatabase].filter(Boolean)) await db.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await fixtures?.close();
    await db.end();
    await rm(directory,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
