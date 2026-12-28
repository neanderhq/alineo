import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { captureGalleryWorkflows, signInToDemoHome } from './verify-workflows.mjs';

const exec = promisify(execFile);
const day = '2026-12-09';
const date = new Date(day + 'T12:00:00Z');
const viewport = { width: 1440, height: 960 };
export const galleryNames = Object.freeze(['cover', 'check-in-queue', 'saved-report-view', 'batch-check-ins']);
const host = '127.0.0.1';

async function freePort() {
  const listener = createServer().listen(0, host);
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitForApp(app, origin, signal) {
  for (let attempt = 0; attempt < 120; attempt++) {
    signal.throwIfAborted();
    assert.ok(app.exitCode === null && app.signalCode === null, 'The built Alineo app exited before it became ready');
    const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.ok) return;
    await delay(250, undefined, { signal });
  }
  throw new Error('The built Alineo app did not become ready');
}

async function newGalleryPage(browser, origin, storageState) {
  const context = await browser.newContext({
    viewport, storageState, deviceScaleFactor: 1, locale: 'en-US',
    timezoneId: 'UTC', colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  await context.route('**/*', route => (
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort()
  ));
  await context.addInitScript(() => {
    // Keep browser rendering deterministic without replacing cryptographic randomness.
    let state = 1;
    Math.random = () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(date);
  page.setDefaultTimeout(20000);
  return page;
}

async function screenshot(page, name, origin) {
  assert.equal(new URL(page.url()).origin, origin);
  assert.match(new URL(page.url()).pathname, /^\/dashboard(?:\/|$)/);
  if (name === 'saved-report-view' || name === 'batch-check-ins') {
    await page.locator('button[aria-label="Notifications 1"]').waitFor();
  }
  const fontsLoaded = await page.evaluate(async () => {
    const fonts = await Promise.all([400, 500, 600].map(weight => document.fonts.load(weight + ' 16px Inter', 'Alineo')));
    await document.fonts.ready;
    return fonts.every(faces => faces.length > 0 && faces.every(face => face.status === 'loaded'));
  });
  assert.ok(fontsLoaded, 'The bundled Inter font must be available');
  const visibleText = await page.locator('body').innerText();
  assert.doesNotMatch(visibleText, /\bloading\b|could not load|something went wrong|sign in|@/i);
  assert.equal(await page.getByRole('main').getByRole('alert').count(), 0, name + ' contains an alert');
  assert.equal(await page.getByRole('dialog').getByRole('alert').count(), 0, name + ' contains a dialog alert');
  const png = await page.screenshot({ animations: 'disabled', caret: 'hide', scale: 'css' });
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [viewport.width, viewport.height], name + ' dimensions');
  return png;
}

async function main() {
  // Next reads these files even with a clean process environment.
  for (const file of ['.env', '.env.local', '.env.production', '.env.production.local']) {
    const exists = await lstat(file).then(() => true, error => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    });
    assert.ok(!exists, 'Run the gallery in a clean checkout without ' + file);
  }
  const { chromium, request } = await import('playwright');
  const { default: pg } = await import('pg');
  const { createFixtureIdentity, startNativeFixtures } = await import('./native-fixtures.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'alineo-gallery-'));
  const controller = new AbortController();
  const { signal } = controller;
  let app, appExited, browser, db, fixtures, stopPostgres;
  const clients = [];
  const cancel = () => {
    controller.abort(new Error('Gallery interrupted'));
    void browser?.close().catch(() => {});
  };
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const environment = {
      PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: directory,
      TZ: 'UTC', LANG: 'C.UTF-8', CI: 'true', NEXT_TELEMETRY_DISABLED: '1',
      CIRCLE_NODE_TOTAL: '2',
    };
    const run = async (command, args, env = environment) => {
      const { stdout } = await exec(command, args, { env, timeout: 240000, maxBuffer: 4 * 1024 * 1024, signal });
      process.stdout.write(stdout);
    };
    const { stdout: bindir } = await exec('pg_config', ['--bindir'], { env: environment, signal })
      .catch(() => { throw new Error('Gallery requires the runner’s PostgreSQL server tools (pg_config, initdb, pg_ctl)'); });
    await run('pnpm', ['build']);
    const pgTool = tool => join(bindir.trim(), tool);
    const pgData = join(directory, 'postgres');
    const passwordFile = join(directory, 'postgres-password');
    const pgPassword = randomBytes(24).toString('hex');
    await writeFile(passwordFile, pgPassword + '\n', { mode: 0o600 });
    const pgPort = await freePort();
    await run(pgTool('initdb'), ['-D', pgData, '-U', 'gallery', '--pwfile', passwordFile, '--auth=scram-sha-256', '--no-locale', '--encoding=UTF8']);
    signal.throwIfAborted();
    stopPostgres = () => exec(pgTool('pg_ctl'), ['-D', pgData, '-m', 'fast', '-w', 'stop'], { env: environment, timeout: 30000 });
    await exec(pgTool('pg_ctl'), ['-D', pgData, '-l', join(directory, 'postgres.log'), '-o',
      `-h ${host} -p ${pgPort} -k ''`, '-w', 'start'], { env: environment, timeout: 65000 })
      .catch(async error => {
        const running = await lstat(join(pgData, 'postmaster.pid')).then(() => true, () => false);
        if (!running) stopPostgres = undefined;
        throw error;
      });
    const databaseUrl = `postgresql://gallery:${pgPassword}@${host}:${pgPort}/postgres`;
    const databaseEnvironment = { ...environment, DATABASE_URL: databaseUrl };

    await run(process.execPath, ['.neander/migrate.mjs'], databaseEnvironment);
    await run(process.execPath, ['scripts/seed-template.mjs', day], databaseEnvironment);
    db = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    await db.connect();
    fixtures = await startNativeFixtures(environment);

    const password = randomBytes(24).toString('base64url');
    for (const [role, name] of [['admin', 'Alex Morgan'], ['manager', 'Jordan Lee'], ['member', 'Casey Rivera']]) {
      const email = role + '@alineo.test';
      const identity = await createFixtureIdentity(email, password, name);
      const result = await db.query('UPDATE "user" SET managed_uid=$1 WHERE id=$2 AND email=$3',
        [identity.uid, 'alineo-demo-' + role, email]);
      assert.equal(result.rowCount, 1, 'Bind only the expected fictional user');
    }
    const port = await freePort();
    const origin = `http://${host}:${port}`;
    signal.throwIfAborted();
    app = spawn(process.execPath, ['.next/standalone/server.js'], {
      env: { ...databaseEnvironment, ...fixtures.environment, ALINEO_APP_URL: origin, PORT: String(port), HOSTNAME: host },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    appExited = once(app, 'close');
    appExited.catch(cancel);
    await waitForApp(app, origin, signal);
    // Repainting only a part of the page can shift the edge of a corner by one shade between runs.
    browser = await chromium.launch({ args: ['--disable-partial-raster'] });
    const cover = await newGalleryPage(browser, origin);
    await signInToDemoHome(cover, origin, password);
    await cover.getByText('Overall progress', { exact: true }).waitFor();
    await cover.getByText('Improve customer onboarding', { exact: true }).waitFor();
    await cover.getByText('3 objectives • 5 key results • 1 team', { exact: true }).waitFor();

    const captures = new Map();
    async function capture(page, name) {
      assert.equal(name, galleryNames[captures.size], 'Capture manifest order');
      captures.set(name, await screenshot(page, name, origin));
    }
    await capture(cover, 'cover');
    async function login(role) {
      const client = await request.newContext({ baseURL: origin, extraHTTPHeaders: { origin } });
      clients.push(client);
      const response = await client.post('/api/auth/sign-in/email', {
        data: { email: role + '@alineo.test', password },
      });
      assert.equal(response.status(), 200, 'Sign in as fictional ' + role);
      return client;
    }
    const admin = await login('admin');
    const manager = await login('manager');
    const member = await login('member');
    const managerPage = await newGalleryPage(browser, origin, await manager.storageState());
    const memberPage = await newGalleryPage(browser, origin, await member.storageState());
    await captureGalleryWorkflows({ origin, admin, managerPage, memberPage, member, db, date, capture });
    assert.deepEqual([...captures.keys()], galleryNames);
    assert.equal(new Set([...captures.values()].map(png => createHash('sha256').update(png).digest('hex'))).size,
      galleryNames.length, 'Every gallery image must be distinct');
    const output = '.neander/screenshots';
    await mkdir(output, { recursive: true });
    for (const [name, png] of captures) {
      await writeFile(join(output, name + '.png'), png);
      console.log(`${name}.png ${viewport.width}×${viewport.height}`);
    }
  } finally {
    let terminateApp;
    if (app && app.exitCode === null && app.signalCode === null) {
      app.kill('SIGTERM');
      terminateApp = setTimeout(() => app.kill('SIGKILL'), 5000);
    }
    try {
      const results = await Promise.allSettled([
        appExited, browser?.close(), db?.end(), fixtures?.close(), ...clients.map(client => client.dispose()),
      ]);
      for (const result of results) {
        if (result.status === 'rejected') console.error('Gallery cleanup:', result.reason.message);
      }
    } finally {
      clearTimeout(terminateApp);
      await stopPostgres?.();
      await rm(directory, { recursive: true, force: true });
      process.removeListener('SIGINT', cancel);
      process.removeListener('SIGTERM', cancel);
    }
  }
}

if (import.meta.main) {
  main().catch(error => {
    console.error(error.stderr || error.message);
    process.exitCode = 1;
  });
}
