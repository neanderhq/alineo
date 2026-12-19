import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createFixtureIdentity, enableFixtureSchedule, expireFixtureInvitationCooldown } from './native-fixtures.mjs';

const companyId = 'a11e0000-0000-4000-8000-000000000001';
const cycleId = 'b11e0000-0000-4000-8000-000000000001';
const memberId = 'alineo-demo-member';
const memberEmail = 'member@alineo.test';
const authored = '<img src=x onerror="throw 42"> Reviews & café — 東京\nPlease check https://example.invalid/unrelated before Thursday.';
const longName = 'W'.repeat(60);
const longTitle = 'W'.repeat(220) + ' <tag> 東京 & café';
const mainOrigin = origin => new URL('/dashboard/goals', origin).href;

async function json(response, status) {
  const body = await response.text();
  assert.equal(response.status(), status, `${new URL(response.url()).pathname}: ${body}`);
  return JSON.parse(body);
}

export async function verifyEmailQuality({ browser, origin, db, fixtures, admin, member, manager, stranger, restart }) {
  const output = process.env.ALINEO_EMAIL_CAPTURE;
  if (output) await mkdir(output, { recursive: true, mode: 0o700 });
  const evidence = {};
  const check = async (kind, message, recipient, snippet, href, { invitation = false, label = 'Open in Alineo' } = {}) => {
    const content = message?.Content.Simple;
    assert.ok(content?.Subject.Data && content.Body.Html.Data && content.Body.Text.Data, kind);
    assert.deepEqual(message.Destination, { ToAddresses: [recipient] });
    assert.equal(message.FromEmailAddress, 'fixture@alineo.test');
    assert.equal(message.ConfigurationSetName, 'alineo-fixture');
    assert.ok(content.Body.Text.Data.includes(snippet), kind);
    assert.ok(content.Body.Text.Data.endsWith(href), kind);
    const actual = new URL(href);
    assert.equal(actual.origin, origin);
    const entry = evidence[kind] = { recipient, subject: content.Subject.Data, path: actual.pathname, url: invitation ? actual.pathname + '?token=<redacted>' : actual.href, widths: [] };
    const sanitized = invitation ? actual.searchParams.get('token') : null;
    if (output) {
      const redact = value => sanitized ? value.replaceAll(sanitized, 'fictional-token-omitted') : value;
      await writeFile(join(output, kind + '.html'), redact(content.Body.Html.Data));
      await writeFile(join(output, kind + '.json'), redact(JSON.stringify(message, null, 2)));
    }
    const context = await browser.newContext();
    try {
      // The real message is rendered without any network resources, including images.
      await context.route('**/*', route => route.abort());
      const page = await context.newPage();
      for (const width of [375, 640]) {
        await page.setViewportSize({ width, height: 620 });
        await page.setContent(content.Body.Html.Data);
        const link = page.getByRole('link', { name: label, exact: true });
        const measured = await page.evaluate(({ snippet }) => ({
          documentWidth: document.documentElement.scrollWidth,
          visibleSnippet: document.body.textContent.includes(snippet),
          images: document.images.length,
          headings: document.querySelectorAll('h1').length,
        }), { snippet });
        const anchors = await page.getByRole('link').count();
        const textPart = content.Body.Text.Data;
        const tail = invitation ? ' Accept the invitation here (valid for 7 days): ' : '\n\nOpen in Alineo: ';
        assert.ok(textPart.endsWith(tail + href), kind);
        assert.equal(await page.locator('[data-email-body]').textContent(), textPart.slice(0, -(tail + href).length), kind);
        assert.equal(await page.getByRole('heading',{level:1}).count(),1,kind);
        assert.ok(await page.locator('[aria-hidden="true"]').textContent(),kind);
        assert.equal(anchors, 1, kind);
        assert.equal(await link.getAttribute('href'), href, kind);
        assert.ok(measured.visibleSnippet && measured.images === 0 && measured.headings === 1, JSON.stringify({kind,...measured}));
        assert.ok(measured.documentWidth <= width, JSON.stringify({kind,width,...measured}));
        await page.keyboard.press('Tab');
        assert.equal(await link.evaluate(el => el === document.activeElement), true, kind);
        assert.equal(await link.evaluate(el => getComputedStyle(el).outlineStyle), 'solid', kind);
        assert.ok((await link.boundingBox()).height >= 44, kind);
        await link.blur();
        entry.widths.push({ width, ...measured, anchors });
        if (output) await page.screenshot({ path: join(output, kind + '-' + width + '.png'), fullPage: true });
      }
    } finally { await context.close(); }
  };

  const send = (client, path, data) => client.post(path, { data });
  const invitationData = (email) => ({ email, name:'Fictional invitee', role:'member' });
  const initialMessageCount = fixtures.inbox.length;
  assert.equal((await send(member, '/api/invitations', invitationData('denied@alineo.test'))).status(), 403);
  assert.equal(fixtures.inbox.length, initialMessageCount);
  async function invite(kind, email, workspace) {
    const created = (await json(await send(admin, '/api/invitations', invitationData(email)), 201)).invitation;
    const saved = (await db.query('SELECT token, expires_at, created_at FROM invitations WHERE id=$1', [created.id])).rows[0];
    assert.ok(saved.token && saved.expires_at - saved.created_at > 604795000 && saved.expires_at - saved.created_at < 604805000);
    const url = new URL('/invite', origin);
    url.searchParams.set('token', saved.token);
    await check(kind, fixtures.inbox.at(-1), email, 'join ' + workspace + ' on Alineo', url.href, { invitation: true, label:'Accept invitation' });
    return { created, saved };
  }
  const initial = await invite('invitation', 'launch.invite@alineo.test', 'Alineo Demo');
  await expireFixtureInvitationCooldown(db, initial.created.id);
  const resend = await send(admin, '/api/invitations/' + initial.created.id + '/resend', {});
  await json(resend, 200);
  const renewed = (await db.query('SELECT token, expires_at FROM invitations WHERE id=$1', [initial.created.id])).rows[0];
  assert.notEqual(renewed.token, initial.saved.token);
  const resendUrl = new URL('/invite', origin);
  resendUrl.searchParams.set('token', renewed.token);
  await check('invitation-resend', fixtures.inbox.at(-1), 'launch.invite@alineo.test', 'valid for 7 days', resendUrl.href, { invitation:true,label:'Accept invitation' });
  const imported = 'import.invite@alineo.test';
  const csv = 'email,name,role,manager_email,team_name,job_title,status\n' + imported + ',Fictional Import,member,,,,active';
  await json(await send(admin, '/api/imports/employees', { csv }), 200);
  const importedRow = (await db.query('SELECT token FROM invitations WHERE email=$1', [imported])).rows[0];
  const importUrl = new URL('/invite', origin);
  importUrl.searchParams.set('token', importedRow.token);
  await check('invitation-staff-import', fixtures.inbox.at(-1), imported, 'Alineo Demo', importUrl.href, { invitation:true,label:'Accept invitation' });
  try {
    await db.query('UPDATE companies SET name=$1 WHERE id=$2', [longName, companyId]);
    await invite('invitation-long-workspace', 'long.invite@alineo.test', longName);
    const restoredName = 'W'.repeat(160);
    await db.query('UPDATE companies SET name=$1 WHERE id=$2', [restoredName, companyId]);
    await invite('invitation-long-restored-workspace', 'restore.invite@alineo.test', restoredName);
    const unicodeName = 'Prairie <Team> & 東京';
    await db.query('UPDATE companies SET name=$1 WHERE id=$2', [unicodeName, companyId]);
    await invite('invitation-unicode-workspace', 'unicode.invite@alineo.test', unicodeName);
  } finally {await db.query('UPDATE companies SET name=$1 WHERE id=$2', ['Alineo Demo', companyId]);}

  const { objective } = await json(await send(admin, '/api/objectives', { cycleId, title:longTitle, level:'company', ownerId:memberId }), 201);
  const goalUrl = mainOrigin(origin) + '?goal=' + objective.id;
  await check('goal-assignment', fixtures.inbox.at(-1), memberEmail, longTitle, goalUrl);
  const { keyResult } = await json(await send(admin, '/api/key-results', { objectiveId:objective.id, title:longTitle, metricType:'numeric', direction:'increasing', baseline:0, current:1, target:5, ownerId:memberId }), 201);
  await check('key-result-assignment', fixtures.inbox.at(-1), memberEmail, longTitle, goalUrl);
  const body = '@[alineo-demo-member] ' + authored;
  const mention = await json(await send(admin, '/api/comments', { objectiveId:objective.id, keyResultId:keyResult.id, body }), 201);
  assert.equal(mention.notified, 1);
  await check('comment-mention', fixtures.inbox.at(-1), memberEmail, authored, goalUrl);
  const noEmail = fixtures.inbox.length;
  const privateGoal = (await json(await send(admin, '/api/objectives', {
    cycleId, title:'Fictional private staffing plan', level:'individual', visibility:'restricted',
  }), 201)).objective;
  const hiddenMention = await json(await send(admin, '/api/comments', { objectiveId:privateGoal.id, body }), 201);
  assert.equal(hiddenMention.notified,0);
  assert.equal((await send(member, '/api/reminders/request', { objectiveId:objective.id })).status(), 400);
  assert.equal(fixtures.inbox.length, noEmail);
  const longNote = authored + '\n' + 'W'.repeat(650);
  await json(await send(manager, '/api/reminders/request', { keyResultId:keyResult.id, message:longNote }), 201);
  await check('manual-check-in', fixtures.inbox.at(-1), memberEmail, longNote, goalUrl);
  await json(await send(admin, '/api/reminders/request', { objectiveId:objective.id, email:false }), 201);
  const optedOut = (await db.query("SELECT email_status FROM notifications WHERE type='check_in_request' AND entity_id=$1", [objective.id])).rows[0];
  assert.equal(optedOut.email_status, 'in_app_only');

  const later = new Date(), earlier = new Date();
  later.setUTCDate(later.getUTCDate() + 2);
  earlier.setUTCDate(earlier.getUTCDate() - 2);
  await db.query('UPDATE objectives SET due_date=$1 WHERE id=$2', [later.toISOString().slice(0,10), objective.id]);
  await db.query("UPDATE key_results SET due_date=$1,last_check_in_at=now()-interval '40 days' WHERE id=$2", [earlier.toISOString().slice(0,10), keyResult.id]);
  const start = fixtures.inbox.length;
  const fingerprint=createHash('sha256').update(new URL(origin).origin).digest('hex').slice(0,20);
  const schedulePath='/schedules/alineo-cadence-'+fingerprint;
  // A fresh publication turns on its own daily schedule from a background check after startup.
  for (let attempt=0; attempt<50 && !fixtures.schedules.has(schedulePath); attempt++) await new Promise(done => setTimeout(done, 200));
  const schedule=fixtures.schedules.get(schedulePath);
  assert.ok(schedule,'A fresh publication enables its daily schedule after startup');
  assert.equal(schedule.ScheduleExpression,'cron(0 9 * * ? *)');
  assert.equal(schedule.ScheduleExpressionTimezone,'UTC');
  assert.equal(schedule.State,'ENABLED');
  const existingSchedules=fixtures.schedules.size;
  assert.equal((await send(member, '/api/reminders/sweep', {})).status(), 403);
  assert.equal((await send(admin, '/api/reminders/sweep', { enableDaily:true })).status(),403);
  assert.equal(fixtures.schedules.size,existingSchedules);
  const setupSchedule=await enableFixtureSchedule(origin);
  assert.equal(setupSchedule.status,200,await setupSchedule.clone().text());
  assert.equal((await setupSchedule.json()).status,'enabled');
  assert.equal((await enableFixtureSchedule(origin)).status,200);
  assert.equal(fixtures.schedules.size,existingSchedules,'Operator retries update the same schedule');

  const scheduled = await json(await send(admin, '/api/reminders/sweep', { scheduleSweep: true }), 200);
  assert.equal(scheduled.status, 'scheduled');
  const workspaceSchedules = [...fixtures.schedules.values()].filter(item => item.ActionAfterCompletion === 'DELETE');
  assert.equal(workspaceSchedules.length, 1, 'The built runtime creates one workspace schedule');
  const [workspaceSchedule] = workspaceSchedules;
  assert.equal(workspaceSchedule.ScheduleExpression, `at(${scheduled.at.slice(0, 19)})`);
  assert.equal(JSON.parse(workspaceSchedule.Target.Input).company, companyId);

  const { token } = JSON.parse(schedule.Target.Input);
  const sweep = () => admin.post('/api/reminders/sweep', { headers:{ authorization:'Bearer '+token } });
  await json(await sweep(), 200);
  const notices = fixtures.inbox.slice(start).filter(message =>
    message.Destination.ToAddresses.includes(memberEmail) && message.Content.Simple.Body.Text.Data.endsWith(goalUrl),
  );
  for (const [id, subject, snippet] of [
    ['scheduled-cadence','Check-in due:', 'No check-in since'],
    ['scheduled-deadline','Goal due soon:', 'Due '],
    ['scheduled-overdue','Key result overdue:', 'It was due'],
  ]) {
    await check(id, notices.find(message=>message.Content.Simple.Subject.Data.startsWith(subject)), memberEmail, snippet, goalUrl);
  }
  const delivered = fixtures.inbox.length;
  await json(await sweep(), 200);
  assert.equal(fixtures.inbox.length, delivered, 'scheduled replay deduplicates');
  await json(await send(admin, '/api/reminders/sweep', {}), 200);
  assert.equal(fixtures.inbox.length, delivered, 'manual sweep shares the same deduplication');

  const previous = await verifyEmailRetry({ fixtures, db, admin, member, manager, stranger, objectiveId:objective.id, restart });
  await check('failed-notification-retry', previous, memberEmail, 'Known rejection.', goalUrl);

  if (stranger) {
    const { company: original } = await json(await stranger.get('/api/workspace'), 200);
    const repeatRecipient = 'cross-workspace-cooldown@alineo.test';
    const firstInvite = await json(await send(stranger, '/api/invitations', invitationData(repeatRecipient)), 201);
    assert.equal(firstInvite.invitation.emailDeliveryStatus, 'sent');
    const deliveredBeforeSwitch = fixtures.inbox.length;
    const { company: additional } = await json(await stranger.post('/api/workspaces', {
      data: { name: 'Fixture invitation workspace' },
    }), 200);
    const repeatInvite = await json(await send(stranger, '/api/invitations', invitationData(repeatRecipient.toUpperCase())), 201);
    const { rows: [repeated] } = await db.query('SELECT company_id FROM invitations WHERE id=$1', [repeatInvite.invitation.id]);
    assert.equal(repeated.company_id, additional.id);
    assert.equal(repeatInvite.invitation.emailDeliveryStatus, 'limited');
    assert.ok(repeatInvite.inviteUrl);
    assert.equal(fixtures.inbox.length, deliveredBeforeSwitch);
    let pendingResend;
    await db.query('BEGIN');
    try {
      await db.query('SELECT id FROM invitations WHERE id=$1 FOR UPDATE',[repeatInvite.invitation.id]);
      pendingResend = stranger.post('/api/invitations/'+repeatInvite.invitation.id+'/resend',{timeout:15000});
      let waiting = false;
      for (let attempt=0; attempt<100 && !waiting; attempt++) {
        await db.query('SELECT pg_stat_clear_snapshot()');
        const { rows: [lock] } = await db.query(`SELECT EXISTS(
          SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
            AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting`);
        waiting = lock.waiting;
        if (!waiting) await delay(20);
      }
      assert.ok(waiting,'The resend is waiting for its workspace invitation');
      const independent = await json(await admin.post('/api/invitations',{
        data:invitationData('while-another-workspace-waits@alineo.test'),timeout:3000,
      }),201);
      assert.equal(independent.invitation.emailDeliveryStatus,'sent');
    } finally {
      await db.query('ROLLBACK');
      await pendingResend;
    }
    assert.equal((await json(await pendingResend,200)).invitation.emailDeliveryStatus,'limited');
    const {rows: [{user_id: inviter}]} = await db.query(
      'SELECT user_id FROM company_memberships WHERE company_id=$1 AND role=$2',
      [additional.id, 'admin'],
    );
    const {rows: reservations} = await db.query(`
      INSERT INTO audit_logs (company_id,actor_id,action,reason)
      SELECT workspace,$3,'invitation_delivery_attempt','Isolated invite budget fixture'
      FROM unnest(ARRAY[$1::uuid,$2::uuid]) workspace CROSS JOIN generate_series(1,75)
      RETURNING id
    `,[original.id,additional.id,inviter]);
    try {
      const before = fixtures.inbox.length;
      const capped = await json(await send(stranger,'/api/invitations',invitationData('capped.sender@alineo.test')),201);
      assert.equal(capped.invitation.emailDeliveryStatus,'limited');
      assert.ok(capped.inviteUrl);
      assert.equal(fixtures.inbox.length,before);
      const target='capped.import.outside-list@alineo.test';
      const testPassword='Fixture-only-cap-manual-invite';
      await createFixtureIdentity(target,testPassword,'Capped import fixture');
      const importing=await browser.newContext({storageState:await stranger.storageState(),viewport:{width:390,height:844}});
      const invitee=await browser.newContext({baseURL:origin,extraHTTPHeaders:{Origin:origin}});
      try {
        const page=await importing.newPage();
        await page.goto(origin+'/dashboard/team');
        await page.getByRole('button',{name:'Add users',exact:true}).click();
        await page.getByText('Import from CSV',{exact:true}).click();
        await page.getByLabel('Or paste CSV',{exact:true}).fill(csv.replace(imported,target));
        await page.getByRole('button',{name:'Preview changes',exact:true}).click();
        await page.getByRole('button',{name:'Review and import',exact:true}).click();
        const importedOutcome=page.waitForResponse(async response=>response.request().method()==='POST' &&
          response.url().endsWith('/api/imports/employees') && !response.request().postDataJSON().dryRun);
        await page.getByRole('button',{name:'Confirm import',exact:true}).click();
        const importedResponse=await importedOutcome;
        const result=await json(importedResponse,200);
        assert.match(importedResponse.headers()['cache-control'],/no-store/);
        assert.equal(fixtures.inbox.length,before);
        const [delivery]=result.deliveries;
        assert.equal(delivery.status,'limited');
        const copyField=page.getByRole('textbox',{name:'Invitation link for '+target,exact:true});
        await copyField.waitFor();
        assert.equal(await copyField.inputValue(),delivery.inviteUrl);
        await page.getByRole('button',{name:'Copy invitation link for '+target,exact:true}).waitFor();
        await db.query(`
          INSERT INTO invitations(company_id,email,role,token,invited_by,expires_at,created_at)
          SELECT $1,'capped-padding-'||i||'@example.invalid','member',gen_random_uuid()::text,$2,now()+interval '7 days',now()+interval '1 minute'
          FROM generate_series(1,500) i
        `,[additional.id,inviter]);
        const listed=await json(await stranger.get('/api/invitations'),200);
        assert.ok(!listed.invitations.some(invitation=>invitation.email===target));
        await json(await send(invitee.request,'/api/auth/sign-in/email',{email:target,password:testPassword}),200);
        await json(await send(invitee.request,'/api/invitations/accept',{token:new URL(delivery.inviteUrl).searchParams.get('token')}),200);
      } finally {
        await db.query("DELETE FROM invitations WHERE company_id=$1 AND email LIKE 'capped-padding-%@example.invalid'",[additional.id]);
        await Promise.all([importing.close(),invitee.close()]);
      }
      const independent = await json(await send(admin,'/api/invitations',invitationData('independent.sender@alineo.test')),201);
      assert.equal(independent.invitation.emailDeliveryStatus,'sent');
      assert.deepEqual(fixtures.inbox.at(-1).Destination.ToAddresses,['independent.sender@alineo.test']);
    } finally {
      await db.query('DELETE FROM audit_logs WHERE id=ANY($1::uuid[])',[reservations.map(row=>row.id)]);
    }
    const {company: fresh}=await json(await manager.post('/api/workspaces',{
      data:{name:'Unrelated self-service workspace'},
    }),200);
    const {rows: publicReservations}=await db.query(`
      INSERT INTO audit_logs(company_id,actor_id,action,reason)
      SELECT $1,$2,'invitation_delivery_attempt','Public sender capacity fixture'
      FROM generate_series(1,270) RETURNING id
    `,[original.id,inviter]);
    try {
      const before=fixtures.inbox.length;
      const publicInvite=await json(await send(manager,'/api/invitations',invitationData('public.capacity@alineo.test')),201);
      const {rows:[created]}=await db.query('SELECT company_id FROM invitations WHERE id=$1',[publicInvite.invitation.id]);
      assert.equal(created.company_id,fresh.id);
      assert.equal(publicInvite.invitation.emailDeliveryStatus,'limited');
      assert.ok(publicInvite.inviteUrl);
      assert.equal(fixtures.inbox.length,before);
      const reserved=await json(await send(admin,'/api/invitations',invitationData('reserved.capacity@alineo.test')),201);
      assert.equal(reserved.invitation.emailDeliveryStatus,'limited');
      assert.ok(reserved.inviteUrl);
      assert.equal(fixtures.inbox.length,before);
    } finally {
      await db.query('DELETE FROM audit_logs WHERE id=ANY($1::uuid[])',[publicReservations.map(row=>row.id)]);
    }
    const {rows:[ledger]}=await db.query("INSERT INTO companies(name) VALUES('Managed sender ledger fixture') RETURNING id");
    const reserveFor=async (workspace,amount)=>(await db.query(`
      INSERT INTO audit_logs(company_id,actor_id,action,reason)
      SELECT $1,$2,'invitation_delivery_attempt','Managed sender fixture'
      FROM generate_series(1,$3) RETURNING id`,[workspace,memberId,amount])).rows.map(({id})=>id);
    async function removeReservations(ids){
      await db.query('DELETE FROM audit_logs WHERE id=ANY($1::uuid[])',[ids]);
    }
    try {
      await restart(fresh.id);
      const reservations=await reserveFor(ledger.id,270);
      try {
        const before=fixtures.inbox.length;
        const oldest=await json(await send(admin,'/api/invitations',invitationData('oldest.public.capacity@alineo.test')),201);
        assert.equal(oldest.invitation.emailDeliveryStatus,'limited');
        const chosen=await json(await send(manager,'/api/invitations',invitationData('operator.reserved.capacity@alineo.test')),201);
        assert.equal(chosen.invitation.emailDeliveryStatus,'sent');
        assert.equal(fixtures.inbox.length,before+1);
      } finally { await removeReservations(reservations); }

      const {rows:[usage]}=await db.query(`SELECT count(*)::int AS attempts FROM audit_logs
        WHERE action IN ('invitation_delivery_attempt','notification_delivery_attempt') AND created_at>now()-interval '24 hours'`);
      assert.ok(usage.attempts<249);
      const finalSlot=[...await reserveFor(fresh.id,50),...await reserveFor(ledger.id,249-usage.attempts)];
      try {
        const before=fixtures.inbox.length;
        const outcomes=await Promise.all([
          send(admin,'/api/invitations',invitationData('oldest.final.sender.slot@alineo.test')).then(response=>json(response,201)),
          send(manager,'/api/invitations',invitationData('selected.final.sender.slot@alineo.test')).then(response=>json(response,201)),
        ]);
        assert.deepEqual(outcomes.map(({invitation})=>invitation.emailDeliveryStatus).sort(),['limited','sent']);
        assert.equal(fixtures.inbox.length,before+1);
        const reserved=await db.query(`SELECT entity_id FROM audit_logs
          WHERE action='invitation_delivery_attempt' AND entity_id=ANY($1::text[])`,
        [outcomes.map(({invitation})=>invitation.id)]);
        const winner=outcomes.find(({invitation})=>invitation.emailDeliveryStatus==='sent');
        assert.deepEqual(reserved.rows,[{entity_id:winner.invitation.id}]);
      } finally { await removeReservations(finalSlot); }

      await restart(companyId);
      const {rows:[publicUsage]}=await db.query(`
        SELECT count(*) FILTER (WHERE NOT (action='invitation_delivery_attempt' AND company_id=$1))::int AS public_attempts,
          count(*)::int AS total_attempts
        FROM audit_logs
        WHERE action IN ('invitation_delivery_attempt','notification_delivery_attempt') AND created_at>now()-interval '24 hours'
      `,[companyId]);
      const padding=269-publicUsage.public_attempts;
      assert.ok(padding>0 && publicUsage.total_attempts+padding+1<300);
      const lastPublicSlot=await reserveFor(ledger.id,padding);
      try {
        const inviteEmail='last.public.slot@alineo.test';
        const postMention=message=>send(admin,'/api/comments',{objectiveId:objective.id,body:`@[${memberId}] ${message}`});
        const readMention=async response=>{
          const {comment,notified}=await json(response,201);
          assert.equal(notified,1);
          const {rows:[notice]}=await db.query(
            'SELECT id,email_status FROM notifications WHERE company_id=$1 AND recipient_id=$2 AND dedup_key=$3',
            [companyId,memberId,'mention:'+comment.id],
          );
          assert.ok(notice);
          return notice;
        };
        const committedAttempts=async ids=>(await db.query(`
          SELECT action,entity_id FROM audit_logs
          WHERE action IN ('invitation_delivery_attempt','notification_delivery_attempt') AND entity_id=ANY($1::text[])
        `,[ids])).rows;

        const before=fixtures.inbox.length;
        // Wait for both delivery transactions to queue on the shared sender lock.
        const senderLock=[781361075,1];
        await db.query('BEGIN');
        let race;
        try {
          await db.query('SELECT pg_advisory_xact_lock($1::integer,$2::integer)',senderLock);
          race=Promise.allSettled([
            send(manager,'/api/invitations',invitationData(inviteEmail)),
            postMention('Last public email slot.'),
          ]);
          let waiting=0;
          for (let attempt=0; attempt<250 && waiting<2; attempt++) {
            const {rows:[locks]}=await db.query(`
              SELECT count(*)::int AS waiting FROM pg_locks WHERE locktype='advisory'
                AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
                AND classid=$1::oid AND objid=$2::oid AND objsubid=2 AND NOT granted
            `,senderLock);
            waiting=locks.waiting;
            if (waiting<2) await delay(20);
          }
          assert.equal(waiting,2,'Invitation and notification contend for the same PostgreSQL sender lock');
        } finally {
          await db.query('ROLLBACK');
          await race;
        }
        const [inviteResponse,mentionResponse]=(await race).map(outcome=>{
          if (outcome.status==='rejected') throw outcome.reason;
          return outcome.value;
        });
        const {invitation}=await json(inviteResponse,201);
        const notice=await readMention(mentionResponse);
        const invitationWon=invitation.emailDeliveryStatus==='sent';
        assert.equal(invitation.emailDeliveryStatus,invitationWon?'sent':'limited');
        assert.equal(notice.email_status,invitationWon?'in_app_only':'sent');
        assert.deepEqual(await committedAttempts([invitation.id,notice.id]),[invitationWon
          ? {action:'invitation_delivery_attempt',entity_id:invitation.id}
          : {action:'notification_delivery_attempt',entity_id:notice.id}]);
        assert.equal(fixtures.inbox.length,before+1);
        assert.deepEqual(fixtures.inbox.at(-1).Destination.ToAddresses,[invitationWon?inviteEmail:memberEmail]);

        const capped=await readMention(await postMention('Priority workspace at the public email ceiling.'));
        assert.equal(capped.email_status,'in_app_only');
        assert.deepEqual(await committedAttempts([capped.id]),[]);
        assert.equal(fixtures.inbox.length,before+1);
        const {notifications:items}=await json(await member.get('/api/notifications'),200);
        const visible=items.find(item=>item.id===capped.id);
        assert.equal(visible?.emailStatus,'in_app_only');
        assert.match(visible.body,/Priority workspace at the public email ceiling\./);

        const priorityEmail='priority.reserved.slot@alineo.test';
        const {invitation:priority}=await json(await send(admin,'/api/invitations',invitationData(priorityEmail)),201);
        assert.equal(priority.emailDeliveryStatus,'sent');
        assert.deepEqual(await committedAttempts([priority.id]),[{action:'invitation_delivery_attempt',entity_id:priority.id}]);
        assert.equal(fixtures.inbox.length,before+2);
        assert.deepEqual(fixtures.inbox.at(-1).Destination.ToAddresses,[priorityEmail]);
      } finally { await removeReservations(lastPublicSlot); }
      console.log('PASS shared PostgreSQL sender budget and priority invitation capacity with the SES fixture');
    } finally {
      await restart();
      await db.query('DELETE FROM companies WHERE id=$1',[ledger.id]);
    }
  }
  if (output) await writeFile(join(output,'matrix.json'),JSON.stringify(evidence,null,2));
  console.log('PASS actual SES send paths, role/opt-out, exact links, human-authored content, scheduled replay and email capture');
  return evidence;
}

// SES returns a receipt for an accepted request and provides no replay key.
async function verifyEmailRetry({ fixtures, db, admin, member, manager, stranger, objectiveId, restart }) {
  const lookup = async phrase => (await db.query(
    'SELECT id, email_status, email_attempts FROM notifications WHERE entity_id=$1 AND body LIKE $2',
    [objectiveId, '%' + phrase + '%'],
  )).rows[0];
  const postMention = description => admin.post('/api/comments', { data:{
    objectiveId, body:'@[alineo-demo-member] '+description+' '+authored,
  }});
  fixtures.failures.email = true;
  try { await json(await postMention('Known rejection.'),201); }
  finally { fixtures.failures.email = false; }
  const failed = await lookup('Known rejection.');
  assert.equal(failed.email_status,'failed');
  assert.equal(failed.email_attempts,1);
  const path = '/api/notifications/'+failed.id+'/retry';
  assert.equal((await manager.post(path)).status(),404,'A different employee cannot retry');
  if (stranger) assert.equal((await stranger.post(path)).status(),404,'Another company cannot retry');
  const count = fixtures.inbox.length;
  const claimed = await Promise.all([admin.post(path),member.post(path)]);
  assert.deepEqual(claimed.map(response=>response.status()).sort(),[200,409]);
  assert.equal(fixtures.inbox.length,count+1);
  const retried = fixtures.inbox.at(-1);
  const recovered = await lookup('Known rejection.');
  assert.equal(recovered.email_status,'sent');
  assert.equal(recovered.email_attempts,2);
  assert.equal((await member.post(path)).status(),409,'A confirmed delivery cannot be retried');

  fixtures.failures.lostEmailAcknowledgement = true;
  try { await json(await postMention('Lost acknowledgement.'),201); }
  finally { fixtures.failures.lostEmailAcknowledgement = false; }
  const uncertain = await lookup('Lost acknowledgement.');
  assert.equal(uncertain.email_status,'failed','Existing sender cannot distinguish a lost acknowledgement');
  assert.equal(uncertain.email_attempts,1);
  assert.equal(fixtures.inbox.length,count+2,'Provider accepted the request once');
  await restart();
  assert.deepEqual(await lookup('Lost acknowledgement.'),uncertain);
  assert.equal(fixtures.inbox.length,count+2,'App restart never replays the uncertain delivery');
  return retried;
}
