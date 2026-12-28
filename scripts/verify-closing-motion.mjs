import assert from 'node:assert/strict';

/** Closes each kind of overlay while it still opens. It must play its closing motion to the end before it goes. */
export async function verifyClosingMotion({ page, origin }) {
  page.setDefaultTimeout(20000);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // Animations and timers run ten times slower, so Escape always arrives during the opening, also on a busy machine.
  await page.addInitScript(() => {
    const setTimer = window.setTimeout;
    window.setTimeout = (run, delay = 0, ...values) => setTimer(run, delay * 10, ...values);
  });
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Animation.enable');
  await devtools.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
  const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
  const overlays = [
    { name: 'Menu', path: '/goals', open: () => button(/^Account menu for/).click(), shown: '[data-motion="popup"]', leaves: ['ui-pop-out'] },
    { name: 'Dialog', path: '/cycles', open: () => button('New cycle').click(), shown: '[data-motion="dialog"]', leaves: ['ui-dialog-out', 'ui-fade-out'] },
    { name: 'Drawer', path: '/goals', open: () => button('Create goal').click(), shown: '[data-motion="drawer"]', leaves: ['ui-drawer-out', 'ui-fade-out'] },
    { name: 'Phone menu', path: '/goals', width: 390, open: () => button('Open menu').click(), shown: '[data-side-drawer]', leaves: ['side-out', 'ui-fade-out'] },
  ];
  const failures = [];
  for (const { name, path, width = 1440, open, shown, leaves } of overlays) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(origin + '/dashboard' + path);
    await page.getByRole('main').getByRole('heading', { level: 1 }).waitFor();
    await page.evaluate(() => {
      window.finishedMotions = [];
      document.addEventListener('animationend', ({ target, animationName }) => {
        if (target.matches(':is([data-motion], [data-side-drawer], [data-side-overlay])[data-state="closed"]')) window.finishedMotions.push(animationName);
      }, true);
    });
    await open();
    await page.waitForFunction(part => document.querySelector(part + '[data-state="open"]')
      ?.getAnimations().some(animation => animation.playState === 'running' && animation.currentTime > 0), shown);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector(':is([data-motion="popup"], [data-motion="dialog"], [data-motion="drawer"], [data-motion="overlay"], [data-side-drawer], [data-side-overlay])'));
    const finished = await page.evaluate(() => window.finishedMotions);
    const missing = leaves.filter(animation => !finished.includes(animation));
    if (missing.length) failures.push(`${name}: left without finishing ${missing.join(' and ')}`);
  }
  await devtools.detach();
  assert.deepEqual(failures, []);
  console.log('PASS: a menu, dialog, drawer and phone menu closed while opening each leave with their closing motion.');
}
