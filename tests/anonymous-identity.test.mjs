import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parseSetCookie } from 'cookie';
import { onRequest } from '../functions/api/identity.js';
import { handleAnonymousIdentity, IDENTITY_COOKIE, IDENTITY_MAX_AGE, IDENTITY_RENEW_WINDOW } from '../server/anonymous-identity.js';

const HOST = 'https://identity-test.invalid';
const SECRET = 'test-anonymous-identity-key-not-a-real-secret';
const NOW = Date.parse('2026-10-26T03:00:00.000Z');
function request({ origin = HOST, url = HOST, method = 'POST', cookie, headers = {} } = {}) {
  return new Request(url + '/api/identity', { method, headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...headers } });
}
const env = { ANONYMOUS_ID_SECRET: SECRET };
const call = options => onRequest({ request: request(options), env });
const cookieHeader = response => {
  const cookie = parseSetCookie(response.headers.get('Set-Cookie'));
  return `${cookie.name}=${cookie.value}`;
};

test('first issuance creates a 256-bit host-only persistent cookie using cookie library, without D1 or JS identity output', async t => {
  t.mock.method(Date, 'now', () => NOW);
  const accessed = [];
  const guardedEnv = new Proxy(env, { get(target, name) { accessed.push(name); assert.equal(name, 'ANONYMOUS_ID_SECRET'); return target[name]; } });
  const response = await onRequest({ request: request(), env: guardedEnv });
  assert.equal(response.status, 201);
  const cookie = parseSetCookie(response.headers.get('Set-Cookie'));
  assert.equal(cookie.name, IDENTITY_COOKIE); assert.equal(cookie.path, '/'); assert.equal(cookie.domain, undefined);
  assert.equal(cookie.secure, true); assert.equal(cookie.httpOnly, true); assert.equal(cookie.sameSite, 'strict');
  assert.equal(cookie.maxAge, IDENTITY_MAX_AGE); assert.equal(cookie.expires.getTime(), NOW + IDENTITY_MAX_AGE * 1000);
  const parts = cookie.value.split('.');
  assert.equal(parts[0], 'v1'); assert.equal(Buffer.from(parts[1], 'base64url').length, 32);
  assert.equal(Buffer.from(parts[3], 'base64url').length, 32);
  const body = await response.json();
  assert.deepEqual(body, { ok: true, confirmed: false, expiresAt: cookie.expires.toISOString() });
  assert.ok(!JSON.stringify(body).includes(parts[1]) && !JSON.stringify(body).includes(SECRET));
  assert.deepEqual([...new Set(accessed)], ['ANONYMOUS_ID_SECRET']);
  for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control']) assert.equal(response.headers.get(name), 'no-store');
  assert.equal(response.headers.get('Vary'), 'Cookie'); assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
});

test('cookie replay confirms storage and survives network changes; browsers on one IP receive distinct identities', async () => {
  const first = await call({ headers: { 'CF-Connecting-IP': '192.0.2.1' } });
  const second = await call({ headers: { 'CF-Connecting-IP': '192.0.2.1' } });
  assert.notEqual(cookieHeader(first), cookieHeader(second));
  const stored = cookieHeader(first);
  for (const ip of ['192.0.2.1', '192.0.2.2']) {
    const response = await call({ cookie: `other=value; ${stored}`, headers: { 'CF-Connecting-IP': ip } });
    assert.equal(response.status, 200); assert.equal((await response.json()).confirmed, true);
    assert.equal(response.headers.get('Set-Cookie'), null);
  }
});

test('renewal extends expiry while retaining the identity and verifies with an independent server instance', async t => {
  let now = NOW; t.mock.method(Date, 'now', () => now);
  const first = await call();
  const before = parseSetCookie(first.headers.get('Set-Cookie'));
  now += (IDENTITY_MAX_AGE - IDENTITY_RENEW_WINDOW) * 1000;
  const response = await handleAnonymousIdentity(request({ cookie: `${before.name}=${before.value}` }), { ...env });
  assert.equal(response.status, 200); assert.equal((await response.json()).confirmed, true);
  const after = parseSetCookie(response.headers.get('Set-Cookie'));
  assert.equal(after.value.split('.')[1], before.value.split('.')[1]);
  assert.notEqual(after.value, before.value);
  assert.equal(after.expires.getTime(), now + IDENTITY_MAX_AGE * 1000);
  const confirmed = await call({ cookie: `${after.name}=${after.value}` });
  assert.equal((await confirmed.json()).confirmed, true); assert.equal(confirmed.headers.get('Set-Cookie'), null);
});

test('tampered, expired, foreign-origin and noncanonical tokens rotate to fresh identities instead of being trusted', async t => {
  let now = NOW; t.mock.method(Date, 'now', () => now);
  const first = await call(); const valid = parseSetCookie(first.headers.get('Set-Cookie')).value;
  const parts = valid.split('.');
  const bad = [valid.slice(0, -2) + (valid.endsWith('AA') ? 'BA' : 'AA'),
    ['v1', parts[1], String(Number(parts[2]) + 1), parts[3]].join('.'),
    valid.replace('v1.', 'v2.'), valid.replace('v1.', 'v1%2E'), 'x'.repeat(161), '<script>bad</script>'];
  for (const token of bad) {
    const response = await call({ cookie: `${IDENTITY_COOKIE}=${token}` });
    assert.equal(response.status, 201); assert.equal((await response.json()).confirmed, false);
    assert.notEqual(parseSetCookie(response.headers.get('Set-Cookie')).value.split('.')[1], parts[1]);
  }
  const foreign = await call({ origin: 'https://other.invalid', url: 'https://other.invalid', cookie: cookieHeader(first) });
  assert.equal(foreign.status, 201); assert.equal((await foreign.json()).confirmed, false);
  now += IDENTITY_MAX_AGE * 1000;
  const expired = await call({ cookie: cookieHeader(first) });
  assert.equal(expired.status, 201); assert.equal((await expired.json()).confirmed, false);
});

test('write origins, methods and transport fail closed and never set a cookie on errors', async () => {
  const cases = [
    [{ method: 'GET' }, 405], [{ method: 'HEAD' }, 405], [{ method: 'PUT' }, 405],
    [{ origin: 'https://evil.invalid' }, 403], [{ origin: '' }, 403], [{ origin: 'null' }, 403],
    [{ headers: { 'Sec-Fetch-Site': 'same-site' } }, 403],
    [{ url: 'http://identity-test.invalid', origin: 'http://identity-test.invalid' }, 400],
    [{ url: 'http://localhost', origin: 'http://localhost' }, 400]
  ];
  for (const [options, status] of cases) {
    const response = await call(options); assert.equal(response.status, status);
    assert.equal(response.headers.get('Set-Cookie'), null);
    if (status === 405) assert.equal(response.headers.get('Allow'), 'POST');
  }
});

test('ambiguous cookie headers are rejected and missing/bad secrets return sanitized 503 without fallback keys or logging', async t => {
  const logs = []; t.mock.method(console, 'error', value => logs.push(value));
  for (const cookie of [`${IDENTITY_COOKIE}=one; ${IDENTITY_COOKIE}=two`, `${IDENTITY_COOKIE}=one; ${IDENTITY_COOKIE} =two`, 'other=' + 'a'.repeat(8200)]) {
    const response = await call({ cookie }); assert.equal(response.status, 400);
    assert.equal(response.headers.get('Set-Cookie'), null);
  }
  for (const secret of [undefined, '', 'short', 42]) {
    const response = await onRequest({ request: request(), env: { ANONYMOUS_ID_SECRET: secret, PASSWORD_PEPPER: SECRET } });
    assert.equal(response.status, 503); assert.equal(response.headers.get('Set-Cookie'), null);
    const body = await response.json(); assert.equal(body.code, 'ANONYMOUS_ID_UNAVAILABLE');
    assert.ok(!JSON.stringify(body).includes(SECRET));
  }
  assert.deepEqual(logs, []);
});

test('HTTP development cookie is isolated to explicit loopback mode and cannot be used as a production cookie', async () => {
  const local = { url: 'http://localhost:3123', origin: 'http://localhost:3123' };
  const response = await handleAnonymousIdentity(request(local), env, { localDevelopment: true });
  assert.equal(response.status, 201);
  const cookie = parseSetCookie(response.headers.get('Set-Cookie'));
  assert.equal(cookie.name, 'jihs-anon-dev'); assert.ok(!cookie.secure); assert.equal(cookie.httpOnly, true);
  const confirmed = await handleAnonymousIdentity(request({ ...local, cookie: cookieHeader(response) }), env, { localDevelopment: true });
  assert.equal((await confirmed.json()).confirmed, true);
  const production = await call({ cookie: cookieHeader(response) }); assert.equal(production.status, 201);
  const remote = { url: 'http://192.0.2.1', origin: 'http://192.0.2.1' };
  assert.equal((await handleAnonymousIdentity(request(remote), env, { localDevelopment: true })).status, 400);
});

const browserSource = readFileSync(new URL('../public/js/anonymous-identity.js', import.meta.url), 'utf8').replace('export function', 'function');
function browser(fetch, locks) {
  const context = { fetch, navigator: locks ? { locks } : {}, Date, AbortController, setTimeout, clearTimeout };
  runInNewContext(browserSource + '; globalThis.ensure = ensureAnonymousIdentity;', context);
  return context;
}

test('frontend shares only in-flight work, confirms browser storage by replay, and revalidates on later calls', async () => {
  let stored = '', calls = 0;
  const context = browser(async (path, options) => {
    assert.equal(path, '/api/identity'); assert.equal(options.credentials, 'same-origin');
    assert.equal(options.method, 'POST'); assert.equal(options.redirect, 'error'); assert.equal(options.cache, 'no-store');
    calls++;
    const response = await call({ cookie: stored });
    if (response.headers.has('Set-Cookie')) stored = cookieHeader(response);
    return response;
  });
  const results = await Promise.all([context.ensure(), context.ensure(), context.ensure()]);
  assert.equal(calls, 2); assert.ok(results.every(result => result.confirmed));
  await context.ensure(); assert.equal(calls, 3);
  stored = ''; await context.ensure(); assert.equal(calls, 5);
  assert.ok(!/document\.cookie|localStorage|sessionStorage/.test(browserSource));
});

test('frontend bounds disabled-cookie retries, clears failed state and serializes first issuance across tabs with Web Locks', async () => {
  let allowed = false, stored = '', calls = 0;
  const fetch = async () => {
    calls++; const response = await call({ cookie: stored });
    if (allowed && response.headers.has('Set-Cookie')) stored = cookieHeader(response);
    return response;
  };
  const context = browser(fetch);
  await assert.rejects(context.ensure(), /쿠키를 허용/); assert.equal(calls, 2);
  allowed = true; await context.ensure(); assert.equal(calls, 4);
  stored = ''; calls = 0;
  let queue = Promise.resolve(), lockCalls = 0;
  const locks = { request(name, callback) {
    assert.equal(name, 'jihs-anonymous-identity'); lockCalls++;
    const result = queue.then(callback); queue = result.catch(() => {}); return result;
  } };
  await Promise.all([browser(fetch, locks).ensure(), browser(fetch, locks).ensure()]);
  assert.equal(lockCalls, 2); assert.equal(calls, 3);
});

test('automatic cookie setup failure stays separate from public page features and allows a later retry', async () => {
  let requests = 0;
  const context = { document: {}, Date, AbortController, setTimeout, clearTimeout, fetch: async () => { requests++; throw new Error('offline'); } };
  runInNewContext(browserSource + '; globalThis.ensure = ensureAnonymousIdentity;', context);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(requests, 1);
  await assert.rejects(context.ensure(), /offline/); assert.equal(requests, 2);
});
