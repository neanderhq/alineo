import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const existingEmail = 'existing@example.test';
const pendingEmail = 'pending@example.test';
const origin = 'https://alineo.example.test';

export const NextResponse = Response;
export const sameOrigin = () => true;
export const isEmail = (value) => value.includes('@');
export const normalizeEmail = (value) => value.trim().toLowerCase();
export const closeSession = () => {};
export const getSession = () => null;
export const publicUser = (user) => user;
export const cookieOptions = () => ({});
export const sessionCookieName = 'session';
export const sendPasswordReset = () => {};
export class IdentityError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function identityRequest(operation, { email }) {
  if (operation === 'signUp' && email === existingEmail) throw new IdentityError('EMAIL_EXISTS');
  if (operation === 'signInWithPassword' && email !== pendingEmail) throw new IdentityError('INVALID_LOGIN_CREDENTIALS');
  return { idToken: 'fixture-token' };
}

export const checkIdentity = () => ({ identity: { auth_time: 1, email_verified: false }, revokedAt: 0 });
let sessionsOpened = 0;
export function openSession() {
  sessionsOpened += 1;
}

test('registration returns the same verification response for unused addresses and rejected passwords', async (t) => {
  const previousOrigin = process.env.ALINEO_APP_URL;
  process.env.ALINEO_APP_URL = origin;
  t.after(() => {
    if (previousOrigin === undefined) delete process.env.ALINEO_APP_URL;
    else process.env.ALINEO_APP_URL = previousOrigin;
  });
  const route = new URL('../app/api/auth/[...all]/route.ts', import.meta.url);
  const routePath = fileURLToPath(route);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const fromRoute = context.parentURL?.startsWith('file:') && fileURLToPath(context.parentURL) === routePath;
      if (fromRoute && !specifier.startsWith('node:')) {
        return { url: import.meta.url, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  let post;
  try {
    ({ POST: post } = await import(route.href));
  } finally {
    hooks.deregister();
  }

  async function register(email) {
    const response = await post(new Request(`${origin}/api/auth/sign-up/email`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Example User', email, password: randomUUID() }),
    }));
    return { status: response.status, body: await response.text(), cookie: response.headers.get('set-cookie') };
  }

  const unused = await register('unused@example.test');
  assert.equal(unused.status, 202);
  assert.equal(unused.cookie, null);
  assert.deepEqual(await register(existingEmail), unused);
  async function signIn(email) {
    const response = await post(new Request(`${origin}/api/auth/sign-in/email`, {
      method: 'POST',
      body: JSON.stringify({ email, password: randomUUID() }),
    }));
    return { status: response.status, body: await response.text(), cookie: response.headers.get('set-cookie') };
  }
  const unverified = await signIn(pendingEmail);
  assert.equal(unverified.status, 401);
  assert.equal(unverified.cookie, null);
  assert.deepEqual(unverified, await signIn(existingEmail));
  assert.equal(sessionsOpened, 0);
});
