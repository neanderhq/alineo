import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { getTableName } from "drizzle-orm";

const companyId = "00000000-0000-4000-8000-000000000001";
const goalId = "00000000-0000-4000-8000-000000000002";
const notificationId = "00000000-0000-4000-8000-000000000003";
const recipientId = "recipient";
const email = "recipient@example.test";
const emailCalls = [];
let notification;
let access;

export const contextOr401 = async () => ({ companyId, role: "admin", session: { user: { id: "owner" } } });
export const isResponse = (value) => value instanceof Response;
export const isUuid = (value) => value === notificationId;
export const errorResponse = (error, status) => Response.json({ error }, { status });
export const sendEmail = async (message) => {
  emailCalls.push(message);
  return { status: "sent" };
};
export const hasManagedEmail = () => true;

export const getDb = () => ({
  select(fields) {
    return {
      from(table) {
        const rows = {
          notifications: fields?.notification ? [{ notification, email }] : [{ recipientId }],
          objectives: [{ id: goalId, ownerId: "owner", createdBy: "owner", visibility: "restricted" }],
          company_memberships: [{ userId: recipientId, role: "member", managerId: null, isActive: true }],
          objective_access: access,
          team_memberships: [],
          key_results: [],
          key_result_editors: [],
        }[getTableName(table)];
        assert.ok(rows, `Unexpected table: ${getTableName(table)}`);
        const query = { where: () => Object.assign(Promise.resolve(rows), { limit: () => rows }) };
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
});

test("notification retries use the recipient's current goal access", async () => {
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

    notification = { ...failed };
    access = [{ objectiveId: goalId, userId: recipientId, permission: "viewer" }];
    const delivered = await retry();
    assert.equal(delivered.status, 200);
    assert.deepEqual(await delivered.json(), { emailStatus: "sent", emailError: null, emailAttempts: 2 });
    assert.equal(emailCalls.length, 1);
    assert.equal(emailCalls[0].to, email);
  } finally {
    hooks.deregister();
  }
});
