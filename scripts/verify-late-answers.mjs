import assert from 'node:assert/strict';

// Every save here gets a made-up answer, held back until the test sends it, so nothing is written.
const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const REFUSAL = 'Made-up refusal from the test';

async function holdSaves(page, path) {
  const waiting = [];
  let arrived, sent = 0;
  const matches = url => new RegExp(path).test(url.pathname);
  const handler = route => {
    if (route.request().method() === 'GET') return route.fallback();
    waiting.push(route);
    sent++;
    arrived?.();
  };
  await page.route(matches, handler);
  return {
    sent: () => sent,
    body: () => waiting.at(-1).request().postDataJSON(),
    async request() {
      if (waiting.length) return;
      await new Promise((resolve, reject) => { arrived = resolve; setTimeout(() => reject(new Error('No save was sent')), 5000); });
    },
    async answer(status, body) { await waiting.pop().fulfill(json(status, body)).catch(() => undefined); },
    async drop() { for (const route of waiting.splice(0)) await route.abort().catch(() => undefined); },
    async stop() { await this.drop(); await page.unroute(matches, handler); },
  };
}

/**
 * While a save runs, its form cannot be closed or edited. A refusal, or no answer at all, keeps the text and says so
 * inside the form. When only the refresh after a save fails, the page says it was saved. Pressing Save again while
 * the form closes sends nothing, and no way out drops typed text without asking.
 */
export async function verifyLateAnswers({ page, origin, log = () => undefined, only, pagesOnly }) {
  const problems = [];
  const check = (name, passed, detail = '') => { log(`${passed ? 'ok  ' : 'FAIL'} ${name}${detail && !passed ? ': ' + detail : ''}`); if (!passed) problems.push(name); };
  const settle = () => page.waitForTimeout(450);
  const go = async path => {
    await page.goto(origin + '/dashboard' + path);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await settle();
  };
  const button = name => page.getByRole('button', { name, exact: true });
  const LONG_WAIT = 16 * 60_000;
  /** Moves by the sidebar, so Back stays inside the app. */
  const openSidebar = async () => {
    if (await button('Open navigation menu').filter({ visible: true }).count()) { await button('Open navigation menu').click(); await settle(); }
  };
  const press = async name => {
    await openSidebar();
    await page.getByRole('navigation', { name: /^(Primary|Mobile) navigation$/ }).filter({ visible: true }).getByRole('link', { name, exact: true }).click();
  };
  const visit = async name => {
    await press(name);
    await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
    await settle();
  };
  // The browser's own Back button. It never finishes when the page holds it.
  const goBack = async () => { await page.goBack({ timeout: 1000 }).catch(() => undefined); await settle(); };
  const question = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' });
  const startsOnKeep = () => question.getByRole('button', { name: 'Keep editing' }).evaluate(node => node === document.activeElement);
  const answerQuestion = async name => { await question.getByRole('button', { name, exact: true }).click(); await settle(); };
  const typeIn = (label, value) => async form => { await form.getByLabel(label, { exact: true }).fill(value); return form.getByLabel(label, { exact: true }); };
  const menu = (trigger, item) => async () => { await page.locator(trigger).first().click(); await page.getByRole('menuitem', { name: item, exact: true }).click(); };

  // The real workspace, with one goal waiting for approval and an archived goal and cycle, so every dialog can open.
  await page.clock.install();
  page.setDefaultTimeout(5000);
  let refresh = 'ok';
  let changeWorkspace = () => undefined;
  const workspace = url => url.pathname === '/api/workspace';
  const queue = url => url.pathname === '/api/check-in-queue';
  async function routeWorkspace() {
    await page.route(workspace, async route => {
      if (refresh === 'refused') return route.fulfill(json(503, { error: 'Made-up refresh failure' }));
      if (refresh === 'offline') return route.abort();
      const response = await route.fetch();
      const data = await response.json();
      const cycle = data.cycles.find(item => item.status === 'open');
      const goal = cycle.objectives.find(item => item.keyResults.length) ?? cycle.objectives[0];
      Object.assign(goal, { ownerId: data.user.id, canEdit: true, canManage: true, canApprove: true, approvalStatus: 'pending' });
      goal.keyResults[0].canCheckIn = true;
      data.archivedObjectives = cycle.archivedObjectives = [{ ...goal, id: '00000000-0000-4000-8000-00000000a001', title: 'Archived for the test', archivedAt: '2026-01-01T00:00:00Z', keyResults: [] }];
      data.cycles = [cycle, ...data.cycles.filter(item => item !== cycle),
        { ...cycle, id: '00000000-0000-4000-8000-00000000a002', name: 'Archived cycle for the test', objectives: [], archivedAt: '2026-01-01T00:00:00Z' }];
      changeWorkspace(data, goal);
      return route.fulfill({ response, json: data });
    });
    await page.route(queue, route => route.request().method() !== 'GET' ? route.fallback() : route.fulfill(json(200, { items: [{
      id: '00000000-0000-4000-8000-00000000a003', title: 'Queue result', goalId: '00000000-0000-4000-8000-00000000a004', goalTitle: 'Queue goal', ownerId: 'someone',
      ownerName: 'Some One', progress: '40', lastEffectiveDate: null, checkInId: '00000000-0000-4000-8000-00000000a005', stale: true, risk: 'at_risk', reviewed: false,
    }] })));
  }
  await routeWorkspace();

  const goalRow = async () => {
    const show = page.getByRole('button', { name: /^Show key results/ }).first();
    if (await show.count()) await show.click();
    await page.locator('[id^=key-result-actions-]').first().waitFor();
  };
  const word = 'Typed ' + Math.random().toString(36).slice(2, 8);
  const forms = [
    { name: 'New cycle', path: '/cycles', open: () => button('New cycle').click(), type: typeIn('Name', word), save: 'Create draft cycle', keepsDraft: true, url: '^/api/cycles$', body: { cycle: { id: 'new' } } },
    { name: 'Final reflection', path: '/cycles', open: () => page.getByRole('button', { name: /^(Write|Edit) reflection$/ }).click(), type: typeIn('Final reflection', word), save: 'Save reflection', keepsDraft: true, url: '^/api/cycles/[^/]+$', body: {} },
    { name: 'Close cycle', path: '/cycles', open: () => button('Close cycle').click(), type: form => form.getByRole('textbox').first(), save: 'Close cycle', keepsDraft: true, url: '/close$', body: {} },
    { name: 'Restore cycle', path: '/cycles', open: () => button('Restore archived cycle').click(), save: 'Restore cycle', url: '^/api/cycles/[^/]+/restore$', body: {} },
    { name: 'Carry forward', path: '/cycles', open: () => button('Carry forward goals').click(), save: /^Carry forward \d/, url: '/carry-forward$', body: { carried: 1, keyResults: 1 },
      type: async form => {
        // A finished run selects the target cycle, so start from the open one again.
        await form.getByLabel('From cycle').click();
        await page.getByRole('option', { name: /\(open\)$/ }).first().click();
        await form.getByLabel('To cycle (draft or open)').click();
        await page.getByRole('option').first().click();
        await form.getByRole('button', { name: 'Select all', exact: true }).click();
      } },
    { name: 'Create goal', path: '/goals', open: () => button('Create goal').click(), type: async form => { await form.getByLabel('Level', { exact: true }).click(); await page.getByRole('option', { name: 'Company', exact: true }).click(); return typeIn('Title', word)(form); }, save: 'Create goal', url: '^/api/objectives$', body: { objective: {} } },
    { name: 'Edit goal', path: '/goals', open: menu('[id^=goal-actions-]', 'Edit'), type: typeIn('Description', word), save: 'Save goal', url: '^/api/objectives/[^/]+$', body: { objective: {} } },
    { name: 'Add key result', path: '/goals', open: menu('[id^=goal-actions-]', 'Add key result'), type: typeIn('Title', word), save: 'Add key result', url: '^/api/key-results$', body: { keyResult: {} } },
    { name: 'Check-in', path: '/goals', open: async () => { await goalRow(); await menu('[id^=key-result-actions-]', 'Check in')(); }, type: typeIn('Note', word), save: 'Save check-in', url: '/check-ins$', body: { checkIn: {} } },
    { name: 'Request changes', path: '/goals', open: menu('[id^=goal-actions-]', 'Request changes'), type: typeIn('What needs to change', word), save: 'Send request', url: '/approval$', body: {} },
    { name: 'Archive goal', path: '/goals', open: menu('[id^=goal-actions-]', 'Archive'), save: 'Archive goal', url: '^/api/objectives/[^/]+$', body: {} },
    { name: 'Restore goal', path: '/goals', open: async () => { await page.getByRole('button', { name: /^Restore/ }).first().click(); await page.getByRole('dialog').getByRole('button', { name: 'Restore', exact: true }).click(); await settle(); }, save: 'Restore goal', url: '^/api/objectives/[^/]+/restore$', body: {} },
    { name: 'Create team', path: '/team', open: async () => { await page.getByRole('tab', { name: 'Teams' }).click(); await settle(); await button('Create team').click(); }, type: typeIn('Team name', word), save: 'Create team', keepsDraft: true, url: '^/api/teams$', body: { team: {} } },
    { name: 'Create invitation', path: '/team?tab=invitations', open: () => button('Create invitation').click(), type: typeIn('Email', 'late.answer@example.test'), save: 'Create invitation', keepsDraft: true, url: '^/api/invitations$', body: { invitation: { id: 'x' } } },
    { name: 'Edit user', path: '/team', open: async () => { await page.getByRole('button', { name: /^More actions for member/ }).click(); await page.getByRole('menuitem', { name: 'Edit', exact: true }).click(); await page.locator('[role=dialog] [inert]').waitFor({ state: 'detached' }); }, type: typeIn('Job title', word), save: 'Save changes', url: '^/api/members/', body: { member: {} } },
    { name: 'Deactivate user', path: '/team', open: async () => { await page.getByRole('button', { name: /^More actions for member/ }).click(); await page.getByRole('menuitem', { name: 'Deactivate', exact: true }).click(); }, type: typeIn('Reason (optional)', word), save: 'Deactivate', url: '^/api/members/', body: { member: {} } },
    { name: 'Archive team', path: '/team', open: async () => { await page.getByRole('tab', { name: 'Teams' }).click(); await settle(); await button('Archive').first().click(); }, save: 'Archive team', url: '^/api/teams/', body: {} },
    { name: 'Save report view', path: '/reports', open: () => button('Save as new view').click(), type: typeIn('View name', word), save: 'Save view', url: '^/api/report-views$', noRefresh: true },
    { name: 'Review check-in', path: '/check-in-queue', open: () => page.getByRole('button', { name: 'Review Queue result' }).click(), save: 'Mark reviewed', url: '^/api/check-in-queue$', noRefresh: true },
    { name: 'New workspace', path: '', open: async () => { await openSidebar(); await page.getByRole('button', { name: /switch or create workspace/ }).filter({ visible: true }).click(); await page.getByRole('menuitem', { name: /Create New Workspace/ }).click(); }, type: typeIn('Workspace / Company Name', word), save: 'Create Workspace', url: '^/api/workspaces$', noRefresh: true },
  ];

  /** Clicks where Save was and presses Enter until the closing animation ends. The page below is shielded. */
  async function pressUntilClosed(dialogs, spot) {
    await page.evaluate(() => {
      window.shield = event => { if (!(event.target instanceof Element && event.target.closest('[role=dialog], [role=alertdialog]'))) { event.preventDefault(); event.stopImmediatePropagation(); } };
      for (const type of ['pointerdown', 'click', 'keydown']) window.addEventListener(type, window.shield, true);
    });
    for (let press = 0; press < 40 && await dialogs.count(); press++) {
      await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(15);
    }
    await page.evaluate(() => { for (const type of ['pointerdown', 'click', 'keydown']) window.removeEventListener(type, window.shield, true); });
  }

  for (const form of pagesOnly ? [] : forms.filter(form => !only || only.includes(form.name))) {
    refresh = 'ok';
    const held = await holdSaves(page, form.url);
    try {
      await go(form.path);
      const dialogs = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ visible: true });
      const dialog = dialogs.last();
      const save = dialog.getByRole('button', { name: form.save, exact: typeof form.save === 'string' });
      const start = async () => { await form.open(); await dialog.waitFor(); await settle(); return form.type?.(dialog); };
      const field = await start();
      const typed = await field?.inputValue();
      const kept = async () => !field || await field.count() === 1 && await field.inputValue() === typed && await field.isEnabled();

      if (form.type && !form.keepsDraft) {
        await page.keyboard.press('Escape');
        await settle();
        const asked = await question.count() === 1;
        check(`${form.name}: Escape asks before text is lost, starting on Keep editing`, asked && await startsOnKeep());
        if (asked) await answerQuestion('Keep editing');
        else await start();
        check(`${form.name}: Keep editing keeps the text`, asked && await dialogs.count() === 1 && await kept());
      }

      await save.click();
      await held.request();
      await page.waitForTimeout(80);
      check(`${form.name}: cannot be edited while it saves`, !field || await field.isDisabled());
      await page.keyboard.press('Escape');
      await page.mouse.click(4, 4);
      const close = dialog.getByRole('button', { name: 'Close', exact: true });
      if (await dialogs.count() && await close.count()) await close.last().click({ force: true, timeout: 1000 }).catch(() => undefined);
      await settle();
      const stayed = await dialogs.count() === 1;
      check(`${form.name}: cannot be closed while it saves`, stayed);
      if (!stayed) {
        // The bug itself: another form is open by the time the first answer arrives.
        const next = await start().catch(() => { log(`     ${form.name}: its button is off until the answer arrives`); });
        if (!await dialogs.count()) continue;
        const before = await next?.inputValue();
        await held.answer(200, form.body ?? {});
        await page.waitForTimeout(900);
        const open = await dialogs.count() === 1;
        check(`${form.name}: a late answer leaves the next form open`, open);
        if (open && next) check(`${form.name}: a late answer keeps the next form's text`, await next.inputValue() === before);
        continue;
      }

      await held.answer(400, { error: REFUSAL });
      await settle();
      check(`${form.name}: a refusal shows inside the form and keeps the text`, await dialogs.count() === 1 && await dialog.getByText(REFUSAL).count() > 0 && await kept());

      await save.click();
      await held.request();
      await page.clock.fastForward(60_000);
      await settle();
      const unanswered = dialog.getByText(/did not answer|could(n't| not) confirm/i);
      check(`${form.name}: no answer ends with a plain message and keeps the text`, await dialogs.count() === 1 && await unanswered.count() > 0 && await kept());
      if (form.noRefresh || !await unanswered.count()) continue;

      for (const failure of ['refused', 'offline']) {
        if (!await dialogs.count()) await start();
        refresh = failure;
        const people = url => /^\/api\/(members|teams|invitations)$/.test(url.pathname);
        const failPeople = route => route.request().method() !== 'GET' ? route.fallback() : failure === 'refused' ? route.fulfill(json(503, {})) : route.abort();
        await page.route(people, failPeople);
        const spot = await save.boundingBox();
        const before = held.sent();
        await save.click();
        await held.request();
        await held.answer(200, form.body);
        await pressUntilClosed(dialogs, spot);
        check(`${form.name}: pressing again while it closes saves once`, held.sent() === before + 1, `${held.sent() - before} saves`);
        await held.drop();
        await page.waitForTimeout(900);
        const said = page.getByText(/could not refresh/i).filter({ visible: true });
        check(`${form.name}: a ${failure} refresh still says it was saved`, await said.count() > 0 && await dialogs.count() === 0);
        await page.unroute(people, failPeople);
        refresh = 'ok';
      }
    } catch (error) {
      check(`${form.name}: finished`, false, error.message.split('\n').slice(0, 3).join(' '));
    } finally {
      await held.stop();
    }
  }

  if (!only) await verifyPages();

  async function verifyPages() {
    const visible = locator => locator.filter({ visible: true });
    const noAnswer = visible(page.getByText(/did not answer|could(n't| not) (be )?confirm|unconfirmed|could not be loaded|could not preview/i));
    /** One save on a page, held: locked, then no answer keeps the text, then a good save whose refresh fails. */
    async function pageForm({ name, url, field, save, success, saved, before = async () => undefined, refreshFails }) {
      const held = await holdSaves(page, url);
      try {
        await before();
        const typed = await field().inputValue();
        await save().click();
        await held.request();
        await page.waitForTimeout(80);
        check(`${name}: cannot be edited while it saves`, await field().isDisabled() || !await field().isEditable());
        await page.clock.fastForward(60_000);
        await settle();
        check(`${name}: no answer ends with a plain message and keeps the text`, await noAnswer.count() > 0 && await field().inputValue() === typed && await field().isEditable());
        if (!success) return;
        refresh = refreshFails ? 'offline' : 'ok';
        await save().click();
        await held.request();
        await held.answer(200, success);
        await page.waitForTimeout(700);
        check(`${name}: ${refreshFails ? 'a failed refresh still says it was saved' : 'a save is confirmed'}`, await visible(page.getByText(saved)).count() > 0 && await noAnswer.count() === 0);
      } catch (error) {
        check(`${name}: finished`, false, error.message.split('\n').slice(0, 3).join(' '));
      } finally {
        refresh = 'ok';
        await held.stop();
      }
    }

    /** One check that breaks is reported, and the rest still run. */
    async function step(name, run) {
      try { await run(); } catch (error) { check(`${name}: finished`, false, error.message.split('\n').slice(0, 3).join(' ')); }
      refresh = 'ok';
      changeWorkspace = () => undefined;
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await routeWorkspace();
    }

    const theirs = dialog => dialog.getByLabel('The other person’s version');
    const heldNotice = page.getByText(/This page stays open until it finishes/);
    const headingFocused = () => page.evaluate(() => document.activeElement === document.querySelector('main h1'));
    const openSwitcher = async () => { await openSidebar(); await page.getByRole('button', { name: /switch or create workspace/ }).filter({ visible: true }).click(); await settle(); };
    const createWorkspace = () => page.getByRole('menuitem', { name: /Create New Workspace/ }).click();
    const batchBox = () => page.getByRole('checkbox', { name: /^Include/ }).first();
    /** A page with unsaved entries and its sidebar in reach, one Back away from Goals. */
    const startBatch = async () => {
      await go('/goals');
      await page.getByRole('link', { name: /batch/i }).first().click();
      await page.waitForURL('**/check-in-batch');
      await settle();
      await batchBox().click();
    };
    const stillAsks = async name => {
      if (await page.getByRole('dialog').count()) { await page.keyboard.press('Escape'); await settle(); }
      await goBack();
      const asked = await question.count() === 1 && page.url().endsWith('/check-in-batch');
      if (asked) await answerQuestion('Keep editing');
      check(`${name}: the next way out still asks`, asked && await batchBox().isChecked());
    };

    const comment = () => page.getByRole('combobox', { name: 'Add a comment' });
    await pageForm({
      name: 'Goal comment', url: '^/api/comments$', field: comment, save: () => button('Post comment'),
      before: async () => {
        await go('/goals');
        await menu('[id^=goal-actions-]', 'Edit')();
        await page.getByRole('dialog').getByRole('button', { name: /^Comments/ }).click();
        await comment().fill(word);
      },
      success: { comment: { id: 'c1', authorId: 'x', authorName: 'Some One', body: word, createdAt: '2026-01-01T00:00:00Z', mentions: [] }, notified: 1 }, saved: 'Notified 1 person.',
    });
    await step('Posting a comment', async () => {
      const postingHeld = await holdSaves(page, '^/api/comments$');
      await comment().fill(word);
      await button('Post comment').click();
      await postingHeld.request();
      await page.keyboard.press('Escape');
      await settle();
      check('Goal comment: its drawer cannot be closed while it posts', await page.getByRole('dialog').count() === 1);
      await postingHeld.stop();
    });

    await pageForm({
      name: 'Goal import', url: '^/api/imports/okrs$', field: () => page.getByLabel('OKR CSV'), save: () => button('Preview import'),
      before: async () => { await go('/goals'); await button('Import and export CSV').click(); await page.getByLabel('OKR CSV').fill(word); },
      success: { plannedObjectives: 2, plannedKeyResults: 3 }, saved: 'Preview ready: 2 goals, 3 key results.',
    });
    await step('Goal import', async () => {
      const importing = await holdSaves(page, '^/api/imports/okrs$');
      await button('Import goals').click();
      await importing.request();
      refresh = 'offline';
      await importing.answer(200, { committed: true });
      await page.waitForTimeout(700);
      check('Goal import: a failed refresh still says it was saved', await visible(page.getByText(/Goals imported\. We could not refresh/)).count() === 1);
      refresh = 'ok';
      await importing.stop();
    });

    const batchValue = () => page.getByLabel(/^Value for/).first();
    await pageForm({
      name: 'Batch check-in preview', url: '^/api/check-in-batches$', field: batchValue, save: () => button('Preview batch'),
      before: async () => {
        await go('/check-in-batch');
        const boxes = page.getByRole('checkbox', { name: /^Include/ });
        for (let index = 0; !await batchValue().count(); index++) {
          await boxes.nth(index).click();
          if (!await batchValue().count() || await batchValue().getAttribute('type') !== 'number') { await boxes.nth(index).click(); }
        }
      },
      success: { rows: [{ id: 'r', title: 'Previewed result', value: 5, progress: 5, confidence: 'on_track', wouldBeCurrent: true }] }, saved: 'Previewed result',
    });
    await step('Batch check-ins', async () => {
      const batch = await holdSaves(page, '^/api/check-in-batches$');
      await button('Confirm check-ins').click();
      await batch.request();
      await page.keyboard.press('Escape');
      await settle();
      check('Batch check-ins: cannot be closed while they save', await page.getByRole('dialog').count() === 1);
      refresh = 'offline';
      await batch.answer(200, { receipt: { count: 1 } });
      await page.waitForTimeout(700);
      check('Batch check-ins: a failed refresh still says they were saved', await visible(page.getByText(/Saved 1 check-in\. We could not refresh/)).count() === 1);
      refresh = 'ok';
      await batch.stop();
    });

    const csv = () => page.getByLabel('Or paste CSV');
    await pageForm({
      name: 'User import preview', url: '^/api/imports/employees$', field: csv, save: () => button('Preview changes'),
      before: async () => { await go('/team'); await button('Add users').click(); await page.getByRole('radio', { name: 'Import from CSV' }).click(); await csv().fill(word); },
    });
    await step('Add users', async () => {
      const invites = await holdSaves(page, '^/api/invitations$');
      await page.getByRole('radio', { name: 'Add manually' }).click();
      await page.getByLabel('Email addresses').fill('late.answer@example.test');
      await button('Add to staged list').click();
      await button('Add 1 users').click();
      await invites.request();
      await page.clock.fastForward(60_000);
      await settle();
      check('Add users: no answer keeps the person in the list', await visible(page.getByText(/Creation is unconfirmed/)).count() === 1 && await button('Remove staged late.answer@example.test').isEnabled());
      await invites.stop();
    });

    await step('Signed-out forms', async () => {
      const signedOut = await page.context().browser().newContext();
      const guest = await signedOut.newPage();
      await guest.clock.install();
      for (const { name, path, url, fields, save, message = /did not answer/ } of [
        { name: 'Sign in', path: '/', url: '^/api/auth/sign-in/email$', fields: { 'Email address': 'late@example.test', Password: 'made-up-value' }, save: 'Sign in' },
        { name: 'Reset password', path: '/reset-password?token=made-up', url: '^/api/auth/reset-password$', fields: { 'New password': 'made-up-value', 'Confirm new password': 'made-up-value' }, save: 'Update password', message: /may already have changed.*try the new password/ },
      ]) {
        await guest.goto(origin + path);
        const first = guest.getByLabel(Object.keys(fields)[0], { exact: true });
        for (const [label, value] of Object.entries(fields)) await guest.getByLabel(label, { exact: true }).fill(value);
        const held = await holdSaves(guest, url);
        await guest.getByRole('button', { name: save, exact: true }).click();
        await held.request();
        check(`${name}: cannot be edited while it runs`, !await first.isEditable());
        await guest.clock.fastForward(60_000);
        await guest.waitForTimeout(450);
        check(`${name}: no answer ends with a plain message and keeps the text`, await guest.getByText(message).count() === 1 && await first.isEditable() && await first.inputValue() === Object.values(fields)[0]);
        await held.stop();
      }
      await signedOut.close();
    });

    await step('Report filters', async () => {
      // A slow answer must not put back filters changed since it was asked.
      const views = url => url.pathname === '/api/report-views';
      const view = { id: 'v1', name: 'Made-up view', filters: { view: 'all', status: 'all', confidence: 'all', q: '', overdueOnly: 'false', staleOnly: 'false', includeArchived: 'false', cycleId: 'all' } };
      await page.route(views, route => route.fulfill(json(200, { views: [view] })));
      await go('/reports');
      const viewPicker = page.getByLabel('Saved report views');
      const cyclePicker = page.getByRole('combobox', { name: 'Report cycle' });
      const choose = async (picker, option) => { await picker.click(); await page.getByRole('option').filter({ hasText: option }).first().click(); await settle(); };
      await choose(viewPicker, 'Made-up view');
      await choose(cyclePicker, /^(?!All cycles)/);
      const first = await cyclePicker.innerText();
      const replacing = await holdSaves(page, '^/api/report-views/v1$');
      await button('Replace filters').click();
      await replacing.request();
      await choose(cyclePicker, 'All cycles');
      await replacing.answer(200, { view: { ...view, filters: { ...view.filters, cycleId: 'made-up' } } });
      await settle();
      check('Report filters: a late answer keeps the newer filters', first !== 'All cycles' && await cyclePicker.innerText() === 'All cycles');
      await replacing.stop();
      await page.unroute(views);
    });

    await step('In-page links', async () => {
      // A link to a place on the same page must not make a later Back reload the app.
      await go('/goals');
      await go('');
      await page.evaluate(() => { window.sameDocument = true; });
      await page.locator('main a[href^="#"]').first().click();
      await press('Goals');
      await page.waitForURL('**/dashboard/goals');
      for (let step = 0; step < 2; step++) { await page.goBack(); await page.waitForTimeout(700); }
      check('In-page links: Back does not reload the app', await page.evaluate(() => window.sameDocument === true) && page.url().endsWith('/dashboard'));
    });

    await step('Back while saving', async () => {
      // Back waits like every other way out, so the answer is always seen. The browser cannot be stopped twice
      // in a row, so on the second press the address changes first and has to be put back.
      await go('/team');
      await visit('Goals');
      const edit = forms.find(form => form.name === 'Edit goal');
      await edit.open();
      await settle();
      const dialog = page.getByRole('dialog');
      const field = await edit.type(dialog);
      const saving = await holdSaves(page, edit.url);
      await dialog.getByRole('button', { name: edit.save }).click();
      await saving.request();
      for (const turn of ['first', 'second']) {
        if (turn === 'second') await page.evaluate(() => Object.defineProperty(NavigateEvent.prototype, 'cancelable', { get: () => false }));
        await goBack();
        check(`Back while saving: the ${turn} press says why`, await page.getByText(/^Still saving\./).count() === 1);
        check(`Back while saving: the ${turn} press stays on the page`, page.url().endsWith('/dashboard/goals') && await dialog.count() === 1 && await question.count() === 0);
      }
      await saving.answer(400, { error: REFUSAL });
      await settle();
      check('Back while saving: the refusal is seen', await dialog.getByText(REFUSAL).count() === 1 && await field.inputValue() === word);
      await goBack();
      check('Back with unsaved text: asks', await question.count() === 1 && page.url().endsWith('/dashboard/goals'));
      await answerQuestion('Discard changes');
      await page.waitForURL('**/dashboard/team');
      check('Back with unsaved text: Discard changes goes back', await dialog.count() === 0);
      await saving.stop();
    });

    await step('Every way out', async () => {
      await go('/team');
      await visit('Goals');
      for (const name of ['Create goal', 'Add key result', 'Check-in']) {
        const form = forms.find(form => form.name === name);
        const dialog = page.getByRole('dialog');
        await form.open();
        await settle();
        await page.keyboard.press('Escape');
        await settle();
        check(`${name}: closes at once when nothing was typed`, await question.count() === 0 && await dialog.count() === 0);
        await form.open();
        await settle();
        const field = await form.type(dialog);
        const typed = await field.inputValue();
        for (const [way, leave] of Object.entries({
          Cancel: () => dialog.getByRole('button', { name: 'Cancel', exact: true }).click(),
          'the X': () => dialog.getByRole('button', { name: 'Close', exact: true }).click(),
          'an outside click': () => page.mouse.click(4, 4),
          Back: goBack,
        })) {
          // A form as wide as a phone has no outside.
          if (way === 'an outside click' && await dialog.evaluate(node => node.contains(document.elementFromPoint(4, 4)))) continue;
          await leave();
          await settle();
          const asked = await question.count() === 1;
          check(`${name}: ${way} asks, starting on Keep editing`, asked && await startsOnKeep());
          if (!asked) throw new Error(`${way} left ${name}`);
          await page.keyboard.press('Enter');
          await settle();
          check(`${name}: ${way}, then Keep editing, changes nothing`, await question.count() === 0 && await field.inputValue() === typed && page.url().endsWith('/dashboard/goals'));
        }
        await page.keyboard.press('Escape');
        await settle();
        await answerQuestion('Discard changes');
        check(`${name}: Discard changes closes it`, await dialog.count() === 0 && await question.count() === 0);
      }
    });

    await step('Leaving batch check-ins', async () => {
      await go('/team');
      await visit('Goals');
      await page.getByRole('link', { name: /batch/i }).first().click();
      await page.waitForURL('**/check-in-batch');
      await settle();
      await page.getByRole('checkbox', { name: /^Include/ }).first().click();
      for (const [way, leave] of Object.entries({
        Back: goBack,
        'the sidebar': () => press('Team'),
        'its own link': () => page.locator('main a[href="/dashboard/goals"]').first().click(),
      })) {
        await leave();
        await settle();
        check(`Batch check-ins: ${way} asks`, await question.count() === 1 && page.url().endsWith('/check-in-batch'));
        await answerQuestion('Keep editing');
        if (await page.getByRole('dialog').count()) { await page.keyboard.press('Escape'); await settle(); }
        check(`Batch check-ins: ${way}, then Keep editing, keeps the entries`, await page.getByRole('checkbox', { name: /^Include/ }).first().isChecked());
      }
      await page.locator('main a[href="/dashboard/goals"]').first().click();
      await settle();
      await answerQuestion('Discard changes');
      await page.waitForURL('**/dashboard/goals');
      await visit('Team');
      check('Batch check-ins: after leaving, nothing asks again', await question.count() === 0);
    });

    await step('Exits that fail', async () => {
      const signOut = async () => { await page.getByRole('button', { name: /^Account menu for/ }).click(); await page.getByRole('menuitem', { name: 'Sign out' }).click(); await settle(); };
      await page.route(workspace, async route => { const response = await route.fetch(); const data = await response.json(); return route.fulfill({ response, json: { ...data, workspaces: [data.company, { ...data.company, id: 'other', name: 'Other workspace' }] } }); });
      await startBatch();
      const leaving = await holdSaves(page, '^/api/auth/sign-out$');
      await signOut();
      await answerQuestion('Discard changes');
      await leaving.request();
      await leaving.answer(500, {});
      await settle();
      await stillAsks('A failed sign-out');
      await leaving.stop();

      await startBatch();
      await openSwitcher();
      await page.getByRole('menuitem').first().click();
      await settle();
      const asked = await question.count();
      check('The current workspace: choosing it asks nothing', !asked);
      if (asked) await answerQuestion('Discard changes');
      await stillAsks('The current workspace');

      await startBatch();
      await openSwitcher();
      const switching = await holdSaves(page, '^/api/workspaces/switch$');
      await page.getByRole('menuitem', { name: /Other workspace/ }).click();
      await settle();
      await answerQuestion('Discard changes');
      await switching.request();
      await switching.answer(400, { error: REFUSAL });
      await settle();
      await page.keyboard.press('Escape');
      await settle();
      await stillAsks('A refused switch');
      await switching.stop();

      await startBatch();
      await page.evaluate(() => { for (const name of ['go', 'back']) { const real = window.history[name]; window.history[name] = () => { window.history[name] = real; }; } });
      await goBack();
      await answerQuestion('Discard changes');
      await page.waitForTimeout(1200);
      await stillAsks('A move that goes nowhere');
    });

    await step('Create New Workspace', async () => {
      await startBatch();
      const naming = page.getByLabel('Workspace / Company Name');
      await openSwitcher();
      await createWorkspace();
      await settle();
      check('Create New Workspace: asks before it opens', await question.count() === 1 && await naming.count() === 0);
      await answerQuestion('Keep editing');
      if (await page.getByRole('dialog').count()) check('Keep editing in the phone menu: focus stays in the menu', await page.getByRole('dialog').evaluate(node => node.contains(document.activeElement)));
      else check('Keep editing after a menu closed: focus goes to the page heading', await headingFocused());
      if (await page.getByRole('dialog').count()) { await page.keyboard.press('Escape'); await settle(); }
      await openSwitcher();
      await createWorkspace();
      await settle();
      await answerQuestion('Discard changes');
      check('Create New Workspace: opens after Discard changes, ready to type', await naming.evaluate(node => node === document.activeElement));
      await page.keyboard.press('Escape');
      await settle();
      await stillAsks('Create New Workspace, cancelled');
    });

    await step('Back twice', async () => {
      await startBatch();
      await batchBox().focus();
      await goBack();
      await goBack();
      await answerQuestion('Keep editing');
      check('Back twice: Keep editing returns focus to where the person was', await batchBox().evaluate(node => node === document.activeElement));
    });

    await step('Check-in without an answer', async () => {
      const form = forms.find(form => form.name === 'Check-in');
      await go('/goals');
      await form.open();
      await settle();
      const dialog = page.getByRole('dialog');
      await form.type(dialog);
      const held = await holdSaves(page, form.url);
      const save = dialog.getByRole('button', { name: form.save });
      await save.click();
      await held.request();
      const { version } = held.body();
      // The save went through, only its answer was lost, so the refresh brings the next version.
      changeWorkspace = (data, goal) => Object.assign(goal.keyResults[0], { version: version + 1 });
      const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/workspace');
      await page.clock.fastForward(60_000);
      await refreshed;
      await settle();
      await held.drop();
      await save.click();
      await held.request();
      check('Check-in without an answer: trying again sends the first version, so it cannot be saved twice', held.body().version === version, `${held.body().version} after ${version}`);
      await held.answer(409, { error: REFUSAL });
      await dialog.getByText(/may already be saved, so check its history/).waitFor();
      await settle();
      await save.click();
      await held.request();
      check('Check-in without an answer: only a conflict brings the newer version', held.body().version === version + 1);
      await held.stop();
    });

    await step('Goal conflict', async () => {
      await go('/goals');
      await menu('[id^=goal-actions-]', 'Edit')();
      const dialog = page.getByRole('dialog', { name: 'Edit goal' });
      await dialog.getByLabel('Title', { exact: true }).fill(word);
      await dialog.getByLabel('Description', { exact: true }).fill(word);
      await dialog.getByLabel('Status', { exact: true }).click();
      await page.getByRole('option', { name: 'Completed', exact: true }).click();
      await dialog.getByRole('button', { name: /^Privacy/ }).click();
      await settle();
      await dialog.getByRole('combobox', { name: 'Person to add' }).click();
      const person = await page.getByRole('option').first().innerText();
      await page.getByRole('option').first().click();
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      const held = await holdSaves(page, '^/api/objectives/[^/]+$');
      await dialog.getByRole('button', { name: 'Save goal' }).click();
      await held.request();
      const { version } = held.body();
      changeWorkspace = (data, goal) => Object.assign(goal, { version: version + 5, title: 'Renamed elsewhere', status: 'cancelled', dueDate: '2026-12-01', access: [{ userId: data.members.find(member => member.name === person).id, permission: 'editor' }] });
      await held.answer(409, { error: REFUSAL });
      await dialog.getByText(/Your edits are still here\. Review/).waitFor();
      check('Goal conflict: names only the fields both changed, with the other values', (await theirs(dialog).innerText()).replace(/\s+/g, ' ') === `Title: Renamed elsewhere Status: Cancelled Access for ${person}: Editor`, await theirs(dialog).innerText());
      check('Goal conflict: keeps this person’s entries', await dialog.getByLabel('Title', { exact: true }).inputValue() === word);
      await dialog.getByLabel('Title', { exact: true }).fill('Renamed elsewhere');
      check('Goal conflict: a field set to the other value is no longer listed', !(await theirs(dialog).innerText()).includes('Title:') && (await theirs(dialog).innerText()).includes('Status: Cancelled'));
      await held.stop();
    });

    await step('Own earlier save', async () => {
      for (const { name, url, save, open, own } of [
        { name: 'Edit goal', url: '^/api/objectives/[^/]+$', save: 'Save goal', open: menu('[id^=goal-actions-]', 'Edit'), own: goal => goal },
        { name: 'Edit key result', url: '^/api/key-results/[^/]+$', save: 'Save key result', open: async () => { await goalRow(); await menu('[id^=key-result-actions-]', 'Edit key result')(); }, own: goal => goal.keyResults[0] },
      ]) {
        await go('/goals');
        await open();
        const dialog = page.getByRole('dialog', { name });
        await dialog.getByLabel('Title', { exact: true }).fill(word);
        const held = await holdSaves(page, url);
        await dialog.getByRole('button', { name: save }).click();
        await held.request();
        const { version } = held.body();
        // The save went through, only its answer was lost.
        changeWorkspace = (data, goal) => Object.assign(own(goal), { version: version + 1, title: word });
        await page.clock.fastForward(60_000);
        await settle();
        await held.drop();
        await dialog.getByLabel('Title', { exact: true }).fill(`${word} again`);
        await dialog.getByRole('button', { name: save }).click();
        await held.request();
        await held.answer(409, { error: REFUSAL });
        const alert = dialog.getByRole('alert');
        await alert.getByText(/Check the fields|Review the updated fields/).waitFor();
        check(`${name}: after a lost answer, says that it may be their own earlier save`, await alert.getByText(/may be your own earlier save/).count() === 1 && await dialog.getByText(/someone else|other person|you both/i).count() === 0, await alert.innerText());
        check(`${name}: after a lost answer, still shows the saved value`, await dialog.getByLabel('The saved version').innerText() === `Title: ${word}`);
        await held.stop();
      }
    });

    await step('Private parent', async () => {
      changeWorkspace = (data, goal) => Object.assign(goal, { parentObjectiveId: null, parentRestricted: true });
      await go('/goals');
      await menu('[id^=goal-actions-]', 'Edit')();
      const dialog = page.getByRole('dialog', { name: 'Edit goal' });
      const parent = dialog.getByLabel('Aligned to', { exact: true });
      check('Private parent: is shown without its name', await parent.innerText() === 'Private goal');
      await parent.click();
      await page.getByRole('option', { name: 'Not aligned', exact: true }).click();
      const held = await holdSaves(page, '^/api/objectives/[^/]+$');
      await dialog.getByRole('button', { name: 'Save goal' }).click();
      await held.request();
      const { version } = held.body();
      check('Private parent: choosing Not aligned is sent', JSON.stringify(held.body()) === JSON.stringify({ version, parentObjectiveId: null }), JSON.stringify(held.body()));
      changeWorkspace = (data, goal) => Object.assign(goal, { version: version + 5, parentObjectiveId: null, parentRestricted: true });
      await held.answer(409, { error: REFUSAL });
      await dialog.getByText(/Your edits are still here\. Review/).waitFor();
      check('Private parent: a conflict lists it, since it may be another one', await theirs(dialog).count() === 1 && await theirs(dialog).innerText() === 'Aligned to: Private goal');
      check('Private parent: the choice is kept', await parent.innerText() === 'Not aligned');
      await held.stop();
    });

    await step('Previews and imports', async () => {
      for (const { name, path, url, field, open, preview, answer, confirm, running, notice } of [
        { name: 'Goal import', path: '/goals', url: '^/api/imports/okrs$', field: () => page.getByLabel('OKR CSV'), open: () => button('Import and export CSV').click(), preview: 'Preview import',
          answer: { plannedObjectives: 1, plannedKeyResults: 1 }, confirm: () => button('Import goals').click(), running: /^Importing…/, notice: /Still importing goals/ },
        { name: 'User import', path: '/team', url: '^/api/imports/employees$', field: csv, open: async () => { await button('Add users').click(); await page.getByRole('radio', { name: 'Import from CSV' }).click(); }, preview: 'Preview changes',
          answer: { dryRun: true, updated: 1, invited: 0, created: 0, errors: [], rows: [{ row: 2, email: 'made.up@example.test', action: 'update', changes: ['role'] }] },
          confirm: async () => { await button('Review and import').click(); await page.getByRole('alertdialog').getByRole('button').last().click(); }, running: /^Importing…/, notice: /Still importing people/ },
      ]) {
        await go('/reports');
        await visit(path === '/goals' ? 'Goals' : 'Team');
        await open();
        await field().fill(word);
        const held = await holdSaves(page, url);
        await button(preview).click();
        await held.request();
        await goBack();
        const asked = await question.count() === 1;
        check(`${name}: a preview does not hold the page`, asked && await heldNotice.count() === 0);
        if (asked) await answerQuestion('Keep editing');
        await held.answer(200, answer);
        await settle();
        await confirm();
        await held.request();
        await settle();
        check(`${name}: says that it is importing`, await visible(page.getByText(running)).count() === 1);
        await goBack();
        check(`${name}: Back is held and says why`, await visible(page.getByText(notice)).count() === 1 && page.url().endsWith(`/dashboard${path}`));
        await held.answer(400, { error: REFUSAL });
        await settle();
        check(`${name}: the reason goes away when it finishes`, await heldNotice.count() === 0 && await visible(page.getByText(running)).count() === 0);
        await held.stop();
      }
    });

    await step('Nothing to lose', async () => {
      await go('/team');
      await visit('Cycles');
      const edit = page.getByRole('button', { name: /^(Write|Edit) reflection$/ });
      await edit.click();
      await page.getByRole('dialog').getByLabel('Final reflection', { exact: true }).fill(`${word} `);
      const saving = await holdSaves(page, '^/api/cycles/[^/]+$');
      await button('Save reflection').click();
      await saving.request();
      // The save went through, only its answer was lost.
      changeWorkspace = data => { data.cycles[0].finalReflection = word; data.cycles[0].version += 1; };
      await page.clock.fastForward(60_000);
      await settle();
      await saving.stop();
      await page.keyboard.press('Escape');
      await settle();
      check('A draft equal to the saved text: is not called unsaved', await page.getByText(/not saved yet/).count() === 0);
      await goBack();
      check('A draft equal to the saved text: leaving asks nothing', await question.count() === 0 && page.url().endsWith('/dashboard/team'));
      if (await question.count()) await answerQuestion('Discard changes');

      await visit('Cycles');
      await button('New cycle').click();
      await settle();
      const approval = page.getByRole('switch', { name: 'Require goal approval' });
      await approval.click();
      const creating = await holdSaves(page, '^/api/cycles$');
      await button('Create draft cycle').click();
      await creating.request();
      await creating.answer(200, { cycle: { id: 'new' } });
      await page.waitForTimeout(700);
      await creating.stop();
      await button('New cycle').click();
      await settle();
      check('New cycle: starts again after one is created', !await approval.isChecked());
      await goBack();
      check('New cycle: its old choices do not ask', await question.count() === 0 && page.url().endsWith('/dashboard/team'));

      await go('/goals');
      await menu('[id^=goal-actions-]', 'Edit')();
      const dialog = page.getByRole('dialog', { name: 'Edit goal' });
      await dialog.getByRole('button', { name: /^Privacy/ }).click();
      await settle();
      await dialog.getByRole('combobox', { name: 'Person to add' }).click();
      const person = page.getByRole('option').first();
      const name = await person.innerText();
      await person.click();
      await dialog.getByRole('button', { name: 'Add', exact: true }).click();
      await dialog.getByRole('button', { name: `Remove ${name}`, exact: true }).click();
      await page.keyboard.press('Escape');
      await settle();
      check('Goal access: adding and removing a person asks nothing', await question.count() === 0 && await dialog.count() === 0);
    });

    await step('Long jobs', async () => {
      // An import sends its emails one by one, so a minute without an answer is normal.
      const updating = { row: 2, email: 'made.up@example.test', action: 'update', changes: ['role'] };
      const result = { dryRun: true, updated: 1, invited: 0, created: 0, errors: [], rows: [updating] };
      await go('/team');
      await button('Add users').click();
      await page.getByRole('radio', { name: 'Import from CSV' }).click();
      await csv().fill(word);
      let held = await holdSaves(page, '^/api/imports/employees$');
      const start = async () => {
        await button('Preview changes').click();
        await held.request();
        await held.answer(200, result);
        await button('Review and import').click();
        await page.getByRole('alertdialog').getByRole('button').last().click();
        await held.request();
      };
      await start();
      await page.clock.fastForward(5 * 60_000);
      await settle();
      check('User import: still waits after five minutes', await noAnswer.count() === 0 && await visible(page.getByText(/keep this page open/)).count() === 1);
      const reads = [];
      page.on('request', request => { if (request.method() === 'GET') reads.push(new URL(request.url()).pathname); });
      await page.clock.fastForward(LONG_WAIT);
      await settle();
      check('User import: no answer in the end refreshes the lists', await noAnswer.count() === 1 && reads.includes('/api/members') && reads.includes('/api/invitations'));
      await start();
      await page.clock.fastForward(5 * 60_000);
      await held.answer(200, { ...result, dryRun: false, deliveries: [{ email: updating.email, status: 'unknown', error: 'Made-up delivery result' }] });
      await settle();
      check('User import: a slow answer still shows the result for each person', await page.getByText(/Made-up delivery result/).count() === 1);
      await held.stop();

      await go('/cycles');
      held = await holdSaves(page, '^/api/reminders/sweep$');
      const run = page.getByRole('button', { name: /reminders now/i });
      await run.click();
      await held.request();
      await page.clock.fastForward(5 * 60_000);
      await settle();
      check('Reminders: still wait after five minutes', await noAnswer.count() === 0 && await run.isDisabled());
      reads.length = 0;
      await page.clock.fastForward(LONG_WAIT);
      await settle();
      check('Reminders: no answer in the end refreshes the page', await noAnswer.count() > 0 && reads.includes('/api/workspace'));
      await held.stop();

      await go('/goals');
      await button('Import and export CSV').click();
      await page.getByLabel('OKR CSV').fill(word);
      held = await holdSaves(page, '^/api/imports/okrs$');
      await button('Preview import').click();
      await held.request();
      await held.answer(200, { plannedObjectives: 1, plannedKeyResults: 1 });
      await button('Import goals').click();
      await held.request();
      await page.clock.fastForward(5 * 60_000);
      await settle();
      check('Goal import: still waits after five minutes', await noAnswer.count() === 0);
      reads.length = 0;
      await page.clock.fastForward(LONG_WAIT);
      await settle();
      check('Goal import: no answer in the end refreshes the goals', await noAnswer.count() > 0 && reads.includes('/api/workspace'));
      await held.stop();
    });

    await step('Reflections', async () => {
      const cyclePicker = page.getByRole('combobox', { name: 'Cycle', exact: true });
      const unsaved = page.getByText(/not saved yet/);
      const edit = page.getByRole('button', { name: /^(Write|Edit) reflection$/ });
      const field = page.getByRole('dialog').getByLabel('Final reflection', { exact: true });
      changeWorkspace = data => { const [open] = data.cycles; data.cycles.splice(1, 0, { ...open, id: '00000000-0000-4000-8000-00000000a006', name: 'Second cycle for the test', objectives: [], finalReflection: '' }); };
      const choose = async name => { await cyclePicker.click(); await page.getByRole('option', { name }).first().click(); await settle(); };
      await go('/cycles');
      const first = (await cyclePicker.innerText()).trim();
      await edit.click();
      await field.fill(word);
      await page.keyboard.press('Escape');
      await settle();
      check('Reflections: closing says the draft is kept', await unsaved.count() === 1);
      await choose(/Second cycle for the test/);
      check('Reflections: another cycle has no draft', await unsaved.count() === 0);
      await choose(first);
      check('Reflections: the draft is still there after changing cycle', await unsaved.count() === 1);
      await edit.click();
      check('Reflections: its text is still there after changing cycle', await field.inputValue() === word);
      const saving = await holdSaves(page, '^/api/cycles/[^/]+$');
      await page.getByRole('dialog').getByRole('button', { name: 'Save reflection' }).click();
      await saving.request();
      refresh = 'offline';
      await saving.answer(200, { cycle: {} });
      await page.waitForTimeout(700);
      check('Reflections: a saved text is not called unsaved when only the refresh failed', await unsaved.count() === 0 && await page.getByText(word, { exact: true }).count() === 1);
      await saving.stop();
    });

    await step('Report figures', async () => {
      await go('/reports');
      const answers = [];
      const reports = url => url.pathname === '/api/reports';
      await page.route(reports, route => { answers.push(route); });
      const updating = page.getByText('Updating the figures for your new filters…');
      check('Report figures: no sign when they are current', await updating.count() === 0);
      await page.getByLabel('Search report goals').fill('goal');
      await settle();
      check('Report figures: old figures show that they are updating', await updating.count() === 1 && await updating.evaluate(node => getComputedStyle(node).opacity === '1') && await page.locator('main [aria-busy=true]').evaluate(node => getComputedStyle(node).opacity === '0.5'));
      await page.unroute(reports);
      for (const route of answers) await route.continue().catch(() => undefined);
      await updating.waitFor({ state: 'hidden' });
    });

    await step('Edit user', async () => {
      await go('/team');
      const members = url => url.pathname === '/api/members';
      let answer = 'hold', waiting;
      await page.route(members, async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        if (answer === 'fail') return route.abort();
        if (answer === 'hold') await new Promise(resolve => { waiting = resolve; });
        const response = await route.fetch();
        const data = await response.json();
        for (const member of data.members) member.jobTitle = 'Changed elsewhere';
        return route.fulfill({ response, json: data });
      });
      await page.getByRole('button', { name: /^More actions for member/ }).click();
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      await settle();
      const editor = page.getByRole('dialog', { name: 'Edit User' });
      const job = page.locator('#edit-job-title');
      const locked = editor.locator('[inert]');
      check('Edit user: waits for current details', await locked.count() === 1 && await editor.getByRole('button', { name: 'Save changes' }).isDisabled());
      answer = 'fail';
      waiting?.();
      await settle();
      check('Edit user: opens with the newer details', await locked.count() === 0 && await job.inputValue() === 'Changed elsewhere');
      await page.keyboard.press('Escape');
      await settle();
      check('Edit user: closes at once when nothing was typed', await editor.count() === 0);
      await page.getByRole('button', { name: /^More actions for member/ }).click();
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      await settle();
      check('Edit user: says when the current details could not be loaded', await editor.getByText(/could not be loaded/).count() > 0 && await locked.count() === 1);
      answer = 'send';
      await editor.getByRole('button', { name: 'Try again' }).click();
      await locked.waitFor({ state: 'detached' });
      check('Edit user: Try again opens the form', await job.inputValue() === 'Changed elsewhere');
    });

    await step('Key result conflict', async () => {
      await go('/goals');
      await goalRow();
      await menu('[id^=key-result-actions-]', 'Edit key result')();
      const dialog = page.getByRole('dialog', { name: 'Edit key result' });
      await dialog.getByLabel('Title').fill(word);
      const held = await holdSaves(page, '^/api/key-results/[^/]+$');
      const save = dialog.getByRole('button', { name: 'Save key result' });
      await save.click();
      await held.request();
      const { version } = held.body();
      changeWorkspace = (data, goal) => Object.assign(goal.keyResults[0], { version: version + 5, target: '4321', title: 'Renamed elsewhere' });
      await held.answer(409, { error: REFUSAL });
      await dialog.getByText(/Your edits are still here\. Review/).waitFor();
      check('Key result conflict: names the field both changed, with the other value', await theirs(dialog).innerText() === 'Title: Renamed elsewhere');
      check('Key result conflict: keeps the typed title and shows the newer target', await dialog.getByLabel('Title').inputValue() === word && await dialog.getByLabel('Target').inputValue() === '4321');
      await save.click();
      await held.request();
      check('Key result conflict: saving again sends only this person’s change', JSON.stringify(held.body()) === JSON.stringify({ version: version + 5, title: word }), JSON.stringify(held.body()));
      await held.stop();
    });

    await step('Check-in queue', async () => {
      // Failed refreshes keep what a page already shows.
      await go('/check-in-queue');
      await page.getByRole('button', { name: 'Review Queue result' }).click();
      const refusing = await holdSaves(page, '^/api/check-in-queue$');
      await button('Mark reviewed').click();
      await refusing.request();
      const queueDown = route => route.request().method() === 'GET' ? route.abort() : route.fallback();
      await page.route(queue, queueDown);
      await refusing.answer(409, { error: REFUSAL });
      await page.waitForTimeout(700);
      check('Check-in queue: a failed refresh keeps the list', await page.getByRole('button', { name: 'Review Queue result' }).count() === 1);
      await page.unroute(queue, queueDown);
      await refusing.stop();
    });

    await step('A saving form', async () => {
      // A lock also covers menus, and focus comes back to where the person was.
      await go('/team?tab=invitations');
      await button('Create invitation').click();
      await page.getByLabel('Email', { exact: true }).fill('late.answer@example.test');
      const inviting = await holdSaves(page, '^/api/invitations$');
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Create invitation' }).press('Enter');
      await inviting.request();
      const role = await dialog.getByLabel('Role').boundingBox();
      await page.mouse.click(role.x + role.width / 2, role.y + role.height / 2);
      await settle();
      check('A saving form: its menus stay shut', await page.getByRole('option').count() === 0 && await dialog.count() === 1);
      check('A saving form: focus stays inside it', await dialog.evaluate(node => node.contains(document.activeElement)));
      await inviting.answer(400, { error: REFUSAL });
      await settle();
      check('A refused form: focus returns to its button', await dialog.getByRole('button', { name: 'Create invitation' }).evaluate(node => node === document.activeElement));
      await inviting.stop();
    });

    await step('Edit and deactivate', async () => {
      // A confirmation on top of a form locks both.
      await go('/team');
      await forms.find(form => form.name === 'Edit user').open();
      const editor = page.getByRole('dialog', { name: 'Edit User' });
      await editor.getByLabel('Status').click();
      await page.getByRole('option', { name: 'Inactive', exact: true }).click();
      await editor.getByLabel('Reason (optional)').fill(word);
      await editor.getByRole('button', { name: 'Save changes' }).click();
      const held = await holdSaves(page, '^/api/members/');
      const confirm = page.getByRole('alertdialog');
      await confirm.getByRole('button', { name: 'Deactivate and save' }).click();
      await held.request();
      await page.keyboard.press('Escape');
      await settle();
      check('Edit and deactivate: neither dialog can be closed while it saves', await confirm.count() === 1);
      await held.answer(400, { error: REFUSAL });
      await settle();
      await confirm.getByRole('button', { name: 'Go back' }).click();
      await settle();
      check('Edit and deactivate: a refusal keeps the text', await editor.getByText(REFUSAL).count() === 1 && await editor.getByLabel('Reason (optional)').inputValue() === word);
    });

    await step('Phone menu', async () => {
      // Escape closes the phone menu, but not a form that is saving inside it.
      const size = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await go('');
      await button('Open navigation menu').click();
      await settle();
      await page.keyboard.press('Escape');
      await settle();
      check('Phone menu: Escape closes it', await page.getByRole('dialog').count() === 0);
      await go('/goals');
      await button('Create goal').click();
      await settle();
      const title = page.getByRole('dialog').getByLabel('Title', { exact: true });
      check('Phone form: the area around Cancel does not cover the fields', await title.evaluate(node => { const box = node.getBoundingClientRect(); return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === node; }));
      await go('');
      await button('Open navigation menu').click();
      await settle();
      await forms.at(-1).open();
      const naming = page.getByLabel('Workspace / Company Name');
      await naming.fill(word);
      const creating = await holdSaves(page, '^/api/workspaces$');
      await button('Create Workspace').click();
      await creating.request();
      await page.keyboard.press('Escape');
      await settle();
      check('New workspace on a phone: cannot be closed while it saves', await naming.count() === 1);
      await creating.stop();
      if (size) await page.setViewportSize(size);
    });

    await step('Switching workspace', async () => {
      // Switching reloads the page, so nothing can be started and typed into until it answers.
      const other = async route => { const response = await route.fetch(); const data = await response.json(); return route.fulfill({ response, json: { ...data, workspaces: [data.company, { ...data.company, id: 'other', name: 'Other workspace' }] } }); };
      await page.route(workspace, other);
      await go('');
      await openSidebar();
      await page.getByRole('button', { name: /switch or create workspace/ }).filter({ visible: true }).click();
      const switching = await holdSaves(page, '^/api/workspaces/switch$');
      await page.getByRole('menuitem', { name: /Other workspace/ }).click();
      await switching.request();
      await page.keyboard.press('Escape');
      await settle();
      check('Switching workspace: the page waits for the answer', await page.getByRole('dialog', { name: /Switching to Other workspace/ }).count() === 1);
      await page.clock.fastForward(60_000);
      await settle();
      check('Switching workspace: no answer says so and can be closed', await page.getByRole('dialog', { name: 'Workspace not switched' }).count() === 1);
      await switching.stop();
      await page.unroute(workspace, other);
    });

  }

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  assert.deepEqual(problems, [], 'Late, refused and missing answers leave every form safe');
  console.log(`PASS: ${forms.length} forms stay open and unchanged while saving, keep text without an answer, and say when only the refresh failed.`);
}
