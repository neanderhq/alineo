import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import "../scripts/register-loader.mjs";

let executor;
export function getDb() {
  return { transaction: (run) => run(executor) };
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
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === queueUrl && ["./db", "./objectives", "./notifications"].includes(specifier)) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  const { loadCheckInQueue, actOnQueueItem } = await import(queueUrl).finally(() => hooks.deregister());
  const { canViewObjective, loadAccessIndex, viewerFromChart } = await import("../server/org-access.ts");

  const companyId = "workspace";
  const reviewer = { userId: "reviewer", role: "manager", managerId: null, isActive: true };
  const owner = { userId: "owner", role: "member", managerId: reviewer.userId, isActive: true };
  const goal = { id: "goal", teamId: "team", ownerId: null, createdBy: owner.userId, visibility: "team" };
  const result = { id: "result", ownerId: owner.userId, confidence: "on_track", createdAt: new Date(0) };
  const membership = { teamId: goal.teamId, userId: reviewer.userId, archivedAt: new Date(0) };
  const context = { companyId, session: { user: { id: reviewer.userId } } };
  const dialect = new PgDialect();

  executor = {
    select(fields) {
      return {
        from(table) {
          const rows = {
            company_memberships: fields.managerId ? [reviewer, owner] : [reviewer],
            key_results: fields.goal
              ? [{ result, goal, ownerId: result.ownerId, cadence: "weekly" }]
              : [{ objectiveId: goal.id, ownerId: result.ownerId }],
            objective_access: [],
            key_result_editors: [],
            team_memberships: [],
          }[getTableName(table)];
          assert.ok(rows, `Unexpected table ${getTableName(table)}`);
          const memberships = getTableName(table) === "team_memberships";
          return {
            innerJoin(joinedTable, condition) {
              if (memberships) {
                assert.equal(getTableName(joinedTable), "teams");
                assert.match(dialect.sqlToQuery(condition).sql, /"teams"\."company_id" = "team_memberships"\."company_id"/);
              }
              return this;
            },
            where(condition) {
              if (memberships) {
                const { sql, params } = dialect.sqlToQuery(condition);
                assert.match(sql, /"team_memberships"\."company_id" = \$1/);
                assert.deepEqual(params, [companyId]);
                assert.match(sql, /"teams"\."archived_at" is null/);
                rows.push(...[membership].filter((row) => row.archivedAt === null));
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

  assert.deepEqual(await loadCheckInQueue(executor, context, "cycle"), []);
  await assert.rejects(actOnQueueItem(context, "cycle", result.id, "request"), { status: 404 });
  await assert.rejects(actOnQueueItem(context, "cycle", result.id, "review"), { status: 404 });

  const access = await loadAccessIndex(executor, companyId, [goal.id]);
  const facts = access.factsFor(goal);
  const mentionRecipients = [reviewer, owner].filter(({ userId }) => {
    const viewer = viewerFromChart(access.chart, userId);
    return viewer && canViewObjective(goal, viewer, facts);
  });
  assert.deepEqual(mentionRecipients, [owner]);
});
