import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

let goalQueryFixture;
export async function loadFilteredGoals() {
  return goalQueryFixture;
}

test('OKR CSV retains visible goal data and discloses owner emails according to workspace role', async () => {
  const email = 'member@example.test';
  const otherEmail = 'colleague@example.test';
  const goal = {
    id: 'goal', cycleId: 'cycle', title: 'Improve onboarding', description: 'Make setup clear, fast and reliable',
    level: 'company', teamName: null, ownerId: 'colleague', ownerEmail: otherEmail, dueDate: '2026-06-30',
    visibility: 'company', parentObjectiveId: null,
  };
  const result = { metricType: 'numeric', direction: 'increasing', baseline: '0', target: '10', current: '4', unit: 'teams', progress: '40' };
  const goals = [
    { ...goal, keyResults: [
      { ...result, title: 'Publish the guide', ownerId: 'colleague', ownerEmail: otherEmail },
      { ...result, title: 'Run onboarding sessions', ownerId: 'member', ownerEmail: email },
    ] },
    { ...goal, id: 'own-goal', title: 'Plan the next quarter', ownerId: 'member', ownerEmail: email, keyResults: [], progress: '0' },
    { ...goal, id: 'colleague-goal', title: 'Review onboarding feedback', keyResults: [], progress: '0' },
  ];
  goalQueryFixture = { goals, cycles: [{ id: 'cycle', name: 'Q2' }] };
  const apiUtils = `
    let role = 'member';
    export function setRole(value) { role = value; }
    export const contextOr401 = async () => ({ role, session: { user: { id: 'member' } } });
    export const isResponse = (value) => value instanceof Response;
    export const errorResponse = (message, status) => new Response(message, { status });
  `;
  const stubs = new Map([
    ['drizzle-orm', 'export const eq = undefined;'],
    ['@/server/api-utils', apiUtils],
    ['@/server/objectives', 'export class InputError extends Error {}'],
    ['@/server/report-views', 'export const reportRequestFilters = async () => ({ filters: { cycleId: "cycle" } });'],
    ['@/server/schema', 'export const okrCycles = undefined;'],
  ]);
  const csvUrl = new URL('../server/csv.ts', import.meta.url);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@/server/goal-query') return nextResolve(import.meta.url, context);
      if (stubs.has(specifier)) {
        return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(stubs.get(specifier))}` };
      }
      if (specifier.startsWith('@/server/')) {
        return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context);
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === csvUrl.href) {
        return { shortCircuit: true, format: 'module', source: stripTypeScriptTypes(readFileSync(csvUrl, 'utf8'), { mode: 'transform' }) };
      }
      return nextLoad(url, context);
    },
  });
  try {
    const { GET } = await import('../app/api/exports/okrs/route.ts');
    const { parseCsv } = await import(csvUrl.href);
    const { setRole } = await import('@/server/api-utils');
    for (const role of ['member', 'manager', 'admin']) {
      setRole(role);
      const response = await GET(new Request('https://example.test/api/exports/okrs'));
      assert.equal(response.status, 200);
      const [, ...rows] = parseCsv(await response.text()).map(({ fields }) => fields);
      const visibleOtherEmail = role === 'member' ? '' : otherEmail;
      assert.deepEqual(rows, [
        ['Q2', goal.title, goal.description, 'company', '', visibleOtherEmail, goal.dueDate, 'company', '', 'Publish the guide', 'numeric', 'increasing', '0', '10', '4', 'teams', visibleOtherEmail, '40'],
        ['Q2', goal.title, goal.description, 'company', '', visibleOtherEmail, goal.dueDate, 'company', '', 'Run onboarding sessions', 'numeric', 'increasing', '0', '10', '4', 'teams', email, '40'],
        ['Q2', 'Plan the next quarter', goal.description, 'company', '', email, goal.dueDate, 'company', '', '', '', '', '', '', '', '', '', '0'],
        ['Q2', 'Review onboarding feedback', goal.description, 'company', '', visibleOtherEmail, goal.dueDate, 'company', '', '', '', '', '', '', '', '', '', '0'],
      ], role);
    }
  } finally {
    hooks.deregister();
  }
});
