import { createHash, randomBytes } from "node:crypto";

function revisionHash(revision: string) {
  return createHash("sha256").update(revision).digest("base64url");
}

export function createInvitationToken(revision?: string) {
  const token = randomBytes(32).toString("base64url");
  return revision === undefined ? token : `${token}.${revisionHash(revision)}`;
}

export function renewInvitationToken(token: string) {
  const binding = token.indexOf(".");
  return createInvitationToken() + (binding === -1 ? "" : token.slice(binding));
}

export function canAcceptInvitation(token: string, membership?: { isActive: boolean; revision: string }) {
  const [, binding] = token.split(".");
  if (!membership) return binding === undefined;
  return !membership.isActive && binding === revisionHash(membership.revision);
}
