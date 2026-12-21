import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';

const modules = {
  'next/server': 'export const NextResponse = Response;',
  '@/server/api-utils': `
    export const contextOr401 = async () => ({ role: 'admin', companyId: 'workspace-a' });
    export const isResponse = value => value instanceof Response;
    export const errorResponse = (error, status) => Response.json({ error }, { status });
    export const readJson = request => request.json().catch(() => null);
  `,
  '@/server/reminders': `
    export const runReminderSweep = async companyId => ({
      companies: companyId === null ? ['workspace-a', 'workspace-b'] : [companyId],
    });
  `,
  '@aws-sdk/client-scheduler': `
    export const commands = [];
    export class CreateScheduleCommand {}
    export class UpdateScheduleCommand {}
    export class SchedulerClient {
      async send(command) {
        commands.push(command.constructor.name);
        if (command instanceof CreateScheduleCommand && commands.length > 1) {
          throw Object.assign(new Error(), { name: 'ConflictException' });
        }
      }
      destroy() {}
    }
  `,
  './provider-fixture': 'export const fixtureAwsEndpoint = () => undefined;',
  './reminder-schedule-budget': `
    export function reserveWorkspaceSchedule() { throw new Error('Operator and manual sweeps do not use the workspace schedule budget'); }
    export function finishWorkspaceSchedule() { throw new Error('Unexpected workspace schedule'); }
  `,
};

test('only deployment operators can write the shared schedule and manual runs stay in the active workspace', async () => {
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
  const [{ POST }, { scheduleToken, sweepToken }, { commands }] = await Promise.all([
    import('../app/api/reminders/sweep/route.ts'),
    import('../server/reminder-scheduling.ts'),
    import('@aws-sdk/client-scheduler'),
  ]).finally(() => hooks.deregister());

  const origin = 'https://alineo.example.test';
  Object.assign(process.env, {
    ALINEO_APP_URL: origin,
    ALINEO_SWEEP_KEY: randomUUID(),
    AWS_REGION: 'us-east-1',
    AWS_SCHEDULER_GROUP: 'fixture',
    AWS_SCHEDULER_EXECUTION_ROLE_ARN: 'fixture-role',
    ALINEO_SWEEP_FUNCTION_ARN: 'fixture-function',
  });
  const post = (body, token) => POST(new Request(origin + '/api/reminders/sweep', {
    method: 'POST',
    headers: { origin, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));

  const enable = { enableDaily: true };
  assert.equal((await post(enable)).status, 403);
  assert.deepEqual(commands, []);

  assert.equal((await post(enable, scheduleToken())).status, 200);
  assert.equal((await post(enable)).status, 403);
  assert.deepEqual(commands, ['CreateScheduleCommand']);
  assert.equal((await post(enable, scheduleToken())).status, 200);

  const scheduled = await post(enable, sweepToken());
  assert.deepEqual(await scheduled.json(), { companies: ['workspace-a', 'workspace-b'] });
  assert.deepEqual(commands, ['CreateScheduleCommand', 'CreateScheduleCommand', 'UpdateScheduleCommand']);
  const manual = await post({});
  assert.equal(manual.status, 200);
  assert.deepEqual(await manual.json(), { companies: ['workspace-a'] });
});
