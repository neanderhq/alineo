// Only official Firebase emulation and a controlled AWS protocol inbox are used here.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as reservePort } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const require = createRequire(import.meta.url);
const authAppName = 'alineo-native-fixture';

export function enableFixtureSchedule(origin, { runInitialSweep = false } = {}) {
  const url = new URL('/api/reminders/sweep', origin);
  const scope = 'alineo:reminder-schedule:' + url.origin;
  const token = createHmac('sha256', process.env.ALINEO_SWEEP_KEY).update(scope).digest('hex');
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ enableDaily: true, runInitialSweep }) });
}

async function unusedPort() {
  const server = reservePort().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

function currentFixtureTenant() {
  const { NEANDER_AUTH_PROJECT_ID: projectId, NEANDER_AUTH_TENANT_ID: tenantId, FIREBASE_AUTH_EMULATOR_HOST: host } = process.env;
  assert.ok(projectId?.startsWith('demo-alineo-') && tenantId && /^127\.0\.0\.1:\d+$/.test(host ?? ''), 'Native identity fixtures require an Alineo loopback emulator');
  // Firebase Admin names are process-local. Child legacy regression scripts use their own instance.
  return { projectId, tenantId, host };
}

let admin;
export function fixtureAuth() {
  const { projectId, tenantId } = currentFixtureTenant();
  admin ??= initializeApp({ projectId }, authAppName);
  return getAuth(admin).tenantManager().authForTenant(tenantId);
}

export async function createFixtureIdentity(email, password, displayName) {
  const auth = fixtureAuth();
  try { return await auth.createUser({ email, password, displayName, emailVerified: true }); }
  catch (error) {
    if (error.code !== 'auth/email-already-exists') throw error;
    return auth.getUserByEmail(email);
  }
}

export async function fixtureEmailCode(email, requestType) {
  const { projectId, tenantId, host } = currentFixtureTenant();
  const response = await fetch(`http://${host}/emulator/v1/projects/${projectId}/tenants/${tenantId}/oobCodes`);
  assert.ok(response.ok, 'Auth emulator exposes its disposable inbox');
  const match = (await response.json()).oobCodes.findLast(entry => entry.email === email && entry.requestType === requestType);
  assert.ok(match, 'Native email action reached the disposable inbox');
  return match;
}

export async function enrollFixturePassword(origin, email, password) {
  currentFixtureTenant();
  assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
  const post = (path, body) => fetch(new URL(path, origin), { method:'POST',
    headers:{origin,'content-type':'application/json'}, body:JSON.stringify(body) });
  const requested=await post('/api/auth/request-password-reset',{email});
  assert.equal(requested.status,200);
  const {oobCode}=await fixtureEmailCode(email,'PASSWORD_RESET');
  const completed=await post('/api/auth/reset-password',{token:oobCode,newPassword:password});
  assert.equal(completed.status,200);
}

async function startAWS() {
  const inbox = [];
  const schedules = new Map();
  const failures = { email: false, lostEmailAcknowledgement: false, schedule: false };
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    const send = (status, body) => { response.statusCode = status; response.end(JSON.stringify(body)); };
    if (!request.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')) return send(401,{ message:'Unsigned request' });
    const text = await new Promise(resolve => {
      let data=''; request.on('data',chunk => { data+=chunk; }); request.on('end',() => resolve(data));
    });
    const body = JSON.parse(text || '{}');
    if (request.url === '/v2/email/outbound-emails' && request.method === 'POST') {
      if (failures.email) return send(400,{ message:'Synthetic rejection', __type:'MessageRejected' });
      if (!body.Destination?.ToAddresses?.length || !body.ConfigurationSetName) return send(400,{ message:'Incomplete email' });
      inbox.push(body);
      if (failures.lostEmailAcknowledgement) return response.destroy();
      return send(200,{ MessageId: randomUUID() });
    }
    if (request.url?.startsWith('/schedules/')) {
      if (failures.schedule) return send(403,{ message:'Synthetic scheduler permission denial' });
      const id = request.url.split('?')[0];
      if (request.method === 'POST' && schedules.has(id)) {
        response.setHeader('x-amzn-errortype','ConflictException');
        return send(409,{ message:'Already exists' });
      }
      if (['POST','PUT'].includes(request.method)) {
        schedules.set(id,body);
        return send(200,{ ScheduleArn:'arn:aws:scheduler:ap-south-1:000000000000:schedule/alineo/fixture' });
      }
    }
    return send(404,{message:'Unknown fixture operation'});
  });
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  return { inbox, schedules, failures, port:server.address().port,
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

export async function expireFixtureInvitationCooldown(db, invitationId) {
  const result = await db.query(
    "UPDATE audit_logs SET created_at=statement_timestamp()-interval '2 minutes' WHERE action='invitation_delivery_attempt' AND entity_id=$1",
    [invitationId],
  );
  assert.ok(result.rowCount, "The fixture invitation reserved a delivery attempt");
}

export async function startNativeFixtures() {
  const directory = await mkdtemp(join(tmpdir(), 'alineo-native-'));
  const authPort = await unusedPort(), hubPort = await unusedPort(), loggingPort = await unusedPort();
  const projectId = 'demo-alineo-' + randomUUID().slice(0, 8);
  const path = join(directory,'firebase.json');
  await writeFile(path,JSON.stringify({emulators:{
    auth:{host:'127.0.0.1',port:authPort},hub:{host:'127.0.0.1',port:hubPort},
    logging:{host:'127.0.0.1',port:loggingPort},ui:{enabled:false},singleProjectMode:true,
  }}));
  const child=spawn(process.execPath,[require.resolve('firebase-tools/lib/bin/firebase.js'),'emulators:start','--only','auth','--project',projectId,'--config',path],{
    cwd:directory,env:{...process.env,CI:'true',FIREBASE_CLI_DISABLE_UPDATE_CHECK:'true'},stdio:['ignore','pipe','pipe'],
  });
  let startupOutput='';
  const appendOutput=chunk => { startupOutput=(startupOutput+chunk).slice(-1800); };
  child.stdout.on('data',appendOutput);
  child.stderr.on('data',appendOutput);
  const previous={};
  let aws;
  const close=async () => {
    if (admin) { await deleteApp(admin); admin=undefined; }
    for (const [key,value] of Object.entries(previous)) {
      if (value===undefined) delete process.env[key]; else process.env[key]=value;
    }
    await aws?.close();
    if (child.exitCode===null) { const exited=once(child,'exit'); child.kill('SIGINT'); await exited; }
    await rm(directory,{recursive:true,force:true});
  };
  try {
    const localHost='127.0.0.1:'+authPort;
    let ready=false;
    for (let count=0;count<120;count++) {
      if (child.exitCode!==null) throw new Error('Official Firebase emulator stopped: '+startupOutput);
      try { if ((await fetch(`http://${localHost}/emulator/v1/projects/${projectId}/config`)).ok) { ready=true;break; } } catch {}
      await delay(250);
    }
    assert.ok(ready,'Official Firebase Auth emulator did not start');
    previous.FIREBASE_AUTH_EMULATOR_HOST=process.env.FIREBASE_AUTH_EMULATOR_HOST;
    process.env.FIREBASE_AUTH_EMULATOR_HOST=localHost;
    admin=initializeApp({projectId},authAppName);
    const tenant=await getAuth(admin).tenantManager().createTenant({displayName:'Alineo isolated tests',emailSignInConfig:{enabled:true,passwordRequired:true}});
    aws=await startAWS();
    const environment={
      FIREBASE_AUTH_EMULATOR_HOST:localHost,NEANDER_AUTH_PROJECT_ID:projectId,
      NEANDER_AUTH_TENANT_ID:tenant.tenantId,NEANDER_AUTH_API_KEY:'alineo-test',
      NEANDER_AUTH_DOMAIN:projectId+'.firebaseapp.com',NEANDER_AUTH_PROVIDERS:'email-password',
      ALINEO_TEST_AWS_ENDPOINT:'http://127.0.0.1:'+aws.port,
      AWS_REGION:'ap-south-1', AWS_ACCESS_KEY_ID:'alineo-loopback-fixture',AWS_SECRET_ACCESS_KEY:'synthetic-runtime-fixture-only',
      AWS_SES_CONFIGURATION_SET:'alineo-fixture',NEANDER_EMAIL_FROM:'fixture@alineo.test',
      AWS_SCHEDULER_GROUP:'alineo-fixture',AWS_SCHEDULER_EXECUTION_ROLE_ARN:'arn:aws:iam::000000000000:role/alineo-scheduler-test',
      ALINEO_SWEEP_FUNCTION_ARN:'arn:aws:lambda:ap-south-1:000000000000:function:alineo-fixture',ALINEO_SWEEP_KEY:randomUUID(),
    };
    for (const [key,value] of Object.entries(environment)) {
      if (!(key in previous)) previous[key]=process.env[key];
      process.env[key]=value;
    }
    const host=process.platform==='darwin' ? 'host.docker.internal' : '127.0.0.1';
    const containerEnvironment={
      ...environment,FIREBASE_AUTH_EMULATOR_HOST:host+':'+authPort,ALINEO_TEST_AWS_ENDPOINT:'http://'+host+':'+aws.port,
    };
    async function withFreshTenant(work) {
      const manager=getAuth(admin).tenantManager();
      const fresh=await manager.createTenant({displayName:'Disposable restored workspace',emailSignInConfig:{enabled:true,passwordRequired:true}});
      const before=process.env.NEANDER_AUTH_TENANT_ID;
      process.env.NEANDER_AUTH_TENANT_ID=fresh.tenantId;
      try {
        return await work({ environment:{...environment,NEANDER_AUTH_TENANT_ID:fresh.tenantId},
          containerEnvironment:{...containerEnvironment,NEANDER_AUTH_TENANT_ID:fresh.tenantId} });
      } finally {
        process.env.NEANDER_AUTH_TENANT_ID=before;
        await manager.deleteTenant(fresh.tenantId);
      }
    }
    return { ...aws, close, environment, containerEnvironment, withFreshTenant };
  } catch (error) { await close();throw error; }
}
