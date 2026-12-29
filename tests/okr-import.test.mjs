import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, before, beforeEach, test } from 'node:test';

const origin = 'https://workspace.example.test';
const maxRequestBytes = 1_000_000;
const maxRows = 200;
const maxWrites = 250;
const serverRoot = new URL('../server/', import.meta.url);
const mocks = new Set(['db', 'identity-provider', 'notifications', 'okr-mutations', 'people', 'request-context']);

export class IdentityError extends Error {}
export const getRequestContext = async () => ({
  companyId: 'company', role: 'admin', isActive: true, session: { user: { id: 'admin' } },
});

const activity = [];
const fixtures = new Map();
let nextId;

export function getDb() {
  activity.push('database access');
  return {
    select() {
      activity.push('lookup');
      return { from(table) {
        const query = { innerJoin: () => query, where: async () => fixtures.get(table) };
        return query;
      } };
    },
    async transaction(run) {
      activity.push('transaction');
      return run({ insert(table) {
        activity.push(table === objectives ? 'objective insert' : 'key result insert');
        return { values: () => ({ returning: async () => [{ id: String(++nextId) }] }) };
      } });
    },
  };
}

export async function refreshObjectiveProgress() { activity.push('refresh'); }
export async function recordAudit() { activity.push('audit'); }
export async function notifyNewOwners() { activity.push('notifications'); return []; }
export async function deliverNotificationEmails() { activity.push('email'); }

let companyMemberships, objectives, okrCycles, teams, OKR_CSV_HEADERS, POST;
const previousOrigin = process.env.ALINEO_APP_URL;

before(async () => {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return nextResolve('next/server.js', context);
      if (specifier.startsWith('@/server/') || (context.parentURL?.startsWith(serverRoot.href) && specifier.startsWith('./'))) {
        const name = specifier.split('/').at(-1);
        if (mocks.has(name)) return { url: import.meta.url, shortCircuit: true };
        return nextResolve(new URL(`${name}.ts`, serverRoot).href, context);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    ({ companyMemberships, objectives, okrCycles, teams } = await import('../server/schema.ts'));
    ({ OKR_CSV_HEADERS } = await import('../server/okr-import.ts'));
    ({ POST } = await import('../app/api/imports/okrs/route.ts'));
  } finally {
    hooks.deregister();
  }
  process.env.ALINEO_APP_URL = origin;
});

after(() => {
  if (previousOrigin === undefined) delete process.env.ALINEO_APP_URL;
  else process.env.ALINEO_APP_URL = previousOrigin;
});

beforeEach(() => {
  activity.length = 0;
  nextId = 0;
  fixtures.set(okrCycles, [{ id: 'cycle', name: 'Q1', status: 'open' }]);
  fixtures.set(teams, []);
  fixtures.set(companyMemberships, [{ userId: 'owner', email: 'owner@example.test' }]);
  fixtures.set(objectives, []);
});

function csvFixture(rows, groups) {
  return [OKR_CSV_HEADERS.join(','), ...Array.from({ length: rows }, (_, index) => [
    'Q1', `Goal ${index % groups}`, '"Fictional\nquarter plan"', 'company', '', 'owner@example.test', '', 'company', '',
    `Milestone ${index}`, 'numeric', 'increasing', 0, 10, 2, 'units',
  ].join(','))].join('\r\n') + '\r\n';
}

function sizedJson(csv, dryRun, targetBytes) {
  const json = JSON.stringify({ csv, dryRun, padding: '' });
  const remaining = targetBytes - Buffer.byteLength(json);
  return Buffer.from(json.slice(0, -2) + 'é'.repeat(Math.floor(remaining / 2)) + 'x'.repeat(remaining % 2) + '"}');
}

function request(body, contentLength) {
  const headers = { origin, 'content-type': 'application/json' };
  if (contentLength !== undefined) headers['content-length'] = contentLength;
  return new Request(`${origin}/api/imports/okrs`, { method: 'POST', body, headers, duplex: 'half' });
}

for (const dryRun of [true, false]) {
  const mode = dryRun ? 'preview' : 'commit';

  test(`OKR ${mode} stops reading above the request byte limit`, async () => {
    const bytes = sizedJson(csvFixture(1, 1), dryRun, maxRequestBytes + 1);
    let reads = 0;
    let cancelled = false;
    const body = new ReadableStream({
      pull(controller) {
        assert.ok(reads < 2, 'A request over the byte limit must stop before the next chunk');
        controller.enqueue(reads++ === 0 ? bytes.subarray(0, maxRequestBytes) : bytes.subarray(maxRequestBytes));
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const response = await POST(request(body, dryRun ? undefined : '10'));
    assert.equal(response.status, 413);
    assert.match((await response.json()).error, /1 MB/);
    assert.equal(reads, 2);
    assert.equal(cancelled, true);
    assert.deepEqual(activity, []);
  });

  test(`OKR ${mode} rejects too many CSV records before import work`, async () => {
    const response = await POST(request(JSON.stringify({ csv: csvFixture(maxRows + 1, 1), dryRun })));
    assert.equal(response.status, 413);
    assert.match((await response.json()).error, /CSV rows/);
    assert.deepEqual(activity, []);
  });

  test(`OKR ${mode} rejects too many planned writes within the CSV record limit`, async () => {
    const response = await POST(request(JSON.stringify({ csv: csvFixture(maxRows, maxWrites - maxRows + 1), dryRun })));
    assert.equal(response.status, 413);
    assert.match((await response.json()).error, /objectives and key results combined/);
    assert.deepEqual(activity, []);
  });

  test(`OKR ${mode} succeeds at the request, record, and write limits`, async () => {
    const goals = maxWrites - maxRows;
    const bytes = sizedJson(csvFixture(maxRows, goals), dryRun, maxRequestBytes);
    const split = bytes.indexOf(Buffer.from('é')) + 1;
    const body = new ReadableStream({ start(controller) {
      controller.enqueue(bytes.subarray(0, split));
      controller.enqueue(bytes.subarray(split));
      controller.close();
    } });
    const response = await POST(request(body));
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.committed, !dryRun);
    assert.equal(result.plannedObjectives, goals);
    assert.equal(result.plannedKeyResults, maxRows);
    assert.deepEqual(result.errors, []);
    if (dryRun) {
      assert.deepEqual(activity, ['database access', 'lookup', 'lookup', 'lookup', 'lookup']);
    } else {
      assert.equal(activity.filter((entry) => entry === 'objective insert').length, goals);
      assert.equal(activity.filter((entry) => entry === 'key result insert').length, maxRows);
      assert.equal(activity.filter((entry) => entry === 'transaction').length, 1);
      assert.equal(activity.at(-1), 'email');
    }
  });
}

test('OKR import still returns 400 for malformed JSON or CSV', async () => {
  for (const body of ['{', JSON.stringify({ csv: `${OKR_CSV_HEADERS.join(',')}\n"unfinished` })]) {
    assert.equal((await POST(request(body))).status, 400);
    assert.deepEqual(activity, []);
  }
});
