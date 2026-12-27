import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import { getTableName } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

const workspaceA = randomUUID();
const workspaceB = randomUUID();
const mailboxOwner = "shared-member";
const goals = [
  [workspaceA, mailboxOwner],
  [workspaceA, "second-member"],
  [workspaceB, mailboxOwner],
  [workspaceB, "third-member"],
].map(([companyId, ownerId]) => ({
  id: randomUUID(), companyId, ownerId, cycleId: companyId, title: "Quarterly goal",
  dueDate: "2026-01-03", archivedAt: null, status: "active",
}));
const cycles = [workspaceA, workspaceB].map(companyId => ({ id: companyId, companyId, status: "open" }));
const emailFor = (recipientId, companyId) => recipientId === mailboxOwner && companyId === workspaceB
  ? "Shared-Member@example.test"
  : `${recipientId}@example.test`;
const mailboxFor = email => createHash("sha256").update(email.toLowerCase()).digest("hex");
const dialect = new PgDialect();
const inbox = new Map();
const attempts = [];
const calls = [];
let senderLock = Promise.resolve();

export const hasManagedEmail = () => true;
export function sendEmail(message) {
  const latest = attempts.at(-1);
  assert.equal(latest.action, "notification_delivery_attempt");
  assert.equal(latest.details.mailbox, mailboxFor(message.to));
  calls.push(message.to);
  return { status: "sent" };
}

export const loadOrgChart = (_database, companyId) => new Map(goals
  .filter(goal => goal.companyId === companyId).map(goal => [goal.ownerId, { isActive: true }]));
export const loadAccessIndex = async (database, companyId) => ({
  chart: loadOrgChart(database, companyId), factsFor: () => ({}),
});
export const viewerFromChart = (chart, recipientId) => chart.get(recipientId);
export const canViewObjective = () => true;

const database = {
  select(fields) {
    return { from(table) {
      const query = { where(predicate) {
        const { params } = dialect.sqlToQuery(predicate);
        const rows = {
          okr_cycles: () => params[0] === "open" ? cycles : cycles.filter(cycle => params.includes(cycle.id)),
          objectives: () => goals.filter(goal => params.includes(goal.companyId) &&
            (params.includes(goal.id) || params.includes("completed"))),
          key_results: () => [],
          notifications: () => fields?.notification
            ? [inbox.get(params[0])].filter(Boolean).map(notification => ({
              notification, email: emailFor(notification.recipientId, notification.companyId),
            }))
            : [...inbox.values()].filter(row => row.companyId === params[0] && row.readAt === null),
        }[getTableName(table)]();
        return Object.assign(Promise.resolve(rows), { limit: count => rows.slice(0, count) });
      } };
      return { ...query, innerJoin: () => query };
    } };
  },
  insert(table) {
    assert.equal(getTableName(table), "notifications");
    return { values: entries => ({ onConflictDoNothing: () => ({ returning: () => entries.map(entry => {
      const id = randomUUID();
      inbox.set(id, { ...entry, id, readAt: null, createdAt: new Date("2026-01-01") });
      return { id };
    }) }) }) };
  },
  update(table) {
    assert.equal(getTableName(table), "notifications");
    return { set: values => ({ where: predicate => ({ returning: () => {
      const [id] = dialect.sqlToQuery(predicate).params;
      const row = inbox.get(id);
      Object.assign(row, values);
      return [row];
    } }) }) };
  },
  async transaction(callback, options) {
    assert.equal(options.isolationLevel, "read committed");
    const pending = [];
    let release;
    try {
      const result = await callback({
        select: database.select,
        async execute(query) {
          const { sql, params } = dialect.sqlToQuery(query);
          if (sql === "select pg_advisory_xact_lock(781361075, 1)") {
            const previous = senderLock;
            ({ promise: senderLock, resolve: release } = Promise.withResolvers());
            await previous;
            return;
          }
          assert.ok(release);
          const [action, companyId, recipientAction, mailbox, priorityAction, ...senderActions] = params;
          assert.equal(action, "notification_delivery_attempt");
          assert.equal(recipientAction, action);
          assert.equal(priorityAction, "invitation_delivery_attempt");
          assert.deepEqual(senderActions, [priorityAction, action]);
          assert.match(sql, /"audit_logs"\."created_at" > statement_timestamp\(\) - interval '24 hours'/);
          assert.match(sql, /filter \(where "audit_logs"\."action" = \$1 and "audit_logs"\."company_id" = \$2\)/);
          assert.match(sql, /filter \(where "audit_logs"\."action" = \$3 and "audit_logs"\."details"->>'mailbox' = \$4\)/);
          const notifications = attempts.filter(attempt => attempt.action === action);
          return { rows: [{
            workspace_count: notifications.filter(attempt => attempt.companyId === companyId).length,
            recipient_count: notifications.filter(attempt => attempt.details.mailbox === mailbox).length,
            sender_count: attempts.length,
            public_count: attempts.length,
          }] };
        },
        insert(table) {
          assert.equal(getTableName(table), "audit_logs");
          return { values: attempt => pending.push(attempt) };
        },
      });
      attempts.push(...pending);
      return result;
    } finally {
      release?.();
    }
  },
};
export const getDb = () => database;

test("sweep and immediate notifications share workspace, recipient and sender email limits", async (t) => {
  const root = new URL("../server/", import.meta.url);
  const stubs = {
    db: "getDb", email: "hasManagedEmail, sendEmail",
    "org-access": "loadOrgChart, loadAccessIndex, viewerFromChart, canViewObjective",
  };
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "../lib/dates") return next(specifier + ".ts", context);
      if (!context.parentURL?.startsWith(root.href) || !specifier.startsWith("./")) return next(specifier, context);
      const name = specifier.slice(2);
      if (stubs[name]) return next("data:text/javascript," + encodeURIComponent(
        `export { ${stubs[name]} } from "${import.meta.url}";`), context);
      return next(name.endsWith(".ts") ? specifier : specifier + ".ts", context);
    },
  });
  t.after(() => hooks.deregister());
  const previousPriority = process.env.ALINEO_PRIORITY_INVITATION_WORKSPACES;
  delete process.env.ALINEO_PRIORITY_INVITATION_WORKSPACES;
  t.after(() => {
    if (previousPriority !== undefined) process.env.ALINEO_PRIORITY_INVITATION_WORKSPACES = previousPriority;
  });
  const { runReminderSweep } = await import("../server/reminders.ts");
  const { createNotifications, deliverNotificationEmails } = await import("../server/notifications.ts");
  const {
    INVITATION_EMAIL_ATTEMPT, NOTIFICATION_EMAIL_ATTEMPT, NOTIFICATION_RECIPIENT_DAILY_LIMIT,
    NOTIFICATION_WORKSPACE_DAILY_LIMIT, PUBLIC_SENDER_DAILY_LIMIT,
  } = await import("../server/email-budget.ts");
  const mailbox = mailboxFor(emailFor(mailboxOwner, workspaceA));
  for (let i = 0; i < NOTIFICATION_WORKSPACE_DAILY_LIMIT - 1; i++) {
    attempts.push({ companyId: workspaceA, action: NOTIFICATION_EMAIL_ATTEMPT,
      details: { mailbox: i < NOTIFICATION_RECIPIENT_DAILY_LIMIT - 1 ? mailbox : "another-mailbox" } });
  }
  while (attempts.length < PUBLIC_SENDER_DAILY_LIMIT - 3) {
    attempts.push({ companyId: workspaceB, action: INVITATION_EMAIL_ATTEMPT });
  }

  assert.deepEqual(await runReminderSweep(null, new Date("2026-01-01")), {
    companies: 2, evaluated: 4, created: 4, resolved: 0,
  });
  assert.deepEqual(calls, ["shared-member@example.test", "third-member@example.test"]);
  const sweepNotices = [...inbox.values()];
  assert.deepEqual(sweepNotices.map(row => row.emailStatus), ["sent", "in_app_only", "in_app_only", "sent"]);

  const ids = await createNotifications(database, ["fourth-member", "fifth-member"].map(recipientId => ({
    companyId: workspaceB, recipientId, actorId: mailboxOwner, type: "check_in_request",
    title: "Post a check-in", body: "Please post your update.", objectiveId: null, entityType: "user",
    entityId: recipientId, dedupKey: `request:${recipientId}`,
  })));
  await Promise.all(ids.map(id => deliverNotificationEmails([id])));
  assert.equal(calls.length, 3);
  assert.equal(attempts.length, PUBLIC_SENDER_DAILY_LIMIT);
  assert.deepEqual(ids.map(id => inbox.get(id).emailStatus).sort(), ["in_app_only", "sent"]);
  assert.equal(inbox.size, 6);
  assert.ok([...inbox.values()].every(row => row.readAt === null && row.body && row.linkPath));
});
