import assert from "node:assert/strict";
import test from "node:test";
import { canAcceptInvitation, createInvitationToken, renewInvitationToken } from "../server/invitation-token.ts";

test("an admin invitation cannot replace newer member access", () => {
  const invitation = { role: "admin", token: createInvitationToken("original") };
  const reactivated = { role: "member", isActive: true, revision: "reactivated" };
  const deactivated = { ...reactivated, isActive: false, revision: "deactivated" };

  assert.equal(canAcceptInvitation(invitation.token, reactivated), false);
  assert.equal(canAcceptInvitation(invitation.token, deactivated), false);
  assert.equal(canAcceptInvitation(createInvitationToken(reactivated.revision), reactivated), false);

  const renewed = renewInvitationToken(invitation.token);
  assert.notEqual(renewed, invitation.token);
  assert.equal(canAcceptInvitation(renewed, { ...deactivated, revision: "original" }), true);
  assert.equal(canAcceptInvitation(renewed, deactivated), false);
  assert.equal(canAcceptInvitation(createInvitationToken(deactivated.revision), deactivated), true);
});

test("an unbound invitation can only create a membership", () => {
  const token = createInvitationToken();
  assert.equal(canAcceptInvitation(token), true);
  assert.equal(canAcceptInvitation(token, { isActive: false, revision: "existing" }), false);
  assert.equal(canAcceptInvitation(createInvitationToken("removed")), false);
});

test("an unbound invitation for an inactive member requires a fresh binding", () => {
  const legacyToken = createInvitationToken();
  const membership = { isActive: false, revision: "current" };

  assert.equal(canAcceptInvitation(legacyToken, membership), false);
  assert.equal(canAcceptInvitation(renewInvitationToken(legacyToken), membership), false);

  const replacement = createInvitationToken(membership.revision);
  assert.equal(canAcceptInvitation(replacement, membership), true);
  assert.equal(canAcceptInvitation(renewInvitationToken(replacement), membership), true);
});
