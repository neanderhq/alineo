export function canDiscloseWorkspaceEmail(role: string, viewerId: string, ownerId: string | null) {
  return role !== "member" || ownerId === viewerId;
}
