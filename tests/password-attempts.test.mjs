import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { memoryD1 } from './d1.mjs';
import { onRequest } from '../functions/api/[[path]].js';
import { hashPassword } from '../functions/_shared/security.js';
import { d1PasswordAttemptStore } from '../functions/_shared/password-attempts.js';
import { checkContentPassword, cookiePasswordAttemptKeys, memoryPasswordAttemptStore, PASSWORD_PREFIX, PASSWORD_LIMITS } from '../server/password-attempts.js';

import { passwordCookie, IDENTITY_SECRET } from './password-identity-fixture.mjs';
import { handleAnonymousIdentity, IDENTITY_MAX_AGE } from '../server/anonymous-identity.js';
import { parseSetCookie } from 'cookie';

const SECRET = 'test-public-password-rate-key-not-a-real-secret';
const PASSWORD = '1234'; // Existing four-character credentials must remain valid.
const HOST = 'password-test.invalid';
const NOW = Date.parse('2026-10-26T03:00:00Z');
async function fixture(t) {
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  const DB = memoryD1(true, false);
  t.after(() => DB.sqlite.close());
  const env = { DB, PASSWORD_PEPPER: SECRET, TURNSTILE_SECRET_KEY: 'test-only', IMAGES: { async delete() {} } };
  const fields = await hashPassword(PASSWORD, SECRET);
  function seed() {
    const id = crypto.randomUUID();
    DB.sqlite.prepare(`INSERT INTO posts (id,type,item,location,simple_description,nickname,password_salt,password_hash,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, 'lost', '[TEST] item', '[TEST] here', '[TEST] text', 'author',
        fields.passwordSalt, fields.passwordHash, '2026-10-26', '2026-10-26');
    return id;
  }
  const id = seed(), commentId = crypto.randomUUID();
  DB.sqlite.prepare(`INSERT INTO post_comments (id,post_id,nickname,content,password_salt,password_hash,created_at)
    VALUES (?,?,?,?,?,?,?)`).run(commentId, id, 'author', '[TEST] text', fields.passwordSalt, fields.passwordHash, '2026-10-26');
  const cookies = await Promise.all(Array.from({ length: 30 }, () => passwordCookie('https://' + HOST, env)));
  const call = (path = `/api/posts/${id}/verify`, method = 'POST', body = { password: 'wrong' }, headers = {}) => onRequest({ env,
    request: new Request(`https://${HOST}${path}`, { method, headers: { 'Content-Type': 'application/json',
      'CF-Connecting-IP': '192.0.2.1', Cookie: cookies[0], ...headers }, ...(['GET', 'HEAD'].includes(method) || body === undefined ? {} : { body: JSON.stringify(body) }) }) });
  return { DB, env, id, commentId, call, seed, cookies, advance: ms => { now += ms; },
    keys: (cookie = cookies[0], type = 'post', target = id) => cookiePasswordAttemptKeys(cookie.split('=')[1].split('.')[1], type, target) };
}

test('cookie bucket keys normalize targets and separate browsers and types without storing cookie tokens or target IDs', async () => {
  const id = crypto.randomUUID(), identity = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const other = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const keys = await cookiePasswordAttemptKeys(identity, 'post', id);
  assert.deepEqual(keys, await cookiePasswordAttemptKeys(identity, 'post', id.toUpperCase()));
  assert.equal(new Set(Object.values(keys)).size, 4);
  for (const value of Object.values(keys)) {
    assert.ok(!value.includes(identity) && !value.includes(id));
    assert.match(value, /^public-password:cookie:v1:[a-z]+:[a-f0-9]{64}$/);
  }
  const otherKeys = await cookiePasswordAttemptKeys(other, 'post', id);
  assert.equal(keys.failure, otherKeys.failure); assert.notEqual(keys.pair, otherKeys.pair);
  assert.notEqual(keys.pair, (await cookiePasswordAttemptKeys(identity, 'comment', id)).pair);
});

test('verify, resolve, update and delete share ten attempts, including successes; headers cannot reset the bucket', async t => {
  const f = await fixture(t), path = '/api/posts/' + f.id;
  for (let i = 0; i < 10; i++) {
    const [route, method] = [[path + '/verify', 'POST'], [path + '/resolve', 'POST'], [path, 'PUT'], [path, 'DELETE']][i % 4];
    assert.equal((await f.call(route, method, { password: 'wrong', resolved: true },
      { Cookie: f.cookies[0] + '; client=' + i, 'X-Report-Client': crypto.randomUUID(), 'X-Forwarded-For': `192.0.2.${i + 10}` })).status, 403);
  }
  for (const [route, method] of [[path + '/verify', 'POST'], [path + '/resolve', 'POST'], [path, 'PUT'], [path, 'DELETE']]) {
    const response = await f.call(route, method, { password: PASSWORD, resolved: true });
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('Retry-After'), '600');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal((await response.json()).code, 'PASSWORD_RATE_LIMITED');
  }
  assert.ok(f.DB.sqlite.prepare('SELECT id FROM posts WHERE id = ?').get(f.id));
  const keys = await f.keys();
  const row = f.DB.sqlite.prepare('SELECT * FROM rate_limits WHERE key = ?').get(keys.pair);
  assert.equal(row.count, 11);
  f.advance(30_000);
  assert.equal((await f.call()).headers.get('Retry-After'), '570');
  assert.equal(f.DB.sqlite.prepare('SELECT reset_at FROM rate_limits WHERE key = ?').get(keys.pair).reset_at, row.reset_at);
  f.advance(570_000);
  for (let i = 0; i < 10; i++) assert.equal((await f.call(path + '/verify', 'POST', { password: PASSWORD })).status, 200);
  assert.equal((await f.call(path + '/verify', 'POST', { password: PASSWORD })).status, 429);
});

test('parallel requests admit exactly ten password calculations and fail closed thereafter', async t => {
  const f = await fixture(t);
  const derive = webcrypto.subtle.deriveBits.bind(webcrypto.subtle);
  let calculations = 0;
  t.mock.method(webcrypto.subtle, 'deriveBits', (...args) => { calculations++; return derive(...args); });
  const responses = await Promise.all(Array.from({ length: 30 }, () => f.call()));
  assert.equal(responses.filter(r => r.status === 403).length, 10);
  assert.equal(responses.filter(r => r.status === 429).length, 20);
  assert.equal(calculations, 10);
  assert.equal((await f.call(undefined, undefined, { password: PASSWORD })).status, 429);
  assert.equal(calculations, 10);
});

test('comment update/delete share their own counter even when the public nickname is changed', async t => {
  const f = await fixture(t), path = `/api/posts/${f.id}/comments/${f.commentId}`;
  for (let i = 0; i < 10; i++) assert.equal((await f.call(path, i % 2 ? 'PUT' : 'DELETE', {
    nickname: 'wrong-name-' + i, password: PASSWORD, content: '[TEST] edit' })).status, 403);
  assert.equal((await f.call(path, 'DELETE', { nickname: 'author', password: PASSWORD })).status, 429);
  assert.equal((await f.call(undefined, undefined, { password: PASSWORD })).status, 200);
  assert.ok(f.DB.sqlite.prepare('SELECT id FROM post_comments WHERE id = ?').get(f.commentId));
});

test('school NAT browsers have separate quotas, while changing IP does not reset the same browser quota', async t => {
  const f = await fixture(t), other = f.seed();
  for (let i = 0; i < 10; i++) await f.call();
  assert.equal((await f.call()).status, 429);
  assert.equal((await f.call('/api/posts/' + other + '/verify', 'POST', { password: PASSWORD })).status, 200);
  assert.equal((await f.call(undefined, undefined, { password: PASSWORD }, { 'CF-Connecting-IP': '192.0.2.2' })).status, 429);
  assert.equal((await f.call(undefined, undefined, { password: PASSWORD }, { Cookie: f.cookies[1] })).status, 200);
});

test('twenty distributed failures require fresh password_check tokens with exact action/host and reject replay', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 20; i++) assert.equal((await f.call(undefined, undefined, { password: 'wrong' },
    { 'CF-Connecting-IP': '192.0.2.1', Cookie: f.cookies[i] })).status, 403);
  let action = 'password_check', hostname = HOST, validation = true, calls = 0;
  const used = new Set();
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls++;
    const body = JSON.parse(options.body);
    assert.equal(body.remoteip, '192.0.2.100');
    const success = validation && !used.has(body.response);
    used.add(body.response);
    return Response.json({ success, action, hostname });
  });
  const send = (token, password = PASSWORD) => f.call(undefined, undefined,
    { password, passwordTurnstileToken: token }, { 'CF-Connecting-IP': '192.0.2.100', Cookie: f.cookies[20] });
  const required = await send();
  assert.equal(required.status, 403);
  assert.equal((await required.json()).code, 'PASSWORD_CHALLENGE_REQUIRED');
  assert.equal(calls, 0);
  action = 'post_update'; assert.equal((await send('wrong-action')).status, 403);
  action = 'password_check'; hostname = 'other.invalid'; assert.equal((await send('wrong-host')).status, 403);
  hostname = HOST; validation = false; assert.equal((await send('invalid')).status, 403);
  validation = true;
  assert.equal((await send('fresh')).status, 200);
  assert.equal((await send('fresh')).status, 403);
  assert.equal((await send('fresh-but-wrong-password', 'wrong')).status, 403);
  assert.equal((await send('new-fresh')).status, 200);
  // A valid challenge never exempts the pair from its hard quota.
  await send('ninth'); await send('tenth');
  assert.equal((await send('eleventh')).status, 429);
});

test('browser-wide volume has a one-minute hard cap and ten-minute adaptive challenge without locking every target', async t => {
  const f = await fixture(t), targets = Array.from({ length: 62 }, () => f.seed());
  for (const id of targets.slice(0, 60)) assert.equal((await f.call(`/api/posts/${id}/verify`, 'POST', { password: PASSWORD })).status, 200);
  const burst = await f.call(`/api/posts/${targets[60]}/verify`, 'POST', { password: PASSWORD });
  assert.equal(burst.status, 429); assert.equal(burst.headers.get('Retry-After'), '60');
  f.advance(60_000);
  const adaptive = await f.call(`/api/posts/${targets[61]}/verify`, 'POST', { password: PASSWORD });
  assert.equal(adaptive.status, 403); assert.equal((await adaptive.json()).code, 'PASSWORD_CHALLENGE_REQUIRED');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: true, action: 'password_check', hostname: HOST }));
  assert.equal((await f.call(`/api/posts/${targets[61]}/verify`, 'POST', { password: PASSWORD, passwordTurnstileToken: 'fresh' })).status, 200);
  f.advance(540_000);
  assert.equal((await f.call(`/api/posts/${targets[61]}/verify`, 'POST', { password: PASSWORD })).status, 200);
});

test('D1 reservation and failed-attempt storage errors return sanitized 503 before any content change', async t => {
  const f = await fixture(t);
  t.mock.method(console, 'error', () => {});
  f.DB.sqlite.exec(`CREATE TRIGGER reject_password_limits BEFORE INSERT ON rate_limits BEGIN SELECT RAISE(ABORT, 'private database detail'); END`);
  let response = await f.call('/api/posts/' + f.id, 'DELETE', { password: PASSWORD });
  assert.equal(response.status, 503);
  assert.ok(!JSON.stringify(await response.json()).includes('private database detail'));
  assert.ok(f.DB.sqlite.prepare('SELECT id FROM posts WHERE id = ?').get(f.id));
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n, 0);
  f.DB.sqlite.exec('DROP TRIGGER reject_password_limits');
  f.DB.sqlite.exec(`CREATE TRIGGER reject_password_failure BEFORE INSERT ON rate_limits
    WHEN NEW.key LIKE 'public-password:cookie:v1:failure:%' BEGIN SELECT RAISE(ABORT, 'private detail'); END`);
  response = await f.call(); assert.equal(response.status, 503);
  // Public reads remain available during rate-store failure.
  assert.equal((await f.call('/api/posts/' + f.id, 'GET', undefined)).status, 200);
  assert.equal((await f.call('/api/posts/' + f.id + '/verify', 'GET', undefined)).status, 405);
});

test('an active burst lock still returns 429 if the longer browser counter has just expired', async t => {
  const f = await fixture(t), keys = await f.keys();
  f.DB.sqlite.prepare('INSERT INTO rate_limits VALUES (?, ?, ?)').run(keys.burst, 60, NOW + 30_000);
  f.DB.sqlite.prepare('INSERT INTO rate_limits VALUES (?, ?, ?)').run(keys.browser, 60, NOW - 1);
  const response = await f.call();
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), '30');
});

test('primary session is used; cleanup is bounded and does not touch report/admin counters or content', async t => {
  const f = await fixture(t);
  let sessions = 0;
  const withSession = f.DB.withSession.bind(f.DB);
  f.DB.withSession = mode => { assert.equal(mode, 'first-primary'); sessions++; return withSession(mode); };
  const insert = f.DB.sqlite.prepare('INSERT INTO rate_limits VALUES (?, ?, ?)');
  for (let i = 0; i < 110; i++) insert.run(PASSWORD_PREFIX + 'expired:' + i, 2, NOW - 1);
  for (const key of ['report:keep', 'admin:keep']) insert.run(key, 4, NOW - 1);
  assert.equal((await f.call()).status, 403);
  assert.equal(sessions, 1);
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE ?').get(PASSWORD_PREFIX + 'expired:%').n, 10);
  for (const key of ['report:keep', 'admin:keep']) assert.equal(f.DB.sqlite.prepare('SELECT count FROM rate_limits WHERE key = ?').get(key).count, 4);
  const stored = JSON.stringify(f.DB.sqlite.prepare('SELECT * FROM rate_limits').all());
  for (const value of ['192.0.2.1', SECRET, f.id, 'wrong', 'passwordHash']) assert.ok(!stored.includes(value));
});

test('missing IP has no effect; missing identity key or absent rate table fails closed', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 10; i++) await f.call(undefined, undefined, { password: PASSWORD }, { 'CF-Connecting-IP': '' });
  assert.equal((await f.call(undefined, undefined, { password: PASSWORD }, { 'CF-Connecting-IP': '' })).status, 429);
  t.mock.method(console, 'error', () => {});
  f.env.ANONYMOUS_ID_SECRET = 'short'; assert.equal((await f.call()).status, 503);
  f.env.ANONYMOUS_ID_SECRET = IDENTITY_SECRET;
  f.DB.sqlite.exec('DROP TABLE rate_limits'); assert.equal((await f.call()).status, 503);
});

test('missing, tampered, duplicate and foreign cookies fail before password calculations or storage and never issue a replacement', async t => {
  const f = await fixture(t), otherEnv = {};
  const foreign = await passwordCookie('https://foreign.invalid', otherEnv);
  let calculations = 0;
  const derive = webcrypto.subtle.deriveBits.bind(webcrypto.subtle);
  t.mock.method(webcrypto.subtle, 'deriveBits', (...args) => { calculations++; return derive(...args); });
  const forged = f.cookies[0].slice(0, -2) + '!!';
  const badCookies = ['', forged, `${f.cookies[0]}; ${f.cookies[1]}`, foreign, 'anonymousId=untrusted'];
  const paths = [[`/api/posts/${f.id}/verify`, 'POST'], [`/api/posts/${f.id}/resolve`, 'POST'],
    [`/api/posts/${f.id}`, 'PUT'], [`/api/posts/${f.id}`, 'DELETE'],
    [`/api/posts/${f.id}/comments/${f.commentId}`, 'PUT'], [`/api/posts/${f.id}/comments/${f.commentId}`, 'DELETE']];
  for (const Cookie of badCookies) for (const [path, method] of paths) {
    const response = await f.call(path, method, { password: PASSWORD, resolved: true, nickname: 'author', content: 'edit', anonymousId: 'untrusted' }, { Cookie });
    assert.equal(response.status, 428); assert.equal((await response.json()).code, 'ANONYMOUS_ID_REQUIRED');
    assert.equal(response.headers.get('Set-Cookie'), null);
  }
  assert.equal(calculations, 0); assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n, 0);
  assert.ok(f.DB.sqlite.prepare('SELECT id FROM posts WHERE id = ?').get(f.id));
  const blocked = await f.call(undefined, undefined, undefined, { Origin: 'https://evil.invalid' });
  assert.equal(blocked.status, 403); assert.equal((await blocked.json()).code, 'PASSWORD_ORIGIN_REJECTED');
  assert.equal(calculations, 0);
});

test('signed-cookie renewal retains the quota; expired cookies cannot silently acquire a new quota', async t => {
  const f = await fixture(t);
  f.advance((IDENTITY_MAX_AGE - 30 * 86400) * 1000);
  for (let i = 0; i < 10; i++) assert.equal((await f.call()).status, 403);
  const renewed = await handleAnonymousIdentity(new Request(`https://${HOST}/api/identity`, {
    method: 'POST', headers: { Origin: 'https://' + HOST, Cookie: f.cookies[0] }
  }), f.env);
  const cookie = parseSetCookie(renewed.headers.get('Set-Cookie'));
  assert.equal(cookie.value.split('.')[1], f.cookies[0].split('=')[1].split('.')[1]);
  assert.equal((await f.call(undefined, undefined, undefined, { Cookie: `${cookie.name}=${cookie.value}` })).status, 429);
  f.advance(30 * 86400 * 1000);
  const expired = await f.call(); assert.equal(expired.status, 428); assert.equal(expired.headers.get('Set-Cookie'), null);
});

test('retired HMAC password rows are ignored and expired legacy rows are cleaned without touching active legacy or report counters', async t => {
  const f = await fixture(t);
  const insert = f.DB.sqlite.prepare('INSERT INTO rate_limits VALUES (?, ?, ?)');
  insert.run('public-password:v1:pair:old', 999, NOW + 600000);
  insert.run('public-password:v1:network:expired', 999, NOW - 1);
  insert.run('report:keep', 5, NOW - 1);
  assert.equal((await f.call(undefined, undefined, { password: PASSWORD })).status, 200);
  assert.equal(f.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits WHERE key = ?').get('public-password:v1:network:expired').n, 0);
  assert.equal(f.DB.sqlite.prepare('SELECT count FROM rate_limits WHERE key = ?').get('public-password:v1:pair:old').count, 999);
  assert.equal(f.DB.sqlite.prepare('SELECT count FROM rate_limits WHERE key = ?').get('report:keep').count, 5);
  const keys = await f.keys();
  assert.equal(f.DB.sqlite.prepare('SELECT count FROM rate_limits WHERE key = ?').get(keys.pair).count, 1);
  const stored = JSON.stringify(f.DB.sqlite.prepare('SELECT * FROM rate_limits').all());
  assert.ok(!stored.includes(f.cookies[0]) && !stored.includes(f.cookies[0].split('=')[1].split('.')[1]));
});

for (const kind of ['memory', 'D1']) test(`${kind} policy has identical concurrent quota and failure behavior`, async t => {
  const db = memoryD1(); t.after(() => db.sqlite.close());
  const store = kind === 'memory' ? memoryPasswordAttemptStore() : d1PasswordAttemptStore(db);
  const id = crypto.randomUUID(); let checks = 0;
  const options = { store, identityId: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'), type: 'post', id,
    verify: async () => { checks++; return false; }, verifyChallenge: async () => false };
  const results = await Promise.allSettled(Array.from({ length: 25 }, () => checkContentPassword(options)));
  assert.equal(checks, PASSWORD_LIMITS.pair);
  assert.equal(results.filter(r => r.status === 'fulfilled' && r.value === false).length, 10);
  assert.equal(results.filter(r => r.status === 'rejected' && r.reason.status === 429).length, 15);
});
