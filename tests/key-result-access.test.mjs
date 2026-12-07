import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import '../scripts/register-loader.mjs';

const { canAssignKeyResultUsers, canEditObjective, canManagePrivacy, canViewObjective, viewerFromChart } =
  await import('../server/org-access.ts');

test('only goal privacy managers can give excluded members access through key result assignments', () => {
  const chart = new Map(['owner', 'editor', 'excluded', 'assignee'].map((userId) => [
    userId, { userId, role: 'member', managerId: null, teamIds: [], isActive: true },
  ]));
  const editor = viewerFromChart(chart, 'editor');
  const owner = viewerFromChart(chart, 'owner');
  const excluded = viewerFromChart(chart, 'excluded');
  const facts = {
    chart,
    accessUserIds: new Set(['editor']),
    editorIds: new Set(['editor']),
    keyResultAssigneeIds: new Set(['assignee']),
    ownerManagerId: null,
  };

  for (const visibility of ['restricted', 'team']) {
    const goal = { visibility, teamId: 'team', ownerId: 'owner', createdBy: 'owner' };
    assert.equal(canEditObjective(goal, editor, facts), true);
    assert.equal(canManagePrivacy(goal, editor, facts), false);
    assert.equal(canViewObjective(goal, excluded, facts), false);
    for (const assignment of [{ ownerId: 'excluded' }, { editorIds: ['excluded'] }]) {
      assert.equal(canAssignKeyResultUsers(goal, editor, facts, assignment), false);
      assert.equal(canAssignKeyResultUsers(goal, owner, facts, assignment), true);
    }
    assert.equal(canAssignKeyResultUsers(goal, editor, facts, { ownerId: 'owner', editorIds: ['assignee'] }), true);
  }
});

test('key result creation and update both require assignment authorization', () => {
  const create = readFileSync(new URL('../app/api/key-results/route.ts', import.meta.url), 'utf8');
  const update = readFileSync(new URL('../app/api/key-results/[id]/route.ts', import.meta.url), 'utf8');
  assert.match(create, /if \(!canAssignKeyResultUsers\(row\.objective, viewer, facts, \{ ownerId, editorIds: input\.editorIds \}\)\) \{\s*throw new InputError\([^\n]+, 403\)/);
  assert.match(update, /if \(!canAssignKeyResultUsers\(objective, viewer, facts, input\)\) \{\s*throw new InputError\([^\n]+, 403\)/);
});
