import assert from 'node:assert/strict';

/** Light and dark: the switch, the remembered choice, the older saved choice and the computer's setting. */
export async function verifyTheme({ page, origin }) {
  page.setDefaultTimeout(20000);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  // Notes the mode as soon as there is a body, so before anything is painted.
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      window.darkAtFirst = document.documentElement.classList.contains('dark');
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  const home = async () => {
    await page.goto(origin + '/dashboard');
    await page.getByRole('main').getByRole('heading', { level: 1 }).waitFor();
  };
  const isDark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
  const atFirst = () => page.evaluate(() => window.darkAtFirst);
  const saved = () => page.evaluate(() => [localStorage.getItem('theme'), localStorage.getItem('okr-theme')]);
  const item = name => page.getByRole('menuitem', { name, exact: true });
  const person = page.getByRole('button', { name: /^User menu for / });
  // By keyboard. The menu stays open after a change, and Escape gives focus back.
  const change = async (name, next) => {
    assert.equal(await page.getByRole('menuitem', { name: /theme$/ }).count(), 0, 'The switch is only in the user menu');
    await person.press('Enter');
    await item(name).press('Enter');
    await item(next).waitFor();
    await page.keyboard.press('Escape');
    await person.and(page.locator(':focus')).waitFor();
  };

  await home();
  await page.evaluate(() => { localStorage.removeItem('theme'); localStorage.setItem('okr-theme', 'dark'); });
  await home();
  assert.deepEqual(await saved(), ['dark', null], 'A choice saved by an earlier version moves over');
  assert.equal(await atFirst(), true, 'It applies before the first paint');

  await change('Light theme', 'Dark theme');
  assert.equal(await isDark(), false, 'The switch turns on light mode');
  await home();
  assert.equal(await atFirst(), false, 'Light mode is remembered');
  await change('Dark theme', 'Light theme');
  assert.equal(await isDark(), true, 'The switch turns on dark mode');
  await home();
  assert.equal(await atFirst(), true, 'Dark mode is remembered');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark', 'Browser controls are dark');

  await page.goto(origin + '/no-such-page');
  await page.getByText('This page could not be found.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(10, 10, 10)', 'A missing page is dark too');

  await home();
  await page.evaluate(() => localStorage.removeItem('theme'));
  await home();
  assert.equal(await atFirst(), false, 'Without a choice the page follows the computer');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
  console.log('PASS: light and dark follow the switch, the saved choice and the computer, before the first paint.');
}
