import assert from 'node:assert/strict';
import test from 'node:test';
import '../scripts/register-loader.mjs';

const { canAssignKeyResultUsers, canEditObjective, canManagePrivacy, canViewObjective, viewerFromChart } =
  await import('../server/org-access.ts');

test('only goal privacy managers can assign users who lack independent goal access', () => {
  const chart = new Map(['owner', 'editor', 'excluded', 'assignee', 'viewer', 'teammate'].map((userId) => [
    userId, { userId, role: 'member', managerId: null, teamIds: [], isActive: true },
  ]));
  chart.get('teammate').teamIds.push('team');
  const editor = viewerFromChart(chart, 'editor');
  const owner = viewerFromChart(chart, 'owner');
  const excluded = viewerFromChart(chart, 'excluded');
  const facts = {
    chart,
    accessUserIds: new Set(['editor', 'viewer']),
    editorIds: new Set(['editor']),
    keyResultAssigneeIds: new Set(['assignee']),
    ownerManagerId: null,
  };

  for (const visibility of ['restricted', 'team']) {
    const goal = { visibility, teamId: 'team', ownerId: 'owner', createdBy: 'owner' };
    assert.equal(canEditObjective(goal, editor, facts), true);
    assert.equal(canManagePrivacy(goal, editor, facts), false);
    assert.equal(canViewObjective(goal, excluded, facts), false);
    assert.equal(canViewObjective(goal, viewerFromChart(chart, 'assignee'), facts), true);
    for (const userId of ['excluded', 'assignee']) {
      for (const assignment of [{ ownerId: userId }, { editorIds: [userId] }]) {
        assert.equal(canAssignKeyResultUsers(goal, editor, facts, assignment), false);
        assert.equal(canAssignKeyResultUsers(goal, owner, facts, assignment), true);
      }
    }
    assert.equal(canAssignKeyResultUsers(goal, editor, facts, { ownerId: 'owner', editorIds: ['viewer'] }), true);
    assert.equal(canAssignKeyResultUsers(goal, editor, facts, { ownerId: 'teammate' }), visibility === 'team');
  }
});
