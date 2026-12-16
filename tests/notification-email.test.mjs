import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

const companyId = "00000000-0000-4000-8000-000000000001";
const goalId = "00000000-0000-4000-8000-0000000000a2";
const notificationId = "00000000-0000-4000-8000-000000000003";
const keyResultId = "00000000-0000-4000-8000-0000000000b4";
const otherCompanyId = "00000000-0000-4000-8000-000000000005";
const unrelatedEntityId = "00000000-0000-4000-8000-000000000006";
const recipientId = "recipient";
const email = "recipient@example.test";
const emailCalls = [];
const dialect = new PgDialect();
const activeGoal = {
  id: goalId, companyId, archivedAt: null, ownerId: "owner", createdBy: "owner", visibility: "restricted",
};
const activeKeyResult = { id: keyResultId, companyId, archivedAt: null, objectiveId: goalId };
let objective = activeGoal;
let keyResult = activeKeyResult;
let notification;
let access;
let rejectObjectiveLookup = false;
let emailStatusAtLookup;
let senderCount = 0;
let reservations = 0;
let waitForSenderLock;

function matchesGoalLookup(tableName, row, predicate) {
  if (!predicate) return true;
  const { sql, params } = dialect.sqlToQuery(predicate);
  const properties = { id: "id", company_id: "companyId", archived_at: "archivedAt" };
  return sql.replace(/^\((.*)\)$/, "$1").split(/ and /i).every((condition) => {
    const match = /^"([^"]+)"\."([^"]+)"(?:::text)? (?:= \$(\d+)|is null)$/i.exec(condition);
    assert.ok(match, `Unexpected goal lookup predicate: ${condition}`);
    const [, table, column, parameter] = match;
    assert.equal(table, tableName);
    assert.ok(Object.hasOwn(properties, column), `Unexpected goal lookup column: ${column}`);
    const value = row[properties[column]];
    return parameter ? value === params[Number(parameter) - 1] : value === null;
  });
}

export const contextOr401 = async () => ({ companyId, role: "admin", session: { user: { id: "owner" } } });
export const isResponse = (value) => value instanceof Response;
export const isUuid = (value) => value === notificationId;
export const errorResponse = (error, status) => Response.json({ error }, { status });
export const sendEmail = async (message) => {
  emailCalls.push(message);
  return { status: "sent" };
};
export const hasManagedEmail = () => true;

const database = {
  async transaction(callback, options) {
    assert.equal(options.isolationLevel, "read committed");
    return callback({
      select: database.select,
      async execute(query) {
        const { sql } = dialect.sqlToQuery(query);
        if (sql === "select pg_advisory_xact_lock(781361075, 1)") {
          await waitForSenderLock?.();
          return;
        }
        return { rows: [{ workspace_count: 0, recipient_count: 0, sender_count: senderCount, public_count: 0 }] };
      },
      insert: () => ({ values: () => { reservations += 1; } }),
    });
  },
  select(fields) {
    return {
      from(table) {
        const tableName = getTableName(table);
        const rows = {
          notifications: fields?.notification ? [{ notification, email }] : [{ recipientId }],
          objectives: [objective],
          company_memberships: [{ userId: recipientId, role: "member", managerId: null, isActive: true }],
          objective_access: access,
          team_memberships: [],
          key_results: [],
          key_result_editors: [],
        }[tableName];
        assert.ok(rows, `Unexpected table: ${tableName}`);
        const query = {
          where: (predicate) => Object.assign(Promise.resolve(rows), {
            limit(count) {
              if (tableName === "objectives" && rejectObjectiveLookup) {
                emailStatusAtLookup = notification.emailStatus;
                return Promise.reject(new Error("Objective lookup failed"));
              }
              // Delivery resolves a single entity before loading the access index.
              if (tableName === "objectives" || tableName === "key_results") {
                const candidates = tableName === "objectives" ? rows : [keyResult];
                return candidates.filter((row) => matchesGoalLookup(tableName, row, predicate)).slice(0, count);
              }
              return rows.slice(0, count);
            },
          }),
        };
        return { ...query, innerJoin: () => query };
      },
    };
  },
  update() {
    return {
      set(values) {
        return { where: () => ({
          returning(fields) {
            if (values.emailStatus === "pending" && notification.emailStatus !== "failed") return [];
            const emailAttempts = notification.emailAttempts + Number(Boolean(values.emailAttempts));
            notification = { ...notification, ...values, emailAttempts };
            return [fields ? Object.fromEntries(Object.keys(fields).map((key) => [key, notification[key]])) : notification];
          },
        }) };
      },
    };
  },
};
export const getDb = () => database;

test("notification retries use the recipient's current goal access", async (t) => {
  const root = new URL("../", import.meta.url).href;
  const stubs = {
    "server/api-utils.ts": "contextOr401, isResponse, isUuid, errorResponse",
    "server/db.ts": "getDb",
    "server/email.ts": "hasManagedEmail, sendEmail",
  };
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "next/server") return nextResolve("next/server.js", context);
      if (specifier.startsWith("@/")) specifier = new URL(specifier.slice(2), root).href;
      if (context.parentURL?.startsWith(root + "server/") && specifier.startsWith("./")) {
        specifier = new URL(specifier, context.parentURL).href;
      }
      if (specifier.startsWith(root + "server/") && !specifier.endsWith(".ts")) specifier += ".ts";
      const exports = stubs[specifier.slice(root.length)];
      return nextResolve(exports
        ? "data:text/javascript," + encodeURIComponent(`export { ${exports} } from "${import.meta.url}";`)
        : specifier, context);
    },
  });
  try {
    const { POST } = await import("../app/api/notifications/[id]/retry/route.ts");
    const retry = () => POST(new Request("https://alineo.example.test", { method: "POST" }), {
      params: Promise.resolve({ id: notificationId }),
    });
    const failed = {
      id: notificationId, companyId, recipientId, entityType: "objective", entityId: goalId,
      title: "Goal update", body: "Fictional goal notes", linkPath: `/dashboard/goals?goal=${goalId}`,
      emailStatus: "failed", emailError: "Delivery failed", emailAttempts: 1,
    };

    notification = { ...failed };
    access = [];
    const suppressed = await retry();
    assert.equal(suppressed.status, 200);
    assert.deepEqual(await suppressed.json(), { emailStatus: "in_app_only", emailError: null, emailAttempts: 2 });
    assert.equal(notification.emailStatus, "in_app_only");
    assert.equal((await retry()).status, 409);
    assert.equal(emailCalls.length, 0);

    notification = { ...failed, entityId: goalId.toUpperCase() };
    access = [{ objectiveId: goalId, userId: recipientId, permission: "viewer" }];
    const delivered = await retry();
    assert.equal(delivered.status, 200);
    assert.deepEqual(await delivered.json(), { emailStatus: "sent", emailError: null, emailAttempts: 2 });
    assert.equal(emailCalls.length, 1);
    assert.equal(emailCalls[0].to, email);

    await t.test("a queued retry skips reservation and email when goal access is revoked", async () => {
      notification = { ...failed };
      emailCalls.length = 0;
      const previousAccess = access;
      const previousReservations = reservations;
      const waiting = Promise.withResolvers();
      const release = Promise.withResolvers();
      waitForSenderLock = async () => {
        waiting.resolve();
        await release.promise;
      };
      const delivery = retry();
      try {
        await Promise.race([
          waiting.promise,
          delivery.then(() => assert.fail("Retry completed before waiting for the sender lock")),
        ]);
        access = [];
        release.resolve();
        const response = await delivery;
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { emailStatus: "in_app_only", emailError: null, emailAttempts: 2 });
        assert.equal(reservations, previousReservations);
        assert.equal(emailCalls.length, 0);
      } finally {
        release.resolve();
        waitForSenderLock = undefined;
        access = previousAccess;
      }
    });

    await t.test("a retry at sender capacity stays in-app", async () => {
      const { SENDER_DAILY_LIMIT } = await import("../server/email-budget.ts");
      notification = { ...failed };
      emailCalls.length = 0;
      senderCount = SENDER_DAILY_LIMIT;
      try {
        const response = await retry();
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { emailStatus: "in_app_only", emailError: null, emailAttempts: 2 });
        assert.equal(notification.body, failed.body);
        assert.equal(emailCalls.length, 0);
      } finally {
        senderCount = 0;
      }
    });

    await t.test("a goal retry remains retryable when the authorization lookup fails", async () => {
      notification = { ...failed };
      emailCalls.length = 0;
      rejectObjectiveLookup = true;
      try {
        const response = await retry();
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          emailStatus: "failed", emailError: "Could not verify recipient goal access", emailAttempts: 2,
        });
        assert.equal(emailStatusAtLookup, "pending");
        assert.equal(notification.emailStatus, "failed");
        assert.equal(emailCalls.length, 0);
      } finally {
        rejectObjectiveLookup = false;
      }

      const response = await retry();
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { emailStatus: "sent", emailError: null, emailAttempts: 3 });
      assert.equal(emailCalls.length, 1);
      assert.equal(emailCalls[0].to, email);
    });

    const failedKeyResult = { ...failed, entityType: "key_result", entityId: keyResultId };
    const goalAccess = [{ objectiveId: goalId, userId: recipientId, permission: "viewer" }];
    const retryKeyResult = (overrides = {}) => {
      notification = { ...failedKeyResult, entityId: overrides.entityId ?? failedKeyResult.entityId };
      objective = { ...activeGoal, ...overrides.objective };
      keyResult = { ...activeKeyResult, ...overrides.keyResult };
      access = overrides.access ?? goalAccess;
      emailCalls.length = 0;
      return retry();
    };

    await t.test("a key result can be retried when the recipient can view its parent", async () => {
      const response = await retryKeyResult({ entityId: keyResultId.toUpperCase() });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { emailStatus: "sent", emailError: null, emailAttempts: 2 });
      assert.equal(emailCalls.length, 1);
      assert.equal(emailCalls[0].to, email);
    });

    const archivedAt = new Date("2026-01-01T00:00:00Z");
    for (const [scenario, overrides] of [
      ["the recipient cannot view the parent", { access: [] }],
      ["the lookup finds only an unrelated key result", { keyResult: { id: unrelatedEntityId } }],
      ["the parent lookup finds only an unrelated objective", {
        objective: { id: unrelatedEntityId },
        access: [{ objectiveId: unrelatedEntityId, userId: recipientId, permission: "viewer" }],
      }],
      ["the key result belongs to another company", { keyResult: { companyId: otherCompanyId } }],
      ["the parent belongs to another company", { objective: { companyId: otherCompanyId } }],
      ["the key result is archived", { keyResult: { archivedAt } }],
      ["the parent is archived", { objective: { archivedAt } }],
    ]) {
      await t.test(`a key result retry is suppressed when ${scenario}`, async () => {
        const response = await retryKeyResult(overrides);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { emailStatus: "in_app_only", emailError: null, emailAttempts: 2 });
        assert.equal(notification.emailStatus, "in_app_only");
        assert.equal(emailCalls.length, 0);
      });
    }
  } finally {
    hooks.deregister();
  }
});
