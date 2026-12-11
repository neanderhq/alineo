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
export const recordMailboxPasswordEnrollment = () => {};
export const tenantAuth = () => {};
export const cookieOptions = () => ({});
export const sessionCookieName = 'session';
const resets = [];
export const sendPasswordReset = (email, purpose = 'recovery') => { resets.push({email,purpose}); };
export class IdentityError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const registrations = [];
export function identityRequest(operation, { email, password }) {
  if (operation === 'signUp') registrations.push({ email, password });
  if (operation === 'signUp' && email === existingEmail) throw new IdentityError('EMAIL_EXISTS');
  if (operation === 'signInWithPassword' && email !== pendingEmail) throw new IdentityError('INVALID_LOGIN_CREDENTIALS');
  return { idToken: 'fixture-token' };
}

export const checkIdentity = () => ({ identity: { auth_time: 1, email_verified: false }, revokedAt: 0 });
let sessionsOpened = 0;
export function openSession() {
  sessionsOpened += 1;
}

test('registration starts mailbox password enrollment for new and existing addresses', async (t) => {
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

  const submittedPassword = randomUUID();
  async function register(email) {
    const response = await post(new Request(`${origin}/api/auth/sign-up/email`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Example User', email, password: submittedPassword }),
    }));
    return { status: response.status, body: await response.text(), cookie: response.headers.get('set-cookie') };
  }

  const unused = await register('unused@example.test');
  assert.equal(unused.status, 202);
  assert.equal(unused.cookie, null);
  assert.deepEqual(await register(existingEmail), unused);
  await post(new Request(`${origin}/api/auth/request-password-reset`, {
    method:'POST',body:JSON.stringify({email:existingEmail}),
  }));
  assert.deepEqual(resets, [
    {email:'unused@example.test',purpose:'enrollment'},
    {email:existingEmail,purpose:'enrollment'},
    {email:existingEmail,purpose:'recovery'},
  ]);
  assert.ok(registrations.every(({password}) => password !== submittedPassword));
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
