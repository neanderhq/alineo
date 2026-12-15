import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import '../scripts/register-loader.mjs';

const moduleUrl = source => `data:text/javascript,${encodeURIComponent(source)}`;
const boundaries = moduleUrl(`
  let fixture;
  export const useFixture = value => { fixture = value; };
  export const getDb = () => fixture.db;
  export const headers = async () => fixture.headers;
  export const identityRequest = (...args) => fixture.identityRequest(...args);
  export const checkIdentity = async uid => fixture.checkIdentity(uid);
  export const tenantAuth = () => fixture.tenantAuth;
  export const sendEmail = async message => {
    fixture.sent = message;
    return { status: 'sent' };
  };
  export const sendPasswordReset = () => { throw new Error('Expected historical recovery'); };
  export class IdentityError extends Error {
    constructor(code) { super(code); this.code = code; }
  }
`);
register(moduleUrl(`
  const root = ${JSON.stringify(new URL('../', import.meta.url).href)};
  const boundary = ['./db', './email', './identity-provider', '@/server/identity-provider', '@/server/db', 'next/headers'];
  export function resolve(specifier, context, nextResolve) {
    if (boundary.includes(specifier) && ['app/', 'server/'].some(path => context.parentURL?.startsWith(root + path))) {
      return { url: ${JSON.stringify(boundaries)}, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      return nextResolve('../' + specifier.slice(2), { ...context, parentURL: ${JSON.stringify(import.meta.url)} });
    }
    return nextResolve(specifier, context);
  }
`), import.meta.url);

const { useFixture, IdentityError } = await import(boundaries);
const { POST: authPost, GET: getSession } = await import('../app/api/auth/[...all]/route.ts');
const { GET: getWorkspace } = await import('../app/api/workspace/route.ts');
const { companyMemberships, user, session } = await import('../server/schema.ts');
const dialect = new PgDialect();

test('existing profiles require a managed association before sign-in', async t => {
  const origin = 'https://workspace.example.test';
  const previous = process.env.ALINEO_APP_URL;
  process.env.ALINEO_APP_URL = origin;
  t.after(() => {
    if (previous === undefined) delete process.env.ALINEO_APP_URL;
    else process.env.ALINEO_APP_URL = previous;
  });
  const historical = { id: 'historical-admin', email: 'administrator@example.test', managedUid: null };
  const linked = { id: 'linked-profile', email: 'linked@example.test', managedUid: randomUUID() };
  const profiles = [historical, linked];
  const membership = { companyId: randomUUID(), role: 'admin', isActive: true, userId: historical.id };
  const sessions = [];
  const linkedAccount = { uid: linked.managedUid, email: linked.email, password: randomUUID(), email_verified: true };
  const accounts = new Map([[linked.email, linkedAccount]]);
  let authTime = 1_000;
  const resetCode = randomUUID();
  const db = {
    transaction: run => run(db),
    execute: async () => {},
    select: () => ({
      from(table) {
        const query = {
          innerJoin: () => query,
          where(condition) {
            const { sql, params: [value] } = dialect.sqlToQuery(condition);
            if (table === user) {
              const rows = sql.includes('lower(')
                ? profiles.filter(profile => profile.email.toLowerCase() === value
                  && (!sql.includes('is null') || profile.managedUid === null))
                : profiles.filter(profile => profile.managedUid === value);
              return { limit: async count => rows.slice(0, count) };
            }
            if (table === companyMemberships) return { orderBy: async () => value === membership.userId ? [membership] : [] };
            assert.equal(table, session);
            return { limit: async () => sessions.filter(record => record.id === value)
              .map(record => ({ session: record, user: profiles.find(profile => profile.id === record.userId) })) };
          },
        };
        return query;
      },
    }),
    insert: table => ({
      values(row) {
        (table === user ? profiles : sessions).push(row);
        return { returning: async () => [row] };
      },
    }),
    update: table => ({
      set(values) {
        assert.equal(table, user);
        return { where: condition => {
          const { params: [id] } = dialect.sqlToQuery(condition);
          const profile = profiles.find(row => row.id === id && row.managedUid === null);
          if (profile) Object.assign(profile, values);
          return { returning: async () => profile ? [profile] : [] };
        } };
      },
    }),
    delete: table => ({
      async where(condition) {
        assert.equal(table, session);
        const { params: [id] } = dialect.sqlToQuery(condition);
        assert.equal(id, historical.id);
        assert.ok(sessions.every(record => record.userId !== id));
      },
    }),
  };
  const fixture = {
    db,
    headers: new Headers(),
    async identityRequest(action, body) {
      if (action === 'resetPassword') {
        if (body.oobCode !== resetCode) throw new IdentityError('INVALID_OOB_CODE');
        accounts.get(historical.email).password = body.newPassword;
        return { email: historical.email };
      }
      if (action === 'update' || action === 'sendOobCode') return {};
      if (action === 'signUp') {
        if (accounts.has(body.email)) throw new IdentityError('EMAIL_EXISTS');
        accounts.set(body.email, { uid: randomUUID(), email: body.email, password: body.password, email_verified: false });
      }
      const account = accounts.get(body.email);
      if (account?.password !== body.password) throw new IdentityError('INVALID_LOGIN_CREDENTIALS');
      return { idToken: account.uid };
    },
    checkIdentity(uid) {
      const account = [...accounts.values()].find(row => row.uid === uid);
      const { email, email_verified, revokedAt = NaN } = account;
      return { identity: { uid, email, email_verified, auth_time: ++authTime }, revokedAt };
    },
    tenantAuth: {
      async getUser(uid) {
        const account = [...accounts.values()].find(row => row.uid === uid);
        return { email: account.email, emailVerified: account.email_verified,
          tokensValidAfterTime: account.revokedAt ? new Date(account.revokedAt).toISOString() : undefined };
      },
      async generatePasswordResetLink(email) {
        assert.equal(email, historical.email);
        return `https://identity.example.test/action?oobCode=${resetCode}`;
      },
      async revokeRefreshTokens(uid) {
        const account = [...accounts.values()].find(row => row.uid === uid);
        account.revokedAt = authTime * 1000;
      },
    },
  };
  useFixture(fixture);
  const post = (action, body) => authPost(new Request(`${origin}/api/auth/${action}`, {
    method: 'POST', headers: { origin }, body: JSON.stringify(body),
  }));
  const signIn = (email, password) => post('sign-in/email', { email, password });
  async function signUpAndVerify(email, password) {
    const signup = await post('sign-up/email', { email, password, name: 'Fictional user' });
    assert.equal(signup.status, 202);
    assert.equal(signup.headers.has('set-cookie'), false);
    accounts.get(email).email_verified = true;
  }

  const signupPassword = randomUUID();
  await signUpAndVerify(historical.email, signupPassword);
  const denied = await signIn(historical.email, signupPassword);
  assert.equal(denied.status, 409);
  assert.equal(denied.headers.has('set-cookie'), false);
  const retried = await post('sign-up/email', { email: historical.email, password: signupPassword, name: 'Fictional user' });
  assert.equal(retried.status, 409);
  assert.equal(retried.headers.has('set-cookie'), false);
  assert.equal(historical.managedUid, null);
  assert.deepEqual(sessions, []);
  const sessionRequest = headers => new Request(`${origin}/api/auth/get-session`, { headers });
  assert.equal(await (await getSession(sessionRequest(fixture.headers))).json(), null);
  assert.equal((await getWorkspace()).status, 401);

  const existing = await signIn(linked.email, linkedAccount.password);
  assert.equal(existing.status, 200);
  assert.equal((await existing.json()).user.id, linked.id);
  const linkedCookie = existing.headers.get('set-cookie');
  assert.match(linkedCookie, /^alineo\.session=/);
  const linkedSession = await getSession(sessionRequest({ cookie: linkedCookie.split(';')[0] }));
  assert.equal((await linkedSession.json()).user.id, linked.id);

  const newEmail = 'new@example.test', newPassword = randomUUID();
  await signUpAndVerify(newEmail, newPassword);
  const fresh = await signIn(newEmail, newPassword);
  assert.equal(fresh.status, 200);
  assert.match(fresh.headers.get('set-cookie'), /^alineo\.session=/);
  const freshId = (await fresh.json()).user.id;
  assert.equal(profiles.find(profile => profile.id === freshId).managedUid, accounts.get(newEmail).uid);

  const recoveryPassword = randomUUID();
  assert.equal((await post('reset-password', { token: randomUUID(), newPassword: recoveryPassword })).status, 400);
  assert.equal(historical.managedUid, null);
  assert.equal((await post('request-password-reset', { email: historical.email })).status, 200);
  assert.equal(fixture.sent.to, historical.email);
  const resetPage = `${origin}/reset-password`;
  assert.deepEqual(fixture.sent.text.match(/https?:\/\/[^\s]+/g), [resetPage]);
  assert.deepEqual([...fixture.sent.html.matchAll(/href="([^"]+)"/g)].map(match => match[1]), [resetPage]);
  assert.ok(fixture.sent.text.includes(`Reset code:\n${resetCode}\n`));
  assert.ok(fixture.sent.html.includes(`>${resetCode}</p>`));
  const recovered = await post('reset-password', { token: resetCode, newPassword: recoveryPassword });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.headers.has('set-cookie'), false);
  assert.equal(historical.managedUid, accounts.get(historical.email).uid);
  assert.ok(accounts.get(historical.email).revokedAt);
  assert.equal((await signIn(historical.email, signupPassword)).status, 401);
  const recoveredSignIn = await signIn(historical.email, recoveryPassword);
  assert.equal(recoveredSignIn.status, 200);
  assert.equal((await recoveredSignIn.json()).user.id, historical.id);
});
