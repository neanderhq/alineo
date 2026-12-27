import assert from 'node:assert/strict';

// Every save here gets a made-up answer, held back until the test sends it, so nothing is written.
const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const REFUSAL = 'Made-up refusal from the test';

async function holdSaves(page, path) {
  const waiting = [];
  let arrived;
  const matches = url => new RegExp(path).test(url.pathname);
  const handler = route => {
    if (route.request().method() === 'GET') return route.fallback();
    waiting.push(route);
    arrived?.();
  };
  await page.route(matches, handler);
  return {
    async request() {
      if (waiting.length) return;
      await new Promise((resolve, reject) => { arrived = resolve; setTimeout(() => reject(new Error('No save was sent')), 5000); });
    },
    async answer(status, body) { await waiting.pop().fulfill(json(status, body)).catch(() => undefined); },
    async stop() { for (const route of waiting.splice(0)) await route.abort().catch(() => undefined); await page.unroute(matches, handler); },
  };
}

/**
 * While a save runs, its form cannot be closed or edited. A refusal, or no answer at all, keeps the text and says so
 * inside the form. When only the refresh after a save fails, the page says it was saved.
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
  const typeIn = (label, value) => async form => { await form.getByLabel(label, { exact: true }).fill(value); return form.getByLabel(label, { exact: true }); };
  const menu = (trigger, item) => async () => { await page.locator(trigger).first().click(); await page.getByRole('menuitem', { name: item, exact: true }).click(); };

  // The real workspace, with one goal waiting for approval and an archived goal and cycle, so every dialog can open.
  await page.clock.install();
  page.setDefaultTimeout(5000);
  let refresh = 'ok';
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
    { name: 'New cycle', path: '/cycles', open: () => button('New cycle').click(), type: typeIn('Name', word), save: 'Create draft cycle', url: '^/api/cycles$', body: { cycle: { id: 'new' } } },
    { name: 'Final reflection', path: '/cycles', open: () => page.getByRole('button', { name: /^(Write|Edit) reflection$/ }).click(), type: typeIn('Final reflection', word), save: 'Save reflection', url: '^/api/cycles/[^/]+$', body: {} },
    { name: 'Close cycle', path: '/cycles', open: () => button('Close cycle').click(), type: form => form.getByRole('textbox').first(), save: 'Close cycle', url: '/close$', body: {} },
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
    { name: 'Create team', path: '/team', open: async () => { await page.getByRole('tab', { name: 'Teams' }).click(); await settle(); await button('Create team').click(); }, type: typeIn('Team name', word), save: 'Create team', url: '^/api/teams$', body: { team: {} } },
    { name: 'Create invitation', path: '/team?tab=invitations', open: () => button('Create invitation').click(), type: typeIn('Email', 'late.answer@example.test'), save: 'Create invitation', url: '^/api/invitations$', body: { invitation: { id: 'x' } } },
    { name: 'Edit user', path: '/team', open: async () => { await page.getByRole('button', { name: /^More actions for member/ }).click(); await page.getByRole('menuitem', { name: 'Edit', exact: true }).click(); }, type: typeIn('Job title', word), save: 'Save changes', url: '^/api/members/', body: { member: {} } },
    { name: 'Deactivate user', path: '/team', open: async () => { await page.getByRole('button', { name: /^More actions for member/ }).click(); await page.getByRole('menuitem', { name: 'Deactivate', exact: true }).click(); }, type: typeIn('Reason (optional)', word), save: 'Deactivate', url: '^/api/members/', body: { member: {} } },
    { name: 'Archive team', path: '/team', open: async () => { await page.getByRole('tab', { name: 'Teams' }).click(); await settle(); await button('Archive').first().click(); }, save: 'Archive team', url: '^/api/teams/', body: {} },
    { name: 'Save report view', path: '/reports', open: () => button('Save as new view').click(), type: typeIn('View name', word), save: 'Save view', url: '^/api/report-views$', noRefresh: true },
    { name: 'Review check-in', path: '/check-in-queue', open: () => page.getByRole('button', { name: 'Review Queue result' }).click(), save: 'Mark reviewed', url: '^/api/check-in-queue$', noRefresh: true },
    { name: 'New workspace', path: '', open: async () => { await page.getByRole('button', { name: /switch or create workspace/ }).filter({ visible: true }).click(); await page.getByRole('menuitem', { name: /Create New Workspace/ }).click(); }, type: typeIn('Workspace / Company Name', word), save: 'Create Workspace', url: '^/api/workspaces$', noRefresh: true },
  ];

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
        await save.click();
        await held.request();
        await held.answer(200, form.body);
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
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await routeWorkspace();
    }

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
      for (const { name, path, url, fields, save } of [
        { name: 'Sign in', path: '/', url: '^/api/auth/sign-in/email$', fields: { 'Email address': 'late@example.test', Password: 'made-up-value' }, save: 'Sign in' },
        { name: 'Reset password', path: '/reset-password?token=made-up', url: '^/api/auth/reset-password$', fields: { 'New password': 'made-up-value', 'Confirm new password': 'made-up-value' }, save: 'Update password' },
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
        check(`${name}: no answer ends with a plain message and keeps the text`, await guest.getByText(/did not answer/).count() === 1 && await first.isEditable() && await first.inputValue() === Object.values(fields)[0]);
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
      await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Goals', exact: true }).or(page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Goals', exact: true })).click();
      await page.waitForURL('**/dashboard/goals');
      for (let step = 0; step < 2; step++) { await page.goBack(); await page.waitForTimeout(700); }
      check('In-page links: Back does not reload the app', await page.evaluate(() => window.sameDocument === true) && page.url().endsWith('/dashboard'));
    });

    await step('Back while saving', async () => {
      // Browser Back can still leave a page while it saves. Its answer must not move the next one.
      await go('');
      await page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Cycles', exact: true }).or(page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('button', { name: 'Cycles', exact: true })).click();
      await page.getByRole('heading', { name: 'Cycles', exact: true, level: 1 }).waitFor();
      const carrying = await holdSaves(page, '/carry-forward$');
      const carry = forms.find(form => form.name === 'Carry forward');
      await carry.open();
      await settle();
      await carry.type(page.getByRole('dialog'));
      await page.getByRole('dialog').getByRole('button', { name: carry.save }).click();
      await carrying.request();
      await page.goBack();
      await page.waitForURL('**/dashboard');
      await settle();
      const picker = visible(page.getByRole('combobox', { name: 'Cycle', exact: true }));
      const selected = await picker.innerText();
      await carrying.answer(200, carry.body);
      await page.waitForTimeout(700);
      check('Back while saving: the late answer does not move the next page', page.url().endsWith('/dashboard') && await picker.innerText() === selected);
      await carrying.stop();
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

    await step('Phone menu', async () => {
      // A confirmation on top of a form locks both.
    await step('Edit and deactivate', async () => {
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

    // Escape closes the phone menu, but not a form that is saving inside it.
      const size = page.viewportSize();
      await page.setViewportSize({ width: 390, height: 844 });
      await go('');
      await button('Open navigation menu').click();
      await settle();
      await page.keyboard.press('Escape');
      await settle();
      check('Phone menu: Escape closes it', await page.getByRole('dialog').count() === 0);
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
