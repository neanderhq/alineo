import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import "../scripts/register-loader.mjs";

let executor;
let session;
let requestHeaders;

export function getDb() {
  return { ...executor, transaction: (run) => run(executor) };
}

export function getSession() {
  return session;
}

export function headers() {
  return requestHeaders;
}

export class InputError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function createNotifications() {
  assert.fail("An unavailable queue item cannot create a notification");
}

export { createNotifications as checkInRequestKey };

test("archived teams do not grant queue or mention eligibility", async () => {
  const queueUrl = new URL("../server/check-in-queue.ts", import.meta.url).href;
  const contextUrl = new URL("../server/request-context.ts", import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === queueUrl && ["./db", "./objectives", "./notifications"].includes(specifier)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      if (context.parentURL === contextUrl && ["next/headers", "./auth", "./db"].includes(specifier)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  const [{ loadCheckInQueue, actOnQueueItem }, { getRequestContext }] = await Promise.all([
    import(queueUrl),
    import(contextUrl),
  ]).finally(() => hooks.deregister());
  const { canViewObjective, loadAccessIndex, viewerFromChart } = await import("../server/org-access.ts");

  const companyId = "workspace";
  const otherCompanyId = "other-workspace";
  const reviewer = { queueMemberId: "reviewer-membership", userId: "reviewer", role: "manager", managerId: null, isActive: true };
  const owner = { queueMemberId: "owner-membership", userId: "owner", role: "member", managerId: reviewer.userId, isActive: true };
  const goal = { id: "goal", teamId: "team", ownerId: null, createdBy: owner.userId, visibility: "team" };
  const result = { id: "result", ownerId: owner.userId, confidence: "on_track", createdAt: new Date(0) };
  const goalTeam = { id: goal.teamId, companyId, archivedAt: null };
  const activeTeam = { id: "active-team", companyId, archivedAt: null };
  const ownerTeam = { id: "owner-team", companyId, archivedAt: null };
  const otherCompanyTeam = { id: "other-workspace-team", companyId: otherCompanyId, archivedAt: null };
  const teams = [goalTeam, activeTeam, ownerTeam, otherCompanyTeam];
  const memberships = [
    { teamId: goalTeam.id, companyId, userId: reviewer.userId },
    { teamId: activeTeam.id, companyId, userId: reviewer.userId },
    { teamId: ownerTeam.id, companyId, userId: owner.userId },
    { teamId: otherCompanyTeam.id, companyId: otherCompanyId, userId: reviewer.userId },
  ];
  session = { user: { id: reviewer.userId } };
  requestHeaders = new Headers({ cookie: `active_company_id=${companyId}` });
  const dialect = new PgDialect();

  executor = {
    select(fields) {
      return {
        from(table) {
          const tableName = getTableName(table);
          const rows = {
            company_memberships: fields.companyName
              ? [
                  { ...reviewer, companyId: otherCompanyId, companyName: "Other workspace" },
                  { ...reviewer, companyId, companyName: "Workspace" },
                ]
              : fields.managerId || fields.queueMemberId ? [reviewer, owner] : [reviewer],
            key_results: fields.goal
              ? [{ result, goal, ownerId: result.ownerId, cadence: "weekly" }]
              : [{ objectiveId: goal.id, ownerId: result.ownerId }],
            objective_access: [],
            key_result_editors: [],
            team_memberships: [],
          }[tableName];
          assert.ok(rows, `Unexpected table ${tableName}`);
          let joinedTeams = false;
          return {
            innerJoin(joinedTable, condition) {
              if (tableName === "team_memberships") {
                assert.equal(getTableName(joinedTable), "teams");
                const { sql } = dialect.sqlToQuery(condition);
                assert.match(sql, /"teams"\."id" = "team_memberships"\."team_id"/);
                assert.match(sql, /"teams"\."company_id" = "team_memberships"\."company_id"/);
                joinedTeams = true;
              }
              return this;
            },
            where(condition) {
              if (tableName === "team_memberships") {
                assert.ok(joinedTeams, "Team memberships must join teams");
                const { sql, params } = dialect.sqlToQuery(condition);
                assert.match(sql, /"team_memberships"\."company_id" = \$1/);
                const [queriedCompanyId, queriedUserId] = params;
                assert.equal(queriedCompanyId, companyId);
                if (queriedUserId !== undefined) {
                  assert.match(sql, /"team_memberships"\."user_id" = \$2/);
                  assert.deepEqual(params, [companyId, reviewer.userId]);
                } else {
                  assert.deepEqual(params, [companyId]);
                }
                assert.match(sql, /"teams"\."archived_at" is null/);
                rows.push(...memberships.filter((row) =>
                  row.companyId === queriedCompanyId &&
                  (queriedUserId === undefined || row.userId === queriedUserId) &&
                  teams.some((team) => team.id === row.teamId && team.companyId === row.companyId && team.archivedAt === null)
                ));
              }
              return this;
            },
            orderBy() { return this; },
            for() { return this; },
            limit() { return this; },
            then(resolve) { resolve(rows); },
          };
        },
      };
    },
  };

  const activeAccess = await loadAccessIndex(executor, companyId, [goal.id]);
  const activeReviewer = viewerFromChart(activeAccess.chart, reviewer.userId);
  assert.ok(activeReviewer);
  assert.equal(canViewObjective(goal, activeReviewer, activeAccess.factsFor(goal)), true);

  goalTeam.archivedAt = new Date(0);

  const context = await getRequestContext();
  assert.ok(context);
  assert.equal(context.companyId, companyId);
  assert.deepEqual(context.teamIds, [activeTeam.id]);

  assert.deepEqual(await loadCheckInQueue(executor, context, "cycle"), []);
  await assert.rejects(actOnQueueItem(context, "cycle", result.id, "request"), { status: 404 });
  await assert.rejects(actOnQueueItem(context, "cycle", result.id, "review"), { status: 404 });

  const access = await loadAccessIndex(executor, companyId, [goal.id]);
  assert.deepEqual(access.chart.get(reviewer.userId)?.teamIds, [activeTeam.id]);
  const facts = access.factsFor(goal);
  const mentionRecipients = [reviewer, owner].filter(({ userId }) => {
    const viewer = viewerFromChart(access.chart, userId);
    return viewer && canViewObjective(goal, viewer, facts);
  });
  assert.deepEqual(mentionRecipients, [owner]);
});
