// Preload only in the production test. Patch the same Node-resolved SDK as the managed runtime.
const { createRequire } = require('node:module');
const { SchedulerClient, ConflictException } = createRequire(process.argv[1])('@aws-sdk/client-scheduler');

const endpoint = new URL(process.env.ALINEO_TEST_AWS_ENDPOINT);
if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'host.docker.internal'].includes(endpoint.hostname)) {
  throw new Error('Managed Scheduler fixture requires a local endpoint');
}

SchedulerClient.prototype.send = async function (command, { abortSignal } = {}) {
  const method = { CreateScheduleCommand: 'POST', UpdateScheduleCommand: 'PUT' }[command.constructor.name];
  const { Name, ...schedule } = command.input;
  if (!method) throw new Error('Unexpected managed Scheduler fixture command');
  const url = new URL('/managed-scheduler/schedules/' + encodeURIComponent(Name), endpoint);
  const response = await fetch(url, {
    method, signal: abortSignal, redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(schedule),
  });
  if (response.status === 409) throw new ConflictException({ $metadata: { httpStatusCode: 409 } });
  if (!response.ok) throw new Error('Managed Scheduler fixture returned ' + response.status);
  return response.json();
};
