import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { apiRequest, errorTitle, LONG_LIMIT_MS, requestJson, savedMessage, UNCONFIRMED } from '../lib/api-request.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const untilAborted = (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

test('a save that is never answered ends as unconfirmed, not as refused', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = (_url, { signal }) => untilAborted(signal);
  const pending = apiRequest('/api/teams', 'POST', { name: 'Team' });
  t.mock.timers.tick(20_000);
  const result = await pending;
  assert.deepEqual([result.ok, result.status, result.data.error], [false, 0, UNCONFIRMED]);
  assert.equal(errorTitle(UNCONFIRMED, 'Goal not saved'), 'Not confirmed');
  assert.equal(errorTitle('Enter a title.', 'Goal not saved'), 'Goal not saved');
});

test('an answer that stops halfway is unconfirmed too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = async (_url, { signal }) => ({ ok: true, status: 200, json: () => untilAborted(signal) });
  const pending = apiRequest('/api/teams', 'POST', { name: 'Team' });
  await Promise.resolve();
  t.mock.timers.tick(20_000);
  assert.equal((await pending).status, 0);
});

test('a dropped connection settles, and reading does not claim a save', async () => {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  assert.equal((await apiRequest('/api/teams', 'POST', {})).data.error, UNCONFIRMED);
  assert.match((await requestJson('/api/teams', 'GET')).data.error, /did not answer/);
  assert.notEqual((await apiRequest('/api/teams', 'GET')).data.error, UNCONFIRMED);
});

test('a refusal keeps its own message, and a failed refresh still says it was saved', async () => {
  globalThis.fetch = async () => Response.json({ error: 'Team name is taken.' }, { status: 409 });
  assert.deepEqual(await apiRequest('/api/teams', 'POST', {}), { ok: false, status: 409, data: { error: 'Team name is taken.' } });
  assert.equal(savedMessage('Team created.', true), 'Team created.');
  assert.match(savedMessage('Team created.', false), /^Team created\. We could not refresh/);
});

test('a long job gets minutes to answer, and still ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = (_url, { signal }) => untilAborted(signal);
  let settled = false;
  const pending = apiRequest('/api/imports/employees', 'POST', {}, LONG_LIMIT_MS).finally(() => { settled = true; });
  t.mock.timers.tick(5 * 60_000);
  await new Promise(setImmediate);
  assert.equal(settled, false);
  t.mock.timers.tick(LONG_LIMIT_MS);
  assert.equal((await pending).data.error, UNCONFIRMED);
});
