"use client";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { PeopleSection } from "@/components/okr/people-section";
import { useWorkspace } from "@/components/okr/workspace-context";
import { PageHeading } from "@/components/shell/app-shell";

export default function TeamPage() {
  const { workspace, canManage } = useWorkspace();

  if (!workspace) return null;

  if (!canManage) {
    return (
      <div className="space-y-6">
        <PageHeading title="Team" description="Manage your workspace’s people and access." />
        <Alert variant="destructive">
          <AlertTitle>Access restricted</AlertTitle>
          <AlertDescription>
            Only workspace managers and admins can view the team directory and manage permissions.
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PeopleSection role={workspace.company.role} currentUserId={workspace.user.id} />
    </div>
  );
}
