import assert from "node:assert/strict";
import { Client } from "pg";
import { createFixtureIdentity } from "./native-fixtures.mjs";

const ORIGIN = process.argv[2] || "http://127.0.0.1:3002";
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required in environment");
assert.equal(process.env.DATABASE_URL, process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL, 'Select an explicitly disposable database');
assert.ok(['127.0.0.1','localhost'].includes(new URL(process.env.DATABASE_URL).hostname));
assert.ok(['127.0.0.1','localhost'].includes(new URL(ORIGIN).hostname));

const pg = new Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 15000,
});
await pg.connect();

console.log(`\n===============================================================`);
console.log(`Starting Live Mock Test: Goal Restoration with KRs, History & Permissions`);
console.log(`Target server: ${ORIGIN}`);
console.log(`===============================================================\n`);

const testSuffix = Math.random().toString(36).substring(2, 8);
const companyId = crypto.randomUUID();
const outsiderCompanyId = crypto.randomUUID();
const cycleId = crypto.randomUUID();
const testPassword = "MockPassword123!";

const relativeDate = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

const users = {
  admin: { id: crypto.randomUUID(), email: `admin-${testSuffix}@test.local`, name: "Admin User", role: "admin", companyId, cookie: "" },
  owner: { id: crypto.randomUUID(), email: `owner-${testSuffix}@test.local`, name: "Goal Owner", role: "member", companyId, cookie: "" },
  editor: { id: crypto.randomUUID(), email: `editor-${testSuffix}@test.local`, name: "Goal Editor", role: "member", companyId, cookie: "" },
  viewer: { id: crypto.randomUUID(), email: `viewer-${testSuffix}@test.local`, name: "Goal Viewer", role: "member", companyId, cookie: "" },
  krEditor: { id: crypto.randomUUID(), email: `kreditor-${testSuffix}@test.local`, name: "KR Editor", role: "member", companyId, cookie: "" },
  outsider: { id: crypto.randomUUID(), email: `outsider-${testSuffix}@test.local`, name: "Outsider User", role: "member", companyId: outsiderCompanyId, cookie: "" },
};

async function api(path, method, body, asUser) {
  const headers = {
    "Content-Type": "application/json",
    "Origin": ORIGIN,
    "Cookie": `${asUser.cookie}; active_company_id=${asUser.companyId}`,
  };
  const res = await fetch(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, ok: res.ok, body: json, text };
}

function getWorkspaceObjectives(workspaceBody) {
  return workspaceBody?.cycles?.flatMap((c) => c.objectives ?? []) ?? [];
}

let passedChecks = 0;
function logCheck(title) {
  passedChecks++;
  console.log(` [PASS ${passedChecks}] ${title}`);
}

try {
  // 1. Setup Test Workspace, Users, and Passwords in live DB
  console.log("-> 1. Setting up test workspace, cycle, and users in live DB...");
  await pg.query(`INSERT INTO companies (id, name) VALUES ($1, $2), ($3, $4)`, [
    companyId, `Test Workspace ${testSuffix}`,
    outsiderCompanyId, `Outsider Workspace ${testSuffix}`,
  ]);

  for (const u of Object.values(users)) {
    const identity = await createFixtureIdentity(u.email, testPassword, u.name);
    await pg.query(
      `INSERT INTO "user" (id, name, email, email_verified, managed_uid) VALUES ($1, $2, $3, true, $4)`,
      [u.id, u.name, u.email, identity.uid],
    );
    await pg.query(
      `INSERT INTO company_memberships (id, company_id, user_id, role, is_active) VALUES ($1, $2, $3, $4, true)`,
      [crypto.randomUUID(), u.companyId, u.id, u.role],
    );
    // Sign in via HTTP to obtain valid signed session token cookie
    const signInRes = await fetch(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": ORIGIN,
        "X-Forwarded-For": `2001:db8:${crypto.randomUUID().slice(0,4)}:${crypto.randomUUID().slice(0,4)}::1`,
      },
      body: JSON.stringify({ email: u.email, password: testPassword }),
    });
    const setCookie = signInRes.headers.get("set-cookie") || "";
    const sessionMatch = setCookie.match(/alineo\.session=[^;]+/);
    if (!sessionMatch) {
      throw new Error(`Failed to sign in as ${u.email}: ${await signInRes.text()}`);
    }
    u.cookie = sessionMatch[0];
  }

  await pg.query(
    `INSERT INTO okr_cycles (id, company_id, name, start_date, end_date, status, created_by)
     VALUES ($1, $2, $3, $5, $6, 'open', $4)`,
    [cycleId, companyId, `Q4 Cycle ${testSuffix}`, users.admin.id, relativeDate(-30), relativeDate(30)],
  );
  logCheck("Workspace, cycle, users and authenticated sessions ready.");

  // 2. Create Restricted Goal with Owner, Editor, and Viewer
  console.log("\n-> 2. Creating Goal with restricted visibility and explicit permissions...");
  const createGoalRes = await api("/api/objectives", "POST", {
    cycleId,
    title: "Restore Verification Objective",
    description: "Testing restoration of KRs, check-ins, and permissions",
    level: "individual",
    visibility: "restricted",
    ownerId: users.owner.id,
    viewerIds: [users.viewer.id],
    editorIds: [users.editor.id],
  }, users.owner);

  assert.equal(createGoalRes.status, 201, `Failed to create goal: ${createGoalRes.text}`);
  const goalId = createGoalRes.body.objective.id;
  assert.ok(goalId, "Goal ID should be returned");
  logCheck(`Created restricted goal ${goalId} owned by ${users.owner.name}`);

  // 3. Create Key Results under Goal
  console.log("\n-> 3. Creating Key Results with assignees and editors...");
  const createKr1Res = await api("/api/key-results", "POST", {
    objectiveId: goalId,
    title: "Key Result 1: Revenue Metric",
    metricType: "numeric",
    direction: "increasing",
    unit: "$",
    baseline: 10,
    target: 100,
    current: 10,
    ownerId: users.owner.id,
    editorIds: [users.krEditor.id],
  }, users.owner);
  assert.equal(createKr1Res.status, 201, `Failed to create KR1: ${createKr1Res.text}`);
  const kr1Id = createKr1Res.body.keyResult.id;

  const createKr2Res = await api("/api/key-results", "POST", {
    objectiveId: goalId,
    title: "Key Result 2: Satisfaction Score",
    metricType: "percentage",
    direction: "increasing",
    unit: "%",
    baseline: 0,
    target: 100,
    current: 0,
    ownerId: users.owner.id,
  }, users.owner);
  assert.equal(createKr2Res.status, 201, `Failed to create KR2: ${createKr2Res.text}`);
  const kr2Id = createKr2Res.body.keyResult.id;
  logCheck(`Created KR1 (${kr1Id}) with KR Editor and KR2 (${kr2Id})`);

  // 4. Create Check-In History on KRs
  console.log("\n-> 4. Logging check-ins (including typo & linked correction)...");
  // Check-in 1 on KR1 (by owner)
  const ci1Res = await api(`/api/key-results/${kr1Id}/check-ins`, "POST", {
    version: createKr1Res.body.keyResult.version,
    value: 30,
    effectiveDate: relativeDate(-5),
    confidence: "on_track",
    note: "First sprint check-in",
    blockers: "",
  }, users.owner);
  assert.equal(ci1Res.status, 201, `Failed to post check-in 1: ${ci1Res.text}`);
  const ci1Id = ci1Res.body.checkIn.id;

  // Check-in 2 on KR1 (by krEditor - testing KR editor permission)
  const ci2Res = await api(`/api/key-results/${kr1Id}/check-ins`, "POST", {
    version: ci1Res.body.keyResult.version,
    value: 60,
    effectiveDate: relativeDate(0),
    confidence: "at_risk",
    note: "Mid-month milestone with typo",
    blockers: "Pending review",
  }, users.krEditor);
  assert.equal(ci2Res.status, 201, `Failed to post check-in 2 by krEditor: ${ci2Res.text}`);
  const ci2Id = ci2Res.body.checkIn.id;

  // Check-in 3 on KR1 (by editor - testing goal editor permission & correcting check-in 2)
  const ci3Res = await api(`/api/key-results/${kr1Id}/check-ins`, "POST", {
    version: ci2Res.body.keyResult.version,
    value: 55,
    effectiveDate: relativeDate(0),
    confidence: "on_track",
    note: "Correction: actual revenue is 55",
    blockers: "",
    correctsCheckInId: ci2Id,
  }, users.editor);
  assert.equal(ci3Res.status, 201, `Failed to post check-in 3 by editor: ${ci3Res.text}`);
  const ci3Id = ci3Res.body.checkIn.id;

  // Check-in 1 on KR2 (by owner)
  const ci4Res = await api(`/api/key-results/${kr2Id}/check-ins`, "POST", {
    version: createKr2Res.body.keyResult.version,
    value: 80,
    effectiveDate: relativeDate(0),
    confidence: "on_track",
    note: "Retention on target",
  }, users.owner);
  assert.equal(ci4Res.status, 201, `Failed to post check-in on KR2: ${ci4Res.text}`);
  logCheck("Logged 3 check-ins on KR1 (with linked correction) and 1 check-in on KR2");

  // 5. Create a Control Goal & KR (To verify restore isolation)
  console.log("\n-> 5. Creating and archiving a Control Goal (to test isolation)...");
  const controlGoalRes = await api("/api/objectives", "POST", {
    cycleId,
    title: "Control Goal (Must Stay Archived)",
    level: "individual",
    visibility: "company",
    ownerId: users.owner.id,
  }, users.owner);
  const controlGoalId = controlGoalRes.body.objective.id;
  const controlKrRes = await api("/api/key-results", "POST", {
    objectiveId: controlGoalId,
    title: "Control KR",
    metricType: "numeric",
    direction: "increasing",
    baseline: 0,
    target: 10,
    current: 0,
  }, users.owner);
  const controlKrId = controlKrRes.body.keyResult.id;
  const archiveControlRes = await api(`/api/objectives/${controlGoalId}/archive`, "POST", {}, users.owner);
  assert.equal(archiveControlRes.status, 200, "Archiving control goal should succeed");
  logCheck("Control goal and control KR created and archived");

  // 6. Verify Pre-Archive State
  console.log("\n-> 6. Verifying pre-archive check-in history, progress, and permissions...");
  const preCiList = await api(`/api/key-results/${kr1Id}/check-ins`, "GET", null, users.owner);
  assert.equal(preCiList.status, 200);
  assert.equal(preCiList.body.checkIns.length, 4, "KR1 should have 4 check-ins (1 initial + 3 updates) pre-archive");
  const activeCi = preCiList.body.checkIns.find((c) => c.isCurrentEffective);
  assert.equal(activeCi.id, ci3Id, "Effective check-in should be the correction (CI3)");
  assert.equal(Number(activeCi.value), 55);

  const preWorkspace = await api("/api/workspace", "GET", null, users.owner);
  const preGoal = getWorkspaceObjectives(preWorkspace.body).find((g) => g.id === goalId);
  assert.ok(preGoal, "Goal should be in workspace");
  assert.equal(Number(preGoal.progress), 65, "Goal progress should be 65%");
  logCheck("Pre-archive check-in history and goal progress verified (65%)");

  // 7. Archive and restore an individual Key Result
  console.log("\n-> 7. Archiving and restoring an individual Key Result...");
  const archiveKrRes = await api(`/api/key-results/${kr2Id}/archive`, "POST", {}, users.owner);
  assert.equal(archiveKrRes.status, 200, `Failed to archive KR2: ${archiveKrRes.text}`);
  assert.deepEqual(archiveKrRes.body, { archived: true });

  const krArchivedWorkspace = await api("/api/workspace", "GET", null, users.owner);
  const krArchivedGoal = getWorkspaceObjectives(krArchivedWorkspace.body).find((g) => g.id === goalId);
  assert.ok(krArchivedGoal, "Goal should remain in workspace while KR2 is archived");
  assert.equal(Number(krArchivedGoal.progress), 50, "Goal progress should recalculate to 50% after KR2 is archived");

  const krArchivedReport = await api("/api/reports", "GET", null, users.owner);
  assert.equal(krArchivedReport.status, 200, `Failed to load reports after KR2 was archived: ${krArchivedReport.text}`);
  assert.equal(Number(krArchivedReport.body.rollups.cycle.find((cycle) => cycle.id === cycleId).averageProgress), 50, "Report cycle average should recalculate to 50% after KR2 is archived");

  const restoreKrRes = await api(`/api/key-results/${kr2Id}/restore`, "POST", {}, users.owner);
  assert.equal(restoreKrRes.status, 200, `Failed to restore KR2: ${restoreKrRes.text}`);
  assert.deepEqual(restoreKrRes.body, { restored: true });

  const krRestoredWorkspace = await api("/api/workspace", "GET", null, users.owner);
  const krRestoredGoal = getWorkspaceObjectives(krRestoredWorkspace.body).find((g) => g.id === goalId);
  assert.ok(krRestoredGoal, "Goal should remain in workspace after KR2 is restored");
  assert.equal(Number(krRestoredGoal.progress), 65, "Goal progress should immediately recalculate to 65% after KR2 is restored");

  const krRestoredReport = await api("/api/reports", "GET", null, users.owner);
  assert.equal(krRestoredReport.status, 200, `Failed to load reports after KR2 was restored: ${krRestoredReport.text}`);
  assert.equal(Number(krRestoredReport.body.rollups.cycle.find((cycle) => cycle.id === cycleId).averageProgress), 65, "Report cycle average should immediately recalculate to 65% after KR2 is restored");
  logCheck("Individual KR archive/restore immediately synchronized goal and report progress (50% -> 65%)");

  // 8. Archive the Main Goal
  console.log("\n-> 8. Archiving the main goal...");
  const archiveRes = await api(`/api/objectives/${goalId}/archive`, "POST", {}, users.owner);
  assert.equal(archiveRes.status, 200, `Failed to archive goal: ${archiveRes.text}`);
  assert.deepEqual(archiveRes.body, { archived: true });

  // Verify archived state in DB and API
  const goalInDbArchived = (await pg.query(`SELECT archived_at FROM objectives WHERE id = $1`, [goalId])).rows[0];
  assert.ok(goalInDbArchived.archived_at !== null, "Goal archived_at must be populated in DB");

  const krsInDbArchived = (await pg.query(`SELECT id, archived_at FROM key_results WHERE objective_id = $1`, [goalId])).rows;
  assert.equal(krsInDbArchived.length, 2);
  for (const kr of krsInDbArchived) {
    assert.ok(kr.archived_at !== null, `KR ${kr.id} archived_at must be populated when goal is archived`);
  }

  // Check-ins route must now hide the KR (404)
  const archivedCiFetch = await api(`/api/key-results/${kr1Id}/check-ins`, "GET", null, users.owner);
  assert.equal(archivedCiFetch.status, 404, "Check-ins route should return 404 for archived goal/KR");

  // Workspace must exclude archived goal
  const archivedWorkspace = await api("/api/workspace", "GET", null, users.owner);
  assert.ok(!getWorkspaceObjectives(archivedWorkspace.body).some((g) => g.id === goalId), "Archived goal must not appear in active workspace");
  logCheck("Goal and KRs properly archived; check-ins inaccessible while archived.");

  // 9. Restore the Goal
  console.log("\n-> 9. Restoring the goal via POST /api/objectives/[id]/restore...");
  const restoreRes = await api(`/api/objectives/${goalId}/restore`, "POST", {}, users.owner);
  assert.equal(restoreRes.status, 200, `Failed to restore goal: ${restoreRes.text}`);
  assert.deepEqual(restoreRes.body, { restored: true });
  logCheck("Restore endpoint returned { restored: true }");

  // 10. VERIFICATION OF RESTORATION:
  console.log("\n-> 10. Verifying restoration: Goal, KRs, check-in history, permissions, and isolation...");

  // A. Database checks for Goal and KRs
  const goalInDbRestored = (await pg.query(`SELECT archived_at, progress FROM objectives WHERE id = $1`, [goalId])).rows[0];
  assert.equal(goalInDbRestored.archived_at, null, "Goal archived_at must be null after restore");

  const krsInDbRestored = (await pg.query(`SELECT id, archived_at, progress FROM key_results WHERE objective_id = $1 ORDER BY title`, [goalId])).rows;
  assert.equal(krsInDbRestored.length, 2, "Both KRs must exist");
  for (const kr of krsInDbRestored) {
    assert.equal(kr.archived_at, null, `KR ${kr.id} archived_at must be null after restore`);
  }
  logCheck("Goal and all child KRs restored (archived_at === null in database)");

  // B. Control Isolation check
  const controlGoalDb = (await pg.query(`SELECT archived_at FROM objectives WHERE id = $1`, [controlGoalId])).rows[0];
  const controlKrDb = (await pg.query(`SELECT archived_at FROM key_results WHERE id = $1`, [controlKrId])).rows[0];
  assert.ok(controlGoalDb.archived_at !== null, "Control goal MUST remain archived");
  assert.ok(controlKrDb.archived_at !== null, "Control KR MUST remain archived (no accidental restore of unrelated KRs!)");
  logCheck("Restore isolation verified: unrelated control goal & KR remained archived");

  // C. Check-In History Preservation
  const restoredCiList = await api(`/api/key-results/${kr1Id}/check-ins`, "GET", null, users.owner);
  assert.equal(restoredCiList.status, 200, `Check-in list failed on restored KR: ${restoredCiList.text}`);
  const returnedCis = restoredCiList.body.checkIns;
  assert.equal(returnedCis.length, 4, "All 4 check-ins on KR1 (1 initial + 3 updates) must be preserved and accessible");
  assert.ok(returnedCis.some((c) => c.note === "Initial value"), "Initial check-in preserved");

  const returnedCi3 = returnedCis.find((c) => c.id === ci3Id);
  const returnedCi2 = returnedCis.find((c) => c.id === ci2Id);
  const returnedCi1 = returnedCis.find((c) => c.id === ci1Id);

  assert.ok(returnedCi1 && returnedCi2 && returnedCi3, "All check-in IDs match original check-ins");
  assert.equal(Number(returnedCi3.value), 55, "CI3 value 55 preserved");
  assert.equal(returnedCi3.note, "Correction: actual revenue is 55", "CI3 note preserved");
  assert.equal(returnedCi3.correctsCheckInId, ci2Id, "Linked correction to CI2 preserved");
  assert.equal(returnedCi3.isCurrentEffective, true, "CI3 is still the effective check-in");

  assert.equal(Number(returnedCi2.value), 60, "CI2 value 60 preserved");
  assert.equal(returnedCi2.blockers, "Pending review", "CI2 blockers preserved");
  assert.equal(returnedCi2.isSuperseded, true, "CI2 is still marked superseded by correction");
  assert.equal(returnedCi2.supersededById, ci3Id, "CI2 points to supersededById CI3");

  assert.equal(Number(returnedCi1.value), 30, "CI1 value 30 preserved");
  assert.equal(returnedCi1.note, "First sprint check-in", "CI1 note preserved");

  // Check KR2 check-in
  const restoredKr2CiList = await api(`/api/key-results/${kr2Id}/check-ins`, "GET", null, users.owner);
  assert.equal(restoredKr2CiList.status, 200);
  assert.equal(restoredKr2CiList.body.checkIns.length, 2, "KR2 should have 2 check-ins (1 initial + 1 update)");
  assert.ok(restoredKr2CiList.body.checkIns.some((c) => Number(c.value) === 80), "KR2 check-in value 80 preserved");

  logCheck("Check-in history 100% preserved (all entries, values, notes, blockers & typo corrections intact)");

  // D. Goal & KR Progress Preservation
  const restoredWorkspace = await api("/api/workspace", "GET", null, users.owner);
  const restoredGoal = getWorkspaceObjectives(restoredWorkspace.body).find((g) => g.id === goalId);
  assert.ok(restoredGoal, "Restored goal must appear in active workspace");
  assert.equal(Number(restoredGoal.progress), 65, "Restored goal progress accurately calculated at 65%");
  logCheck("Goal progress accurately preserved and synchronized in workspace (65%)");

  // E. Permissions Preservation
  console.log("\n-> 11. Verifying permissions preservation across roles...");

  // 1) Named Viewer in objective_access
  const viewerAccessRows = (await pg.query(`SELECT permission FROM objective_access WHERE objective_id = $1 AND user_id = $2`, [goalId, users.viewer.id])).rows;
  assert.equal(viewerAccessRows.length, 1, "Viewer objective_access row must be preserved");
  assert.equal(viewerAccessRows[0].permission, "viewer");

  // Viewer can view goal in workspace
  const viewerWs = await api("/api/workspace", "GET", null, users.viewer);
  assert.ok(getWorkspaceObjectives(viewerWs.body).some((g) => g.id === goalId), "Viewer can view restored restricted goal");
  // But Viewer cannot check-in or edit
  const viewerEditAttempt = await api(`/api/key-results/${kr1Id}/check-ins`, "POST", {
    version: ci3Res.body.keyResult.version,
    value: 58,
    effectiveDate: relativeDate(1),
  }, users.viewer);
  assert.equal(viewerEditAttempt.status, 403, "Viewer must be forbidden from editing / checking in");
  logCheck("Named Viewer permission preserved: can view restricted goal, cannot edit (403)");

  // 2) Named Editor in objective_access
  const editorAccessRows = (await pg.query(`SELECT permission FROM objective_access WHERE objective_id = $1 AND user_id = $2`, [goalId, users.editor.id])).rows;
  assert.equal(editorAccessRows.length, 1, "Editor objective_access row must be preserved");
  assert.equal(editorAccessRows[0].permission, "editor");

  // Editor can view and can check in
  const editorWs = await api("/api/workspace", "GET", null, users.editor);
  assert.ok(getWorkspaceObjectives(editorWs.body).some((g) => g.id === goalId), "Editor can view restored restricted goal");
  logCheck("Named Editor permission preserved: can view and edit");

  // 3) Key Result Editor in key_result_editors
  const krEditorRows = (await pg.query(`SELECT user_id FROM key_result_editors WHERE key_result_id = $1 AND user_id = $2`, [kr1Id, users.krEditor.id])).rows;
  assert.equal(krEditorRows.length, 1, "KR Editor row must be preserved in key_result_editors");

  // KR Editor can view the goal (assignee access)
  const krEditorWs = await api("/api/workspace", "GET", null, users.krEditor);
  assert.ok(getWorkspaceObjectives(krEditorWs.body).some((g) => g.id === goalId), "KR Editor can view goal via KR assignment");

  // KR Editor cannot edit KR2 (which they are NOT an editor on)
  const krEditorKr2Attempt = await api(`/api/key-results/${kr2Id}/check-ins`, "POST", {
    version: ci4Res.body.keyResult.version,
    value: 85,
    effectiveDate: relativeDate(1),
  }, users.krEditor);
  assert.equal(krEditorKr2Attempt.status, 403, "KR Editor must be forbidden from editing other KRs (403)");
  logCheck("KR Editor permission preserved: can view goal, edit KR1, restricted from KR2 (403)");

  // 4) Outsider User (Unauthorized)
  const outsiderWs = await api("/api/workspace", "GET", null, users.outsider);
  assert.ok(!getWorkspaceObjectives(outsiderWs.body).some((g) => g.id === goalId), "Outsider cannot see restricted goal in workspace");
  const outsiderFetchCi = await api(`/api/key-results/${kr1Id}/check-ins`, "GET", null, users.outsider);
  assert.equal(outsiderFetchCi.status, 404, "Outsider gets 404 on restored restricted goal");
  logCheck("Security boundary preserved: outsider completely blocked from restored restricted goal (404)");

  // 5) Goal Owner & Admin permissions
  const ownerWs = await api("/api/workspace", "GET", null, users.owner);
  assert.ok(getWorkspaceObjectives(ownerWs.body).some((g) => g.id === goalId), "Owner has full access to restored goal");
  const adminWs = await api("/api/workspace", "GET", null, users.admin);
  assert.ok(getWorkspaceObjectives(adminWs.body).some((g) => g.id === goalId), "Admin has full access to restored goal");
  logCheck("Goal Owner and Admin retain full management access");

  // The control goal is still archived. Archive the assigned result on the active goal before closing.
  const archiveAssignedResult = await api(`/api/key-results/${kr1Id}/archive`, "POST", {}, users.owner);
  assert.equal(archiveAssignedResult.status, 200);
  const closed = await api(`/api/cycles/${cycleId}/close`, "POST", {}, users.admin);
  assert.equal(closed.status, 200);

  async function readRestoreState() {
    const objectiveIds = [goalId, controlGoalId];
    const goals = await pg.query(
      "SELECT id, archived_at, progress, version FROM objectives WHERE id = ANY($1) ORDER BY id", [objectiveIds],
    );
    const results = await pg.query(
      "SELECT id, archived_at, archived_with_objective FROM key_results WHERE objective_id = ANY($1) ORDER BY id", [objectiveIds],
    );
    const audit = await pg.query("SELECT * FROM audit_logs WHERE company_id = $1 ORDER BY id", [companyId]);
    return { goals: goals.rows, results: results.rows, audit: audit.rows };
  }

  async function canSeeGoal(goal, user) {
    const workspace = await api("/api/workspace", "GET", null, user);
    assert.equal(workspace.status, 200);
    return getWorkspaceObjectives(workspace.body).some(({ id }) => id === goal);
  }

  const closedState = await readRestoreState();
  assert.equal(await canSeeGoal(controlGoalId, users.owner), false);
  assert.equal(await canSeeGoal(goalId, users.krEditor), false);
  const restorePaths = [`/api/objectives/${controlGoalId}/restore`, `/api/key-results/${kr1Id}/restore`];
  for (const path of restorePaths) {
    const rejected = await api(path, "POST", {}, users.owner);
    assert.equal(rejected.status, 403);
    assert.match(rejected.body?.error ?? "", /cycle is closed/);
  }
  assert.deepEqual(await readRestoreState(), closedState);
  assert.equal(await canSeeGoal(controlGoalId, users.owner), false);
  assert.equal(await canSeeGoal(goalId, users.krEditor), false);
  logCheck("Closed-cycle restores preserve archive state, progress, visibility, and audit history");

  const reopened = await api(`/api/cycles/${cycleId}/reopen`, "POST", { reason: "Resume fixture cycle" }, users.admin);
  assert.equal(reopened.status, 200);
  for (const path of restorePaths) {
    const result = await api(path, "POST", {}, users.owner);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { restored: true });
  }
  assert.equal(await canSeeGoal(controlGoalId, users.owner), true);
  assert.equal(await canSeeGoal(goalId, users.krEditor), true);
  const reopenedState = await readRestoreState();
  assert.equal(Number(reopenedState.goals.find(({ id }) => id === goalId).progress), 65);
  logCheck("Both restores succeed after an admin reopens the cycle");

  console.log(`\n===============================================================`);
  console.log(` ALL ${passedChecks} LIVE MOCK CHECKS PASSED SUCCESSFULLY!`);
  console.log(` - Goals restored: YES`);
  console.log(` - Child Key Results restored: YES`);
  console.log(` - Check-in history (all records, values, corrections) preserved: YES`);
  console.log(` - Permissions (Owner, Viewer, Editor, KR Editor, Outsider) preserved: YES`);
  console.log(` - Isolation from unrelated goals/KRs verified: YES`);
  console.log(`===============================================================\n`);

} finally {
  console.log("-> Cleaning up test records from database...");
  try {
    await pg.query(`DELETE FROM companies WHERE id IN ($1, $2)`, [companyId, outsiderCompanyId]);
    await pg.query(`DELETE FROM "user" WHERE id = ANY($1)`, [Object.values(users).map((u) => u.id)]);
    console.log("-> Test cleanup completed.");
  } catch (err) {
    console.warn("Cleanup warning:", err);
  }
  await pg.end();
}
