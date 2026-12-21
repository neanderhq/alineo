import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';

const companyA = '0b8a7c4e-1f2d-4a3b-9c8d-7e6f5a4b3c2d';
const companyB = '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f';

const modules = {
  'next/server': 'export const NextResponse = Response;',
  '@/server/api-utils': `
    export const contextOr401 = async request => request.headers.get('cookie')
      ? { role: 'admin', companyId: '${companyA}' }
      : Response.json({ error: 'Sign in' }, { status: 401 });
    export const isResponse = value => value instanceof Response;
    export const errorResponse = (error, status) => Response.json({ error }, { status });
    export const readJson = request => request.json().catch(() => null);
  `,
  '@/server/reminders': `
    export const runReminderSweep = async companyId => ({
      companies: companyId === null ? ['${companyA}', '${companyB}'] : [companyId],
    });
  `,
  './reminder-schedule-budget': `
    export const attempts = new Map();
    export async function reserveWorkspaceSchedule(companyId, at) {
      const existing = attempts.get(companyId);
      if (existing) return existing;
      attempts.set(companyId, { status: 'pending', at: at.toISOString() });
      return { status: 'reserved' };
    }
    export async function finishWorkspaceSchedule(companyId, at, status) {
      attempts.set(companyId, { status, at: at.toISOString() });
    }
  `,
  '@aws-sdk/client-scheduler': `
    export const sent = [];
    export const scheduler = { failure: null, beforeSend: null };
    export class CreateScheduleCommand { constructor(input) { this.input = input; } }
    export class UpdateScheduleCommand { constructor(input) { this.input = input; } }
    export class SchedulerClient {
      async send(command) {
        await scheduler.beforeSend?.();
        if (scheduler.failure) throw Object.assign(new Error(), { name: scheduler.failure });
        sent.push({ command: command.constructor.name, input: command.input });
      }
      destroy() {}
    }
  `,
  './provider-fixture': 'export const fixtureAwsEndpoint = () => undefined;',
};

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/server/reminder-scheduling') {
      return nextResolve(new URL('../server/reminder-scheduling.ts', import.meta.url).href, context);
    }
    if (Object.hasOwn(modules, specifier)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(modules[specifier]), shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const [{ POST }, scheduling, { sent, scheduler }, { handler }, { attempts }] = await Promise.all([
  import('../app/api/reminders/sweep/route.ts'),
  import('../server/reminder-scheduling.ts'),
  import('@aws-sdk/client-scheduler'),
  import('../lambda/reminder-sweep.mjs'),
  import('./reminder-schedule-budget'),
]).finally(() => hooks.deregister());

const origin = 'https://alineo.example.test';
const environment = {
  ALINEO_APP_URL: origin,
  ALINEO_SWEEP_KEY: randomUUID(),
  AWS_REGION: 'us-east-1',
  AWS_SCHEDULER_GROUP: 'fixture-group',
  AWS_SCHEDULER_EXECUTION_ROLE_ARN: 'fixture-role',
  ALINEO_SWEEP_FUNCTION_ARN: 'fixture-function',
};
Object.assign(process.env, environment);

function post(body, { token, cookie, query = '' } = {}) {
  return POST(new Request(`${origin}/api/reminders/sweep${query}`, {
    method: 'POST',
    headers: { origin, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  }));
}

test('a workspace admin schedules one run for its own workspace through the managed Scheduler', async () => {
  attempts.clear();
  sent.length = 0;
  const response = await post({ scheduleSweep: true }, { cookie: 'session=admin' });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.status, 'scheduled');
  assert.ok(Date.parse(result.at) > Date.now());

  assert.equal(sent.length, 1);
  const [{ command, input }] = sent;
  assert.equal(command, 'CreateScheduleCommand');
  assert.match(input.Name, /^alineo-sweep-[0-9a-f]{20}-[0-9a-f]{12}-\d{12}$/);
  assert.ok(input.Name.length <= 64, 'Scheduler names are at most 64 characters');
  assert.equal(input.GroupName, 'fixture-group');
  assert.equal(input.ScheduleExpression, `at(${result.at.slice(0, 19)})`);
  assert.equal(input.ActionAfterCompletion, 'DELETE');
  assert.equal(input.Target.Arn, 'fixture-function');
  assert.equal(input.Target.RoleArn, 'fixture-role');
  const scheduled = JSON.parse(input.Target.Input);
  assert.deepEqual(scheduled, { token: scheduling.companySweepToken(companyA), company: companyA });
  assert.notEqual(scheduled.token, scheduling.sweepToken(), 'The run is not authorized for every workspace');
  assert.notEqual(scheduled.token, scheduling.companySweepToken(companyB));
});

test('an in-flight workspace reservation prevents a duplicate provider call and a retry reuses the accepted schedule', async (t) => {
  attempts.clear();
  sent.length = 0;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  scheduler.beforeSend = () => {
    scheduler.beforeSend = null;
    started.resolve();
    return release.promise;
  };
  t.after(() => { scheduler.beforeSend = null; });
  const schedule = () => post({ scheduleSweep: true }, { cookie: 'session=admin' });
  const first = schedule();
  await Promise.race([
    started.promise,
    first.then(response => assert.fail(`Expected one provider call before HTTP ${response.status}`)),
  ]);
  try {
    const concurrent = await schedule();
    assert.equal(concurrent.status, 409);
    assert.equal(concurrent.headers.get('retry-after'), '1');
  } finally {
    release.resolve();
  }
  const accepted = await first;
  assert.equal(accepted.status, 200);
  const retry = await schedule();
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), await accepted.json());
  assert.equal(sent.length, 1);
});

test('the scheduled callback sweeps only the workspace its token was issued for', async () => {
  const tokenA = scheduling.companySweepToken(companyA);
  const own = await post({}, { token: tokenA, query: `?company=${companyA}` });
  assert.deepEqual(await own.json(), { companies: [companyA] });

  const other = await post({}, { token: tokenA, query: `?company=${companyB}` });
  assert.equal(other.status, 401, 'A token for one workspace does not open another');
  const unscoped = await post({}, { token: tokenA });
  assert.equal(unscoped.status, 401);

  const daily = await post({}, { token: scheduling.sweepToken() });
  assert.deepEqual(await daily.json(), { companies: [companyA, companyB] });
});

test('admins still cannot write the shared daily schedule', async () => {
  sent.length = 0;
  const response = await post({ enableDaily: true }, { cookie: 'session=admin' });
  assert.equal(response.status, 403);
  assert.deepEqual(sent, []);
  const unauthenticated = await post({ scheduleSweep: true });
  assert.equal(unauthenticated.status, 401);
  assert.deepEqual(sent, []);
});

test('a scheduled run reports provisioning and Scheduler failures', async (t) => {
  t.after(() => { scheduler.failure = null; Object.assign(process.env, environment); });
  scheduler.failure = 'ConflictException';
  attempts.clear();
  assert.equal((await (await post({ scheduleSweep: true }, { cookie: 'session=admin' })).json()).status, 'scheduled');
  attempts.clear();
  scheduler.failure = 'ThrottlingException';
  assert.equal((await post({ scheduleSweep: true }, { cookie: 'session=admin' })).status, 502);
  let retried = false;
  scheduler.beforeSend = () => { retried = true; };
  t.after(() => { scheduler.beforeSend = null; });
  scheduler.failure = null;
  assert.equal((await post({ scheduleSweep: true }, { cookie: 'session=admin' })).status, 502);
  assert.equal(retried, false, 'A retry of a failed reservation must not call Scheduler again');
  delete process.env.AWS_SCHEDULER_GROUP;
  assert.equal((await post({ scheduleSweep: true }, { cookie: 'session=admin' })).status, 503);
});

test('the reminder function forwards only a well-formed workspace', async (t) => {
  const token = 'a'.repeat(64);
  process.env.ALINEO_SWEEP_URL = `${origin}/api/reminders/sweep`;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), authorization: init.headers.Authorization });
    return new Response('{}', { status: 200 });
  });

  assert.deepEqual(await handler({ token }), { status: 'completed' });
  assert.deepEqual(await handler({ token, company: companyA }), { status: 'completed' });
  assert.deepEqual(calls, [
    { url: `${origin}/api/reminders/sweep`, authorization: `Bearer ${token}` },
    { url: `${origin}/api/reminders/sweep?company=${companyA}`, authorization: `Bearer ${token}` },
  ]);
  await assert.rejects(handler({ token, company: '../admin' }), /Invalid Alineo reminder invocation/);
  await assert.rejects(handler({ token, company: 7 }), /Invalid Alineo reminder invocation/);
  assert.equal(calls.length, 2);
});

test('the daily schedule is kept enabled after startup without blocking it', async (t) => {
  t.after(() => { scheduler.failure = null; Object.assign(process.env, environment); });
  const pauses = [];
  const pause = async ms => {
    pauses.push(ms);
    if (pauses.length === 2) scheduler.failure = null;
  };
  sent.length = 0;
  scheduler.failure = 'ServiceUnavailableException';
  assert.equal(await scheduling.keepDailySweepEnabled(5, pause), 'enabled');
  assert.deepEqual(pauses, [5_000, 10_000]);
  assert.deepEqual(sent.map(item => item.input.Name.startsWith('alineo-cadence-')), [true]);

  delete process.env.AWS_SCHEDULER_GROUP;
  pauses.length = 0;
  assert.equal(await scheduling.keepDailySweepEnabled(5, pause), 'unavailable');
  assert.deepEqual(pauses, [], 'An unprovisioned Scheduler is not retried until the next start');

  Object.assign(process.env, environment);
  scheduler.failure = 'ServiceUnavailableException';
  assert.equal(await scheduling.keepDailySweepEnabled(3, async () => {}), 'failed');
});
