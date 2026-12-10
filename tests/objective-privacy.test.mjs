import assert from "node:assert/strict";
import test from "node:test";
import "../scripts/register-loader.mjs";

const { canEditObjective, canUpdateObjectivePrivacy, canViewObjective } = await import("../server/org-access.ts");

test("reassigning a team-visible goal requires privacy management permission", () => {
  let goal = { visibility: "team", teamId: "design", ownerId: "owner", createdBy: "owner" };
  const editor = { userId: "editor", role: "member", teamIds: ["design"] };
  const owner = { userId: "owner", role: "member", teamIds: ["design"] };
  const destinationMember = { userId: "teammate", role: "member", teamIds: ["research"] };
  const facts = {
    accessUserIds: new Set([editor.userId]),
    editorIds: new Set([editor.userId]),
    keyResultAssigneeIds: new Set(),
    ownerManagerId: null,
    chart: new Map(),
  };

  function reassign(viewer) {
    const input = { teamId: "research" };
    if (!canUpdateObjectivePrivacy(goal, viewer, facts, input, false)) return false;
    goal = { ...goal, ...input };
    return true;
  }

  assert.equal(canEditObjective(goal, editor, facts), true);
  assert.equal(canUpdateObjectivePrivacy(goal, editor, facts, { teamId: goal.teamId }, false), true);
  assert.equal(reassign(editor), false);
  assert.equal(canViewObjective(goal, destinationMember, facts), false);
  assert.equal(reassign(owner), true);
  assert.equal(canViewObjective(goal, destinationMember, facts), true);
});
