import test from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { memoryD1, memoryAdminD1 } from './d1.mjs';
import { getAdminConfig, checkAdminOrigin, hashIp, verifyTotp, handleAdminRequest,
  issueAdminSession, verifyAdminSession, checkAdminRateLimit, recordLoginFailure,
  checkLoginLock, consumeTotpStep, verifyAccessJwt, recordAdminAction } from '../functions/_shared/admin.js';

// Public RFC 6238 SHA-1 test key; this value belongs only in test code.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
// Inert test fixtures, never runtime configuration or credential candidates.
const TOKEN_FIXTURE = 'unit-test-placeholder-token-not-a-credential';
const SESSION_FIXTURE = 'unit-test-placeholder-session-not-a-credential';
const NOW = 1_111_111_109_000;
const NEXT = 1_111_111_111_000;
Object.defineProperty(webcrypto.subtle, 'timingSafeEqual', {
  configurable: true,
  value: (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b))
});

function environment(adminDb = memoryAdminD1(), db = memoryD1()) {
  return { DB: db, ADMIN_DB: adminDb, ADMIN_TOKEN: TOKEN_FIXTURE, ADMIN_SESSION_SECRET: SESSION_FIXTURE, ADMIN_TOTP_SECRET: RFC_SECRET };
}
function req(path = 'login', { token, otp, ip = '192.0.2.1', method, headers = {}, ...rest } = {}) {
  return new Request(`https://admin-test.invalid/api/admin/${path}`, {
    method: method || (path === 'login' ? 'POST' : 'GET'),
    headers: { 'CF-Connecting-IP': ip,
      ...(token !== undefined ? { Authorization: `Bearer ${token}` } : {}),
      ...(otp !== undefined ? { 'X-Admin-OTP': otp } : {}), ...headers }, ...rest
  });
}
function closeAfter(t, env) { t.after(() => { env.DB.sqlite.close(); env.ADMIN_DB.sqlite?.close(); }); return env; }
function statusIs(status) { return error => error.status === status; }
function count(db, action) {
  return db.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_actions WHERE action = ?').get(action).n;
}
function assertPrivate(value, needles = []) {
  const text = JSON.stringify(value);
  for (const needle of [RFC_SECRET, TOKEN_FIXTURE, SESSION_FIXTURE, '192.0.2.1', ...needles]) {
    assert.ok(!text.includes(needle), 'Sensitive data must remain absent');
  }
}

test('configuration rejects missing, short, malformed, noncanonical and duplicated factors', t => {
  const env = closeAfter(t, environment());
  for (const name of ['ADMIN_TOKEN', 'ADMIN_SESSION_SECRET', 'ADMIN_TOTP_SECRET']) {
    assert.throws(() => getAdminConfig({ ...env, [name]: '' }), statusIs(503));
  }
  for (const name of ['ADMIN_TOKEN', 'ADMIN_SESSION_SECRET']) {
    assert.throws(() => getAdminConfig({ ...env, [name]: 'short' }), statusIs(503));
  }
  for (const value of ['not base32!', RFC_SECRET.slice(0, 24), `${RFC_SECRET}=`, `${RFC_SECRET}A`, `${RFC_SECRET}0`]) {
    assert.throws(() => getAdminConfig({ ...env, ADMIN_TOTP_SECRET: value }), statusIs(503));
  }
  for (const pair of [['ADMIN_TOKEN', 'ADMIN_SESSION_SECRET'], ['ADMIN_TOKEN', 'ADMIN_TOTP_SECRET'], ['ADMIN_SESSION_SECRET', 'ADMIN_TOTP_SECRET']]) {
    assert.throws(() => getAdminConfig({ ...env, [pair[0]]: env[pair[1]] }), statusIs(503));
  }
  assert.ok(getAdminConfig({ ...env, ADMIN_TOTP_SECRET: RFC_SECRET.toLowerCase() }));
  assert.equal(getAdminConfig(env).access, null);
  assert.throws(() => getAdminConfig({ ...env, ACCESS_TEAM_DOMAIN: 'unit-test.cloudflareaccess.com' }), statusIs(503));
  assert.throws(() => getAdminConfig({ ...env, ACCESS_AUD: 'test-audience' }), statusIs(503));
});

test('RFC 6238 SHA-1 vectors, adjacent steps, and strict six-digit input', async () => {
  // Six-digit values are the last six digits of the RFC's eight-digit vectors.
  const vectors = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'],
    [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']];
  for (const [seconds, code] of vectors) {
    const step = Math.floor(seconds / 30);
    assert.equal(await verifyTotp(RFC_SECRET, code, seconds * 1000), step);
    for (const delta of [-1, 1]) assert.equal(await verifyTotp(RFC_SECRET, code, (step + delta) * 30000), step);
    for (const delta of [-2, 2]) {
      if (step + delta >= 0) assert.equal(await verifyTotp(RFC_SECRET, code, (step + delta) * 30000), null);
    }
  }
  for (const code of [undefined, null, '', '12345', '1234567', 'abcdef', ' 081804']) {
    assert.equal(await verifyTotp(RFC_SECRET, code, NOW), null);
  }
});

test('origin policy allows absent headers and same-origin only on writes', () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    checkAdminOrigin(req('login', { method }));
    checkAdminOrigin(req('login', { method, headers: { Origin: 'https://admin-test.invalid', 'Sec-Fetch-Site': 'same-origin' } }));
    for (const headers of [{ Origin: 'https://other.invalid' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'null' }]) {
      assert.throws(() => checkAdminOrigin(req('login', { method, headers })), statusIs(403));
    }
  }
});

test('all incorrect factor combinations perform two digests and three OTP HMACs and return identical 401', async t => {
  t.mock.method(Date, 'now', () => NOW);
  const digest = t.mock.method(webcrypto.subtle, 'digest');
  const sign = t.mock.method(webcrypto.subtle, 'sign');
  const fixtures = [{}, { token: 'wrong', otp: '081804' }, { token: TOKEN_FIXTURE, otp: '000000' },
    { token: 'wrong', otp: '000000' }, { token: TOKEN_FIXTURE, otp: 'bad' }];
  const bodies = [];
  for (const input of fixtures) {
    const env = closeAfter(t, environment());
    const beforeDigests = digest.mock.callCount(), beforeSigns = sign.mock.callCount();
    const response = await handleAdminRequest(req('login', input), env);
    assert.equal(response.status, 401);
    bodies.push(await response.text());
    assert.equal(digest.mock.callCount() - beforeDigests, 2);
    assert.equal(sign.mock.callCount() - beforeSigns, 4); // three OTPs plus IP hash
    assert.equal(env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_totp_state').get().last_step, 0);
    assert.equal(count(env.ADMIN_DB, 'login_failed'), 1);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  }
  assert.ok(bodies.every(body => body === bodies[0]));
  assertPrivate(bodies);
});

test('credentials in query, body or cookies are never used', async t => {
  t.mock.method(Date, 'now', () => NOW);
  const env = closeAfter(t, environment());
  const request = new Request(`https://admin-test.invalid/api/admin/login?token=${TOKEN_FIXTURE}&otp=081804`, {
    method: 'POST', headers: { Cookie: `token=${TOKEN_FIXTURE}; otp=081804` },
    body: JSON.stringify({ token: TOKEN_FIXTURE, otp: '081804' })
  });
  const response = await handleAdminRequest(request, env);
  assert.equal(response.status, 401);
});

test('login, session, replay rejection, next-step login and audit privacy', async t => {
  const clock = t.mock.method(Date, 'now', () => NOW);
  const env = closeAfter(t, environment());
  const login = await handleAdminRequest(req('login', { token: TOKEN_FIXTURE, otp: '081804' }), env);
  assert.equal(login.status, 200);
  const session = await login.json();
  assert.ok(typeof session.token === 'string');
  assert.equal(Date.parse(session.expiresAt), Math.floor(NOW / 1000) * 1000 + 900000);
  const sessionResponse = await handleAdminRequest(req('session', { token: session.token }), env);
  assert.equal(sessionResponse.status, 200);
  assert.equal((await sessionResponse.json()).ok, true);
  const rawResponse = await handleAdminRequest(req('session', { token: TOKEN_FIXTURE }), env);
  assert.equal(rawResponse.status, 401);
  const replay = await handleAdminRequest(req('login', { token: TOKEN_FIXTURE, otp: '081804' }), env);
  assert.equal(replay.status, 401);
  assert.equal(count(env.ADMIN_DB, 'login_success'), 1);
  clock.mock.mockImplementation(() => NEXT);
  const next = await handleAdminRequest(req('login', { token: TOKEN_FIXTURE, otp: '050471' }), env);
  assert.equal(next.status, 200);
  assert.equal(count(env.ADMIN_DB, 'login_success'), 2);
  assertPrivate(env.ADMIN_DB.sqlite.prepare('SELECT * FROM admin_actions').all(), [session.token, '081804', '050471']);
  const failures = env.ADMIN_DB.sqlite.prepare('SELECT count FROM admin_rate_limits WHERE key = ?').get('admin:login:global:failures');
  assert.equal(failures.count, 1); // only replay, successful logins do not count
  const unknown = await handleAdminRequest(req('future-path', { token: session.token }), env);
  assert.equal(unknown.status, 404);
  assert.equal((await handleAdminRequest(req('future-path'), env)).status, 401);
});

test('five IP failures lock even correct credentials, do not extend lock or log while locked', async t => {
  const clock = t.mock.method(Date, 'now', () => NOW);
  const env = closeAfter(t, environment());
  for (let i = 1; i <= 5; i++) {
    const response = await handleAdminRequest(req('login', { token: 'wrong', otp: '000000' }), env);
    assert.equal(response.status, i === 5 ? 429 : 401);
    if (i === 5) assert.equal(response.headers.get('Retry-After'), '600');
  }
  const locked = await handleAdminRequest(req('login', { token: TOKEN_FIXTURE, otp: '081804' }), env);
  assert.equal(locked.status, 429);
  assert.equal(count(env.ADMIN_DB, 'login_failed'), 5);
  assert.equal(count(env.ADMIN_DB, 'login_success'), 0);
  assert.equal(env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_totp_state').get().last_step, 0);
  clock.mock.mockImplementation(() => NOW + 600000);
  const response = await handleAdminRequest(req('login'), env);
  assert.equal(response.status, 401);
});

test('global failure 31 locks all IPs for 15 minutes; locked requests cannot log or consume steps', async t => {
  const env = closeAfter(t, environment());
  const clock = t.mock.method(Date, 'now', () => NOW);
  for (let i = 0; i < 30; i++) await recordLoginFailure(env.ADMIN_DB, `test-hash-${i}`, NOW);
  await checkLoginLock(env.ADMIN_DB, 'test-unseen-hash', NOW);
  await assert.rejects(recordLoginFailure(env.ADMIN_DB, 'test-hash-31', NOW), statusIs(429));
  await assert.rejects(checkLoginLock(env.ADMIN_DB, 'test-unseen-hash', NOW), statusIs(429));
  const countBefore = count(env.ADMIN_DB, 'login_failed');
  const response = await handleAdminRequest(req('login', { token: TOKEN_FIXTURE, otp: '081804' }), env);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), '900');
  await assert.rejects(recordLoginFailure(env.ADMIN_DB, 'test-new-hash', NOW), statusIs(429));
  assert.equal(count(env.ADMIN_DB, 'login_failed'), countBefore);
  assert.equal(await consumeTotpStep(env.ADMIN_DB, 37037036, 'test-new-hash', NOW), false);
  clock.mock.mockImplementation(() => NOW + 900000);
  await checkLoginLock(env.ADMIN_DB, 'test-new-hash', Date.now());
});

test('general admin limit is 300 per 10 minutes independently of login failures', async t => {
  const env = closeAfter(t, environment());
  for (let i = 0; i < 300; i++) await checkAdminRateLimit(env.ADMIN_DB, 'test-hash', NOW);
  await assert.rejects(checkAdminRateLimit(env.ADMIN_DB, 'test-hash', NOW), statusIs(429));
  await checkAdminRateLimit(env.ADMIN_DB, 'test-hash', NOW + 600000);
  await checkLoginLock(env.ADMIN_DB, 'test-hash', NOW);
});

test('concurrent replay has exactly one winner and transactional audit', async t => {
  const env = closeAfter(t, environment());
  const results = await Promise.all(Array.from({ length: 8 }, () => consumeTotpStep(env.ADMIN_DB, 37037036, 'test-hash', NOW)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(count(env.ADMIN_DB, 'login_success'), 1);
});

test('sessions reject expiry, future expiry, bad signature, malformed and oversized payloads', async t => {
  const env = closeAfter(t, environment());
  const config = getAdminConfig(env);
  const session = await issueAdminSession(config, NOW);
  const verify = token => verifyAdminSession(req('session', { token }), config, NOW);
  await verify(session.token);
  await assert.rejects(verifyAdminSession(req('session', { token: session.token }), config, NOW + 900000), statusIs(401));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SESSION_FIXTURE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  async function signed(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
    return `${body}.${Buffer.from(signature).toString('base64url')}`;
  }
  for (const token of ['bad', `${'A'.repeat(513)}.AA`, `${session.token.slice(0, -2)}xx`,
    await signed({ jti: crypto.randomUUID() }),
    await signed({ exp: Math.floor(NOW / 1000) + 901, jti: crypto.randomUUID() }),
    await signed({ exp: Math.floor(NOW / 1000) + 900, jti: crypto.randomUUID(), extra: true })]) {
    await assert.rejects(verify(token), statusIs(401));
  }
});

test('5xx catches log only sanitized errors; every error response has admin headers', async t => {
  t.mock.method(Date, 'now', () => NOW);
  const logged = [];
  t.mock.method(console, 'error', error => logged.push(String(error)));
  for (const path of ['login', 'session', 'future-path']) {
    const response = await handleAdminRequest(req(path), {});
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, '관리자 기능이 설정되지 않았어요.');
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
  const env = environment({ prepare() { throw new Error(TOKEN_FIXTURE); } });
  const response = await handleAdminRequest(req(), env);
  assert.equal(response.status, 500);
  assertPrivate(await response.json());
  assertPrivate(logged);
  assert.equal(logged.length, 4);
});

test('IP HMAC is stable per secret, and audit helper restricts login target', async t => {
  const env = closeAfter(t, environment());
  const a = await hashIp(req(), env), b = await hashIp(req(), env);
  assert.ok(a === b && !a.includes('192.0.2.1'));
  assert.ok(a !== await hashIp(req('login', { ip: '192.0.2.2' }), env));
  await recordAdminAction(env.ADMIN_DB, 'login_failed', 'admin', 'admin');
  await assert.rejects(recordAdminAction(env.ADMIN_DB, 'login_failed', 'admin', TOKEN_FIXTURE));
});

test('Access verifies RS256 signature, claims, JWKS caching and key rotation', async t => {
  const env = closeAfter(t, environment());
  const clock = t.mock.method(Date, 'now', () => NOW);
  const config = getAdminConfig({ ...env, ACCESS_TEAM_DOMAIN: 'unit-test.cloudflareaccess.com', ACCESS_AUD: 'test-audience' });
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
  const first = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const rotated = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  let jwk = { ...await crypto.subtle.exportKey('jwk', first.publicKey), kid: 'test-key-1', alg: 'RS256', use: 'sig' };
  let fetches = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, `${config.access.issuer}/cdn-cgi/access/certs`);
    assert.equal(options.redirect, 'error');
    fetches++;
    return Response.json({ keys: [jwk] });
  });
  async function jwt({ key = first.privateKey, kid = 'test-key-1', header = {}, claims = {} } = {}) {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid, ...header })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ iss: config.access.issuer, aud: ['test-audience'], exp: Math.floor(NOW / 1000) + 300, ...claims })).toString('base64url');
    const s = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${h}.${p}`));
    return `${h}.${p}.${Buffer.from(s).toString('base64url')}`;
  }
  const accessRequest = token => req('session', { headers: { 'Cf-Access-Jwt-Assertion': token } });
  await assert.rejects(verifyAccessJwt(req('session'), config, NOW), statusIs(401));
  await assert.rejects(verifyAccessJwt(accessRequest('present-only'), config, NOW), statusIs(401));
  const valid = await jwt();
  await verifyAccessJwt(accessRequest(valid), config, NOW);
  await verifyAccessJwt(accessRequest(valid), config, NOW);
  assert.equal(fetches, 1);
  for (const token of [await jwt({ claims: { aud: 'wrong' } }), await jwt({ claims: { iss: 'https://other.invalid' } }),
    await jwt({ claims: { exp: Math.floor(NOW / 1000) } }), await jwt({ header: { alg: 'HS256' } }),
    await jwt({ key: rotated.privateKey }), await jwt({ claims: { nbf: Math.floor(NOW / 1000) + 60 } })]) {
    await assert.rejects(verifyAccessJwt(accessRequest(token), config, NOW), statusIs(401));
  }
  jwk = { ...await crypto.subtle.exportKey('jwk', rotated.publicKey), kid: 'test-key-2', alg: 'RS256', use: 'sig' };
  clock.mock.mockImplementation(() => NOW + 5001);
  await verifyAccessJwt(accessRequest(await jwt({ key: rotated.privateKey, kid: 'test-key-2' })), config, NOW + 5001);
  assert.equal(fetches, 2);
  clock.mock.mockImplementation(() => NOW + 66000);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('test-network-failure'); });
  await assert.rejects(verifyAccessJwt(accessRequest(valid), config, NOW + 66000), statusIs(503));
});

test('migration preserves local TEST rows, defaults and cascades; rollback removes only added schema', t => {
  const env = closeAfter(t, environment(memoryAdminD1(), memoryD1(false)));
  const db = env.DB.sqlite;
  db.exec(`CREATE TABLE posts (id TEXT PRIMARY KEY, nickname TEXT, created_at TEXT);
    CREATE TABLE post_comments (id TEXT PRIMARY KEY, post_id TEXT REFERENCES posts(id) ON DELETE CASCADE, nickname TEXT);`);
  db.prepare('INSERT INTO posts VALUES (?, ?, ?)').run('[TEST]post', '[TEST]admin', '2005-03-18');
  db.prepare('INSERT INTO post_comments VALUES (?, ?, ?)').run('[TEST]comment', '[TEST]post', '[TEST]admin');
  const before = JSON.stringify(db.prepare('SELECT * FROM posts').all());
  const migration = readFileSync(new URL('../cloudflare/migrations/0001_admin_security.sql', import.meta.url), 'utf8');
  const rollback = readFileSync(new URL('../cloudflare/rollbacks/0001_admin_security.sql', import.meta.url), 'utf8');
  db.exec(migration);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_comments').get().n, 1);
  for (const table of ['posts', 'post_comments']) {
    const row = db.prepare(`SELECT hidden, hidden_at FROM ${table}`).get();
    assert.equal(row.hidden, 0);
    assert.equal(row.hidden_at, null);
  }
  assert.equal(env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_totp_state WHERE id = ?').get(1).last_step, 0);
  db.exec(rollback);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM posts').all()), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_comments').get().n, 1);
  db.prepare('DELETE FROM posts WHERE id = ?').run('[TEST]post');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM post_comments').get().n, 0);
});

test('an audit-write failure rolls back the replay-step update', async t => {
  const env = closeAfter(t, environment());
  env.ADMIN_DB.sqlite.exec("CREATE TRIGGER test_audit_failure BEFORE INSERT ON admin_actions BEGIN SELECT RAISE(ABORT, 'test audit failure'); END");
  await assert.rejects(consumeTotpStep(env.ADMIN_DB, 37037036, 'test-hash', NOW));
  assert.equal(env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_totp_state').get().last_step, 0);
});

test('login and session use only ADMIN_DB and preserve unrelated public rate limits',async t=>{
  t.mock.method(Date,'now',()=>NOW);
  const env=closeAfter(t,environment());
  env.DB.sqlite.prepare('INSERT INTO rate_limits (key,count,reset_at) VALUES (?,?,?)').run('public:test',2,NOW+600000);
  const noContentQueries={...env,DB:{prepare(){throw new Error('Authentication touched content DB');}}};
  const login=await handleAdminRequest(req('login',{token:TOKEN_FIXTURE,otp:'081804'}),noContentQueries);
  assert.equal(login.status,200);
  const session=await login.json();
  assert.equal((await handleAdminRequest(req('session',{token:session.token}),noContentQueries)).status,200);
  assert.equal(env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_totp_state WHERE id = ?').get(1).last_step,Math.floor(NOW/30000));
  assert.equal(env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_actions').get().n,1);
  assert.ok(env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_rate_limits').get().n>0);
  assert.equal(env.DB.sqlite.prepare('SELECT count FROM rate_limits WHERE key = ?').get('public:test').count,2);
});

test('ADMIN_DB schema migration and rollback contain only the three security tables',t=>{
  const db=memoryD1(false);t.after(()=>db.sqlite.close());
  db.sqlite.exec(readFileSync(new URL('../cloudflare/admin/migrations/0001_admin_storage.sql',import.meta.url),'utf8'));
  const names=db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map(r=>r.name);
  assert.deepEqual(names,['admin_actions','admin_rate_limits','admin_totp_state']);
  assert.equal(db.sqlite.prepare('SELECT last_step FROM admin_totp_state WHERE id = ?').get(1).last_step,0);
  db.sqlite.exec(readFileSync(new URL('../cloudflare/admin/rollbacks/0001_admin_storage.sql',import.meta.url),'utf8'));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'table'").get().n,0);
});
