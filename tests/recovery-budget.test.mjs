import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { resolve } from '../scripts/import-meta-url.js';

test('both recovery handlers share address and source limits and return generic responses', async t => {
  const identityProvider = new URL('../server/identity-provider.ts', import.meta.url).href;
  const appSources = ['app', 'server', 'shared', 'lib'].map(dir => new URL(`../${dir}/`, import.meta.url).href);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!appSources.some(directory => context.parentURL?.startsWith(directory))) {
        return next(specifier, context);
      }
      if (specifier.startsWith('@/')) {
        specifier = new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href;
      }
      return resolve(specifier, context, next);
    },
    load(url, context, next) {
      const loaded = next(url, context);
      if (url !== identityProvider) return loaded;
      // The provider uses TypeScript parameter properties.
      return { ...loaded, format: 'module', source: stripTypeScriptTypes(loaded.source.toString(), { mode: 'transform' }) };
    },
  });
  t.after(() => hooks.deregister());

  const { POST: recoveryLink } = await import('../app/api/recovery-link/route.ts');
  const { POST: authRecovery } = await import('../app/api/auth/[...all]/route.ts');
  const routes = [
    ['/api/recovery-link', recoveryLink],
    ['/api/auth/request-password-reset', authRecovery],
  ];
  const origin = 'https://alineo.example.test';
  t.mock.method(Date, 'now', () => 0);
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = {
    ...env,
    ALINEO_APP_URL: origin,
    NEANDER_AUTH_PROJECT_ID: 'fixture',
    NEANDER_AUTH_TENANT_ID: 'fixture',
    NEANDER_AUTH_API_KEY: 'fixture',
    FIREBASE_AUTH_EMULATOR_HOST: '',
  };
  const knownEmail = 'member@example.test';
  const provider = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { email } = JSON.parse(options.body);
    return email === knownEmail
      ? Response.json({})
      : Response.json({ error: { message: 'EMAIL_NOT_FOUND' } }, { status: 400 });
  });

  async function check([path, post], email, source) {
    const response = await post(new Request(origin + path, {
      method: 'POST',
      headers: { origin, 'x-forwarded-for': source },
      body: JSON.stringify({ email }),
    }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      message: 'If an account matches that email, you’ll receive a password reset email.',
    });
  }

  for (let i = 0; i < 5; i++) {
    await check(routes[i % routes.length], knownEmail, '192.0.2.1');
  }
  assert.equal(provider.mock.callCount(), 5);
  for (const route of routes) {
    await check(route, ' MEMBER@example.test ', '192.0.2.2');
  }
  assert.equal(provider.mock.callCount(), 5);

  for (let i = 0; i < 20; i++) {
    await check(routes[i % routes.length], `unknown-${i}@example.test`, '192.0.2.3');
  }
  assert.equal(provider.mock.callCount(), 25);
  for (const route of routes) {
    await check(route, 'another@example.test', '192.0.2.3');
  }
  assert.equal(provider.mock.callCount(), 25);
});
