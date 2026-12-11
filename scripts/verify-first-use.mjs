import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createFixtureIdentity, enableFixtureSchedule, enrollFixturePassword, expireFixtureInvitationCooldown, fixtureAuth, fixtureEmailCode } from './native-fixtures.mjs';
import { handler as runScheduledCallback } from '../lambda/reminder-sweep.mjs';

const company='Prairie Signal', owner='Avery Finch', contributor='Robin Vale';
const adminEmail='avery.launch@alineo.test', memberEmail='robin.launch@alineo.test';
const password='Alineo-isolated-first-use-only!';
const goalTitle='Prepare field onboarding', resultTitle='Complete five onboarding reviews';

async function read(response,status=200) {
  assert.equal(response.status(),status,await response.text());
  return response.json();
}
async function size(page) {
  assert.deepEqual(await page.evaluate(() => [innerWidth,document.documentElement.scrollWidth]),[375,375]);
}
async function capture(page,name) {
  const folder=process.env.ALINEO_FIRST_USE_CAPTURE_DIRECTORY;
  if (!folder) return;
  await mkdir(folder,{recursive:true});
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({path:join(folder,name+'.png'),animations:'disabled'});
  if (process.env.ALINEO_FIRST_USE_VIDEO_DIRECTORY) await page.waitForTimeout(650);
}
function post(page,origin,path,data) {
  return page.request.post(origin+path,{headers:{origin},data});
}
async function openSignup(page,origin) {
  await page.goto(origin);
  await page.getByRole('button',{name:'Sign in',exact:true}).first().press('Enter');
  await page.getByRole('tab',{name:'Sign up',exact:true}).press('Enter');
  await page.locator('#signup-email').waitFor();
}
async function typeCredentials(page,email,secret) {
  await page.getByLabel('Email address',{exact:true}).fill(email);
  await page.getByLabel('Password',{exact:true}).fill(secret);
}

export async function verifyFirstUse({browser,origin,db,fixtures}) {
  for (const table of ['companies','"user"','objectives','okr_cycles']) {
    assert.equal((await db.query('SELECT count(*)::int AS count FROM '+table)).rows[0].count,0,'First-use database starts empty');
  }
  const videoDir=process.env.ALINEO_FIRST_USE_VIDEO_DIRECTORY;
  const recording=videoDir ? {recordVideo:{dir:videoDir,size:{width:1440,height:960}}} : {};
  const desktop=await browser.newContext({viewport:{width:1440,height:960},...recording});
  const phone=await browser.newContext({viewport:{width:375,height:812},...recording});
  try {
    const admin=await desktop.newPage();
    // The same public entry and app form are used on a measured phone.
    const initialPhone=await phone.newPage();
    await openSignup(initialPhone,origin);
    await size(initialPhone);
    await capture(initialPhone,'phone-first-signup');
    await initialPhone.close();

    await openSignup(admin,origin);
    await admin.getByLabel('Full name',{exact:true}).fill(owner);
    await admin.locator('#signup-email').fill(adminEmail);
    const oldPassword = `Fictional-former-${randomUUID()}`;
    const historicProfile = randomUUID();
    await db.query('INSERT INTO "user" (id,name,email,email_verified) VALUES ($1,$2,$3,true)',[historicProfile,owner,adminEmail]);
    const pendingIdentity = await fixtureAuth().createUser({ email: adminEmail, password: oldPassword, displayName: owner, emailVerified: false });
    await capture(admin,'desktop-first-signup');
    await admin.getByRole('button',{name:'Create account',exact:true}).press('Enter');
    await admin.getByText('If this email can be used, we’ll send a link to choose your password.',{exact:true}).waitFor();
    assert.equal((await admin.request.get(origin+'/api/workspace')).status(),401);
    const unverifiedSignIn = await post(admin,origin,'/api/auth/sign-in/email',{email:adminEmail,password:oldPassword});
    const rejectedSignIn = await post(admin,origin,'/api/auth/sign-in/email',{email:adminEmail,password:password+'-wrong'});
    assert.equal(unverifiedSignIn.status(),401);
    assert.equal(rejectedSignIn.status(),401);
    assert.deepEqual(await unverifiedSignIn.json(),await rejectedSignIn.json());
    assert.equal(unverifiedSignIn.headers()['set-cookie'],undefined);
    assert.equal(rejectedSignIn.headers()['set-cookie'],undefined);
    await fixtureAuth().updateUser(pendingIdentity.uid,{emailVerified:true});
    const legacyVerification = await post(admin,origin,'/api/auth/sign-in/email',{email:adminEmail,password:oldPassword});
    assert.equal(legacyVerification.status(),403);
    assert.equal(legacyVerification.headers()['set-cookie'],undefined);
    const ownerMail = fixtures.inbox.find(message=>message.Destination.ToAddresses.includes(adminEmail));
    const passwordLink = ownerMail?.Content.Simple.Body.Text.Data.match(/http[^\s<>]+\/reset-password#token=[^\s<>]+/)?.[0];
    assert.ok(passwordLink,'The mailbox receives an enrollment link on the app origin');
    const enrollmentPage = await desktop.newPage();
    await enrollmentPage.goto(passwordLink);
    await enrollmentPage.getByLabel('New password',{exact:true}).fill(password);
    await enrollmentPage.getByLabel('Confirm new password',{exact:true}).fill(password);
    await enrollmentPage.getByRole('button',{name:'Update password',exact:true}).click();
    await enrollmentPage.waitForURL(origin+'/?reset=success');
    await enrollmentPage.close();
    const formerSignIn = await post(admin,origin,'/api/auth/sign-in/email',{email:adminEmail,password:oldPassword});
    assert.equal(formerSignIn.status(),401);
    assert.equal(formerSignIn.headers()['set-cookie'],undefined);
    await typeCredentials(admin,adminEmail,password);
    await admin.getByRole('dialog').getByRole('button',{name:'Sign in',exact:true}).press('Enter');
    await admin.getByRole('heading',{name:'Create your workspace',exact:true}).waitFor();
    assert.equal((await db.query('SELECT managed_uid FROM "user" WHERE id=$1',[historicProfile])).rows[0].managed_uid,pendingIdentity.uid);
    const name=admin.getByLabel('Workspace name',{exact:true});
    await name.and(admin.locator(':focus')).waitFor();
    await name.fill(company);
    await capture(admin,'desktop-workspace-setup');
    await admin.setViewportSize({width:375,height:812});
    await size(admin);
    const createWorkspace=admin.getByRole('button',{name:'Create workspace',exact:true});
    await name.press('ControlOrMeta+a');
    await name.pressSequentially('  ');
    await name.press('Tab');
    await createWorkspace.and(admin.locator(':focus')).waitFor();
    await createWorkspace.press('Enter');
    await admin.getByRole('alert').getByText(/workspace name/i).waitFor();
    assert.equal(await name.inputValue(),'  ');
    await capture(admin,'phone-workspace-error');
    await createWorkspace.press('Shift+Tab');
    await name.and(admin.locator(':focus')).waitFor();
    await name.press('ControlOrMeta+a');
    await name.pressSequentially(company);
    await capture(admin,'phone-workspace-setup');
    await name.press('Tab');
    await createWorkspace.and(admin.locator(':focus')).waitFor();
    await createWorkspace.press('Enter');
    await admin.getByRole('heading',{name:'Home',exact:true}).waitFor();
    await admin.getByText('Start with your first goal',{exact:true}).waitFor();
    await size(admin);
    await admin.setViewportSize({width:1440,height:960});
    await capture(admin,'desktop-first-workspace');
    const ws=await read(await admin.request.get(origin+'/api/workspace'));
    const companyId=ws.company.id, cycle=ws.cycles[0];
    assert.equal(ws.company.role,'admin');
    assert.equal(ws.company.name,company);
    assert.equal(cycle.status,'open');
    assert.equal(ws.cycles.length,1);
    assert.equal((await read(await post(admin,origin,'/api/workspaces',{name:company,first:true}))).company.id,companyId);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM companies')).rows[0].count,1,'Retry produced no duplicate workspace');

    await admin.getByRole('link',{name:'Invite a contributor',exact:true}).press('Enter');
    await admin.locator('#invite-email').fill(memberEmail);
    await admin.locator('#invite-name').fill(contributor);
    await admin.locator('#invite-manager').press('Enter');
    await admin.getByRole('option',{name:new RegExp(owner)}).press('Enter');
    await capture(admin,'desktop-first-invite');
    const sent=admin.waitForResponse(response => response.url().endsWith('/api/invitations') && response.request().method()==='POST');
    await admin.getByRole('button',{name:'Create invitation',exact:true}).press('Enter');
    const invitation=await read(await sent,201);
    assert.equal(invitation.invitation.emailDeliveryStatus,'sent');
    const email=fixtures.inbox.find(message=>message.Destination.ToAddresses.includes(memberEmail));
    assert.ok(email && email.ConfigurationSetName==='alineo-fixture');
    const link=email.Content.Simple.Body.Text.Data.match(/http[^\s]+\/invite\?token=[^\s]+/)?.[0];
    assert.ok(link,'Disposable SES inbox received a real invitation link');
    const token=new URL(link).searchParams.get('token');
    assert.equal((await post(admin,origin,'/api/invitations/accept',{token})).status(),403,'Wrong signed-in identity cannot join');
    fixtures.failures.email=true;
    const failedInvite=await read(await post(admin,origin,'/api/invitations',{email:'fallback.launch@alineo.test',name:'Delivery Fixture',role:'member'}),201);
    assert.equal(failedInvite.invitation.emailDeliveryStatus,'failed');
    fixtures.failures.email=false;
    const resendPath='/api/invitations/'+failedInvite.invitation.id+'/resend';
    const limited=await read(await post(admin,origin,resendPath,{}));
    assert.equal(limited.invitation.emailDeliveryStatus,'limited');
    assert.equal(limited.inviteUrl,failedInvite.inviteUrl);
    await expireFixtureInvitationCooldown(db,failedInvite.invitation.id);
    const resend=await read(await post(admin,origin,resendPath,{}));
    assert.equal(resend.invitation.emailDeliveryStatus,'sent');
    const recoveredMail=fixtures.inbox.find(item=>item.Destination.ToAddresses.includes('fallback.launch@alineo.test'));
    assert.ok(recoveredMail);
    const recoveryLink=recoveredMail.Content.Simple.Body.Text.Data.match(/http[^\s]+\/invite\?token=[^\s]+/)?.[0];
    assert.ok(recoveryLink);
    const rejectedToken=new URL(recoveryLink).searchParams.get('token');
    const fallbackEmail='fallback.launch@alineo.test';
    await createFixtureIdentity(fallbackEmail,password,'Delivery Fixture');
    await enrollFixturePassword(origin,fallbackEmail,password);
    const reader=await browser.newContext();
    try {
      const invitee=await reader.newPage();
      await read(await post(invitee,origin,'/api/auth/sign-in/email',{email:fallbackEmail,password}));
      await db.query("UPDATE invitations SET expires_at=now()-interval '1 day' WHERE id=$1",[failedInvite.invitation.id]);
      assert.equal((await post(invitee,origin,'/api/invitations/accept',{token:rejectedToken})).status(),410);
      assert.equal((await invitee.request.get(origin+'/api/workspace')).status(),401);
      await expireFixtureInvitationCooldown(db,failedInvite.invitation.id);
      assert.equal((await read(await post(admin,origin,resendPath,{}))).invitation.emailDeliveryStatus,'sent');
      const freshMail=fixtures.inbox.findLast(item=>item.Destination.ToAddresses.includes(fallbackEmail));
      const freshLink=freshMail.Content.Simple.Body.Text.Data.match(/http[^\s]+\/invite\?token=[^\s]+/)?.[0];
      const freshToken=new URL(freshLink).searchParams.get('token');
      assert.notEqual(freshToken,rejectedToken);
      const revoked=await admin.request.delete(origin+'/api/invitations/'+failedInvite.invitation.id,{headers:{origin}});
      assert.ok(revoked.ok(),await revoked.text());
      assert.equal((await post(invitee,origin,'/api/invitations/accept',{token:freshToken})).status(),410);
      const beforeManual=fixtures.inbox.length;
      const manual=await read(await post(admin,origin,'/api/invitations',{email:fallbackEmail,name:'Delivery Fixture',role:'member'}),201);
      const staleManualToken=new URL(manual.inviteUrl).searchParams.get('token');
      await db.query("UPDATE invitations SET status='expired',expires_at=now()-interval '1 day' WHERE id=$1",[manual.invitation.id]);
      const manualPath='/api/invitations/'+manual.invitation.id+'/resend';
      const renewedManual=await read(await post(admin,origin,manualPath,{}));
      assert.equal(renewedManual.invitation.emailDeliveryStatus,'limited');
      assert.equal(fixtures.inbox.length,beforeManual);
      const manualToken=new URL(renewedManual.inviteUrl).searchParams.get('token');
      assert.notEqual(manualToken,staleManualToken);
      assert.equal((await post(invitee,origin,'/api/invitations/accept',{token:staleManualToken})).status(),404);
      assert.ok((await post(invitee,origin,'/api/invitations/accept',{token:manualToken})).ok());
    } finally { await reader.close(); }

    const member=await phone.newPage();
    await member.goto(link);
    await member.getByText('Join '+company,{exact:true}).waitFor();
    await size(member);
    await capture(member,'phone-invite-entry');
    await member.getByRole('button',{name:'Create account and join',exact:true}).press('Enter');
    await member.getByRole('status').getByText(/send a link to choose your password/i).waitFor();
    const memberEnrollment = await fixtureEmailCode(memberEmail,'PASSWORD_RESET');
    await read(await post(member,origin,'/api/auth/reset-password',{token:memberEnrollment.oobCode,newPassword:password}));
    await member.locator('#invite-login-password').fill(password);
    await member.getByRole('button',{name:'Sign in and join',exact:true}).press('Enter');
    await member.getByRole('heading',{name:'Home',exact:true}).waitFor();
    const view=await read(await member.request.get(origin+'/api/workspace'));
    assert.equal(view.company.id,companyId);
    assert.equal(view.company.role,'member');
    assert.equal(view.cycles[0].id,cycle.id);
    assert.equal((await read(await post(member,origin,'/api/invitations/accept',{token}))).companyId,companyId);
    assert.equal((await post(member,origin,'/api/invitations',{email:'other@alineo.test',role:'admin'})).status(),403);
    assert.equal((await post(member,origin,'/api/reminders/sweep',{enableDaily:true})).status(),403);
    await capture(member,'phone-invite-accepted');

    await member.getByRole('link',{name:'Open goals',exact:true}).press('Enter');
    await member.getByRole('heading',{name:'Goals',exact:true}).waitFor();
    await member.getByRole('button',{name:'List view',exact:true}).press('Enter');
    await member.getByRole('button',{name:'Create goal',exact:true}).press('Enter');
    const editor=member.getByRole('dialog',{name:'Create goal',exact:true});
    const titleField=editor.getByLabel('Title',{exact:true});
    await titleField.and(member.locator(':focus')).waitFor();
    await titleField.fill(goalTitle);
    await editor.getByRole('button',{name:'Create goal',exact:true}).press('Enter');
    await editor.waitFor({state:'hidden'});
    await capture(member,'phone-first-goal');
    await member.getByRole('button',{name:'Actions for '+goalTitle,exact:true}).press('Enter');
    await member.getByRole('menuitem',{name:'Add key result',exact:true}).press('Enter');
    const result=member.getByRole('dialog',{name:'Add key result',exact:true});
    await result.locator('#kr-title').fill(resultTitle);
    await result.locator('#kr-baseline').fill('0');
    await result.locator('#kr-target').fill('5');
    await result.locator('#kr-current').fill('0');
    await result.getByRole('button',{name:'Add key result',exact:true}).press('Enter');
    await result.waitFor({state:'hidden'});
    const show=member.getByRole('button',{name:'Show key results for '+goalTitle,exact:true});
    await show.press('Enter');
    const rowAction=member.getByRole('button',{name:'Actions for key result '+resultTitle,exact:true});
    await rowAction.press('Enter');
    await member.getByRole('menuitem',{name:'Check in',exact:true}).press('Enter');
    const checkin=member.getByRole('dialog',{name:'Check in',exact:true});
    await checkin.locator('#check-in-value').fill('2');
    await checkin.getByRole('button',{name:'At risk',exact:true}).press('Enter');
    await checkin.locator('#check-in-note').fill('Two reviews completed.');
    await size(member);
    await capture(member,'phone-first-checkin');
    await checkin.getByRole('button',{name:'Save check-in',exact:true}).press('Enter');
    await checkin.waitFor({state:'hidden'});
    await member.reload();
    const companyView=await read(await member.request.get(origin+'/api/workspace'));
    const goal=companyView.cycles.find(item=>item.id===cycle.id).objectives.find(item=>item.title===goalTitle);
    assert.equal(goal.level,'individual');
    const kr=goal.keyResults.find(item=>item.title===resultTitle);
    assert.equal(Number(kr.current),2);
    assert.equal(kr.confidence,'at_risk');
    await member.getByRole('button',{name:'List view',exact:true}).press('Enter');
    await member.getByRole('button',{name:'Show key results for '+goalTitle,exact:true}).press('Enter');
    await rowAction.press('Enter');
    await member.getByRole('menuitem',{name:'History',exact:true}).press('Enter');
    await member.getByRole('dialog',{name:'Check-in history'}).getByText('Two reviews completed.',{exact:true}).waitFor();
    await capture(member,'phone-first-history');

    await admin.goto(origin+'/dashboard/check-in-queue');
    await admin.getByRole('button',{name:'Review '+resultTitle,exact:true}).press('Enter');
    await admin.getByRole('button',{name:'Mark reviewed',exact:true}).press('Enter');
    await admin.getByText('Check-in reviewed.',{exact:true}).waitFor();
    await capture(admin,'desktop-first-manager-review');
    const queue=await read(await admin.request.get(origin+'/api/check-in-queue?cycleId='+cycle.id));
    assert.equal(queue.items.find(item=>item.id===kr.id).reviewed,true);
    assert.equal((await member.request.get(origin+'/api/check-in-queue?cycleId='+cycle.id)).status(),403);
    const report=await read(await admin.request.get(origin+'/api/reports?cycleId='+cycle.id));
    assert.ok(report.goals.some(item=>item.id===goal.id && item.progress===40));

    assert.equal((await post(admin,origin,'/api/reminders/sweep',{enableDaily:true})).status(),403);
    fixtures.failures.schedule=true;
    assert.equal((await enableFixtureSchedule(origin)).status,502);
    fixtures.failures.schedule=false;
    for (const repeated of [false,true]) {
      const configured=await enableFixtureSchedule(origin);
      assert.equal(configured.status,200,await configured.clone().text());
      assert.equal((await configured.json()).status,'enabled');
      assert.equal(fixtures.schedules.size,1,`fixture repeated: ${repeated}`);
    }
    assert.equal(fixtures.schedules.size,1);
    const schedule=[...fixtures.schedules.values()][0];
    assert.equal(schedule.ScheduleExpression,'cron(0 9 * * ? *)');
    const initial=await enableFixtureSchedule(origin,{runInitialSweep:true});
    assert.equal(initial.status,200,await initial.clone().text());
    assert.equal((await initial.json()).status,'enabled');
    assert.equal(fixtures.schedules.size,2);
    const first=[...fixtures.schedules.values()].find(item=>item.ScheduleExpression.startsWith('at('));
    assert.ok(first);
    assert.equal(first.ActionAfterCompletion,'DELETE');
    assert.deepEqual(first.Target,schedule.Target);
    const previous=process.env.ALINEO_SWEEP_URL;
    process.env.ALINEO_SWEEP_URL=origin+'/api/reminders/sweep';
    try {
      await assert.rejects(runScheduledCallback({token:'a'.repeat(64)}));
      assert.deepEqual(await runScheduledCallback(JSON.parse(schedule.Target.Input)),{status:'completed'});
    } finally { if (previous===undefined) delete process.env.ALINEO_SWEEP_URL; else process.env.ALINEO_SWEEP_URL=previous; }

    // Native recovery exercises the provider inbox and old-password denial.
    const mailBudget='alineo.password-mail';
    await db.query(`INSERT INTO verification(id,identifier,value,expires_at)
      VALUES($1,$1,'15',now()+interval '15 minutes')
      ON CONFLICT(id) DO UPDATE SET value=excluded.value,expires_at=excluded.expires_at`,[mailBudget]);
    const acceptedEnrollment='enrollment-cap-accepted-'+randomUUID()+'@example.test';
    const limitedEnrollment='enrollment-cap-limited-'+randomUUID()+'@example.test';
    for(const email of [acceptedEnrollment,limitedEnrollment]){
      await read(await post(member,origin,'/api/auth/sign-up/email',{email,name:'Enrollment capacity fixture'}),202);
    }
    const passwordMailCount=email=>fixtures.inbox.filter(mail=>mail.Destination.ToAddresses.includes(email)
      && mail.Content.Simple.Subject.Data==='Choose your Alineo password').length;
    assert.equal(passwordMailCount(acceptedEnrollment),1);
    assert.equal(passwordMailCount(limitedEnrollment),0);
    await read(await post(member,origin,'/api/recovery-link',{email:limitedEnrollment}));
    await read(await post(member,origin,'/api/auth/request-password-reset',{email:limitedEnrollment}));
    assert.equal(passwordMailCount(limitedEnrollment),0,'Pending identities cannot use the recovery reserve');
    const memberUid=(await fixtureAuth().getUserByEmail(memberEmail)).uid;
    const memberMailKey='alineo.password-mail:'+createHash('sha256').update(memberUid).digest('hex');
    await db.query("UPDATE verification SET expires_at=now()-interval '1 second' WHERE id=$1",[memberMailKey]);
    const recoveryMail=()=>passwordMailCount(memberEmail);
    const beforeRecovery=recoveryMail();
    const recovery=await read(await post(member,origin,'/api/recovery-link',{email:memberEmail}));
    const repeated=await Promise.all([
      post(member,origin,'/api/recovery-link',{email:memberEmail}),
      post(member,origin,'/api/auth/request-password-reset',{email:memberEmail}),
      post(member,origin,'/api/auth/sign-up/email',{email:memberEmail,name:'Member fixture'}),
    ]);
    assert.deepEqual(await read(repeated[0]),recovery);
    await read(repeated[1]);
    await read(repeated[2],202);
    assert.equal(recoveryMail(),beforeRecovery+1);
    const code=await fixtureEmailCode(memberEmail,'PASSWORD_RESET');
    const newPassword='Alineo-isolated-recovered-only!';
    const secondDevice=await browser.newContext();
    try {
      const device=await secondDevice.newPage();
      await read(await post(device,origin,'/api/auth/sign-in/email',{email:memberEmail,password}));
      const appSession=(await secondDevice.cookies(origin)).find(cookie=>cookie.name==='alineo.session');
      assert.ok(appSession);
      await read(await post(member,origin,'/api/auth/reset-password',{token:code.oobCode,newPassword}));
      const revoked=await fixtureAuth().getUserByEmail(memberEmail);
      assert.ok(revoked.tokensValidAfterTime);
      // Exercise the provider's equal-second boundary deterministically on the other device.
      const digest=createHash('sha256').update(appSession.value).digest('hex');
      const revokedAt=new Date(revoked.tokensValidAfterTime).toISOString();
      const affected=await db.query('UPDATE session SET created_at=$1::timestamp WHERE id=$2',[revokedAt,digest]);
      assert.equal(affected.rowCount,1);
      assert.equal((await device.request.get(origin+'/api/workspace')).status(),401,'Same-second app session was revoked');
      assert.equal((await admin.request.get(origin+'/api/workspace')).status(),200,'Unrelated session remains active');
      assert.equal((await post(member,origin,'/api/auth/reset-password',{token:code.oobCode,newPassword})).status(),400);
      assert.equal((await post(member,origin,'/api/auth/sign-in/email',{email:memberEmail,password})).status(),401);
      await read(await post(member,origin,'/api/auth/sign-in/email',{email:memberEmail,password:newPassword}));
    } finally { await secondDevice.close(); }
    assert.equal((await read(await member.request.get(origin+'/api/workspace'))).company.id,companyId);
    const identity=await fixtureAuth().getUserByEmail(memberEmail);
    await fixtureAuth().updateUser(identity.uid,{disabled:true});
    assert.equal((await member.request.get(origin+'/api/workspace')).status(),401,'Existing app cookie obeys native disablement');
    assert.equal((await post(member,origin,'/api/auth/sign-in/email',{email:memberEmail,password:newPassword})).status(),401);
    console.log('PASS Alineo first use: empty DB, native mailbox verification, one named workspace, SES invite receipt and retry, phone contributor history, manager review, role boundaries, native schedule and recovery.');
  } finally {
    await desktop.close();
    await phone.close();
  }
}
