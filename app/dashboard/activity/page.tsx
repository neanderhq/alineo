"use client";

import { humanize } from "@/lib/status";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useWorkspace } from "@/components/okr/workspace-context";
import { formatDateTime } from "@/lib/dates";

export default function ActivityPage() {
  const { workspace } = useWorkspace();

  if (!workspace) return null;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl">Activity</h1>
          <p className="mt-1 text-sm text-muted-foreground">Every cycle change, status change and access change in this workspace.</p>
        </div>
      </header>

      <Card className="overflow-hidden py-0 shadow-none">
        <CardContent className="p-0">
          <div role="region" aria-label="Workspace activity log" tabIndex={0} className="table-scroll overflow-x-auto outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Action</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>When</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {workspace.audit.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell><Badge variant="secondary">{humanize(entry.action)}</Badge></TableCell>
                  <TableCell>{entry.reason}</TableCell>
                  <TableCell className="tabular-nums">{formatDateTime(entry.createdAt)}</TableCell>
                </TableRow>
              ))}
              {!workspace.audit.length && (
                <TableRow>
                  <TableCell className="text-muted-foreground">No audit entries yet.</TableCell>
                  <TableCell /><TableCell />
                </TableRow>
              )}
            </TableBody>
          </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
