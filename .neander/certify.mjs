import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const origin = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
const inbox = process.env.NEANDER_CERTIFICATION_INBOX;
const mailToken = process.env.NEANDER_CERTIFICATION_MAIL_TOKEN;
const scheduleToken = process.env.NEANDER_CERTIFICATION_ALINEO_SCHEDULE_TOKEN;
assert.equal(origin.href, `${origin.origin}/`);
assert.equal(origin.protocol, 'https:');
assert.ok(inbox && mailToken, 'Require the disposable staging inbox');
assert.match(scheduleToken ?? '', /^[a-f0-9]{64}$/, 'Require the staging scheduling token');

let cookie;
async function app(path, { status = 200, method = 'GET', body, headers = {}, anonymous = false } = {}) {
  const response = await fetch(new URL(path, origin), {
    method, redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: {
      Origin: origin.origin,
      ...(!anonymous && cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status, `${method} ${path}`);
  return response;
}

function session(response) {
  const value = response.headers.getSetCookie().map(part => part.split(';', 1)[0]).join('; ');
  assert.ok(value, 'Sign-in establishes a session');
  return value;
}

async function mailbox(path) {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    headers: { Authorization: `Bearer ${mailToken}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, 'Read the disposable mailbox');
  return response.json();
}

async function waitForMail(subject, link, timeout = 180_000) {
  const inspected = new Set();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const listed of (await mailbox('/messages'))['hydra:member']) {
      if (inspected.has(listed.id) || !subject.test(listed.subject)) continue;
      const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
      const content = [message.text, ...(message.html || [])].join('\n');
      if (message.to.some(item => item.address === inbox) && content.includes(origin.origin + link)) return message.id;
      inspected.add(listed.id);
    }
    await pause(3_000);
  }
  throw new Error('No matching email arrived from this deployment');
}

const ready = await app('/ready');
assert.equal(await ready.text(), '');
assert.equal(ready.headers.has('set-cookie'), false);

const credentials = { email: inbox, password: `Alineo-${randomUUID()}` };
await app('/api/auth/sign-up/email', {
  status: 202, method: 'POST', body: { ...credentials, name: 'Fictional Alineo reviewer' },
});

const deadline = Date.now() + 150_000;
let action;
const inspected = new Set();
while (!action && Date.now() < deadline) {
  for (const listed of (await mailbox('/messages'))['hydra:member']) {
    if (inspected.has(listed.id) || !/verify/i.test(listed.subject)) continue;
    const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
    inspected.add(listed.id);
    if (!message.to.some(item => item.address === inbox)) continue;
    for (const raw of message.text?.match(/https:\/\/[^\s<>]+/g) || []) {
      const link = new URL(raw);
      if (!link.hostname.endsWith('.firebaseapp.com') || link.pathname !== '/__/auth/action') continue;
      if (link.searchParams.get('mode') !== 'verifyEmail' || link.searchParams.get('continueUrl') !== origin.href) continue;
      action = link.searchParams;
      break;
    }
    if (action) break;
  }
  if (!action) await pause(3_000);
}
assert.ok(action?.get('oobCode') && action.get('apiKey'), 'Managed identity delivers a verification link for this app');
const verification = new URL('https://identitytoolkit.googleapis.com/v1/accounts:update');
verification.searchParams.set('key', action.get('apiKey'));
const response = await fetch(verification, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ oobCode: action.get('oobCode'), tenantId: action.get('tenantId') ?? undefined }),
  redirect: 'error', signal: AbortSignal.timeout(20_000),
});
assert.equal(response.status, 200, 'Managed identity accepts the mailbox verification');
cookie = session(await app('/api/auth/sign-in/email', { method: 'POST', body: credentials }));

let companyId;
let goalId;
let messageId;
let notificationId;
try {
  const name = 'Fictional planning team';
  const workspace = await app('/api/workspaces', { method: 'POST', body: { name, first: true } });
  const { company } = await workspace.json();
  cookie += `; ${session(workspace)}`;
  companyId = company.id;
  assert.ok(companyId);
  const stored = await (await app('/api/workspace')).json();
  assert.equal(stored.company.id, companyId);
  assert.equal(stored.company.name, name);
  await app('/api/workspace', { status: 401, anonymous: true });
  const cycle = stored.cycles.find(item => item.status === 'open');
  assert.ok(cycle?.id);

  const title = `Fictional goal ${randomUUID()}`;
  const dueDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const { objective } = await (await app('/api/objectives', {
    status: 201, method: 'POST', body: { cycleId: cycle.id, title, dueDate },
  })).json();
  goalId = objective.id;
  assert.ok(goalId);
  const path = `/dashboard/goals?goal=${goalId}`;
  const notification = async () => {
    const { notifications } = await (await app('/api/notifications')).json();
    return notifications.find(item => item.type === 'overdue_update' && item.linkPath === path);
  };
  assert.equal(await notification(), undefined);
  const enable = { enableDaily: true, runInitialSweep: true };
  await app('/api/reminders/sweep', { status: 403, method: 'POST', body: enable });
  const enabled = await (await app('/api/reminders/sweep', {
    method: 'POST', body: enable, anonymous: true, headers: { Authorization: `Bearer ${scheduleToken}` },
  })).json();
  assert.equal(enabled.status, 'enabled');
  messageId = await waitForMail(new RegExp(title), path, 300_000);
  const delivered = await notification();
  assert.equal(delivered?.emailStatus, 'sent');
  notificationId = delivered.id;
} finally {
  await app('/api/auth/sign-out', { method: 'POST', body: {} });
}

await writeFile(process.argv[2], JSON.stringify({
  auth: { status: 'passed', reference: `workspace-owner:${companyId}` },
  database: { status: 'passed', reference: `goal:${goalId}` },
  email: { status: 'passed', reference: `message:${messageId}` },
  scheduling: { status: 'passed', reference: `scheduled-reminder:${notificationId}` },
  functions: { status: 'passed', reference: `reminder-sweep:${notificationId}` },
}));
