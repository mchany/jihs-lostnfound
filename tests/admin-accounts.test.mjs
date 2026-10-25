import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { memoryD1, memoryAdminD1 } from './d1.mjs';
import { handleAdminRequest, getAdminConfig, issueAdminSession } from '../functions/_shared/admin.js';
import { handleModerationRequest } from '../functions/_shared/admin-moderation.js';

// The only OTP secret in these tests is the public RFC 6238 SHA-1 vector.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const TOKEN = 'unit-test-placeholder-token-not-a-credential';
const SESSION = 'unit-test-placeholder-session-not-a-credential';
const PEPPER = 'unit-test-placeholder-password-pepper-not-a-credential';
const PASSWORD = 'unit-test-password-phrase';
const NOW = 1_111_111_109_000;
const NEXT = 1_111_111_111_000;
Object.defineProperty(webcrypto.subtle, 'timingSafeEqual', {
  configurable: true, value: (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b))
});

function fixture(t, extras = {}) {
  const clock = t.mock.method(Date, 'now', () => NOW);
  const env = { DB: memoryD1(), ADMIN_DB: memoryAdminD1(), ADMIN_TOKEN: TOKEN,
    ADMIN_TOTP_SECRET: RFC_SECRET, ADMIN_SESSION_SECRET: SESSION, ADMIN_PASSWORD_PEPPER: PEPPER,
    IMAGES: { async delete() {} }, ...extras };
  t.after(() => { env.DB.sqlite.close(); env.ADMIN_DB.sqlite.close(); });
  function request(path, { token, otp, data, method = 'POST', headers = {} } = {}) {
    return new Request('https://account-test.invalid/api/admin/' + path, {
      method, headers: { 'CF-Connecting-IP': '192.0.2.5',
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(otp ? { 'X-Admin-OTP': otp } : {}),
        ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(data ? { body: JSON.stringify(data) } : {})
    });
  }
  const call = (path, options) => handleAdminRequest(request(path, options), env);
  async function start(token = TOKEN, otp = '081804') {
    const response = await call('register/start', { token, otp });
    assert.equal(response.status, 200);
    return response.json();
  }
  async function complete(registrationToken, id = 'operator01', password = PASSWORD) {
    return call('register/complete', { token: registrationToken, data: { id, password } });
  }
  async function register(id = 'operator01', token = TOKEN) {
    const grant = await start(token);
    const response = await complete(grant.registrationToken, id);
    assert.equal(response.status, 201);
    return { ...await response.json(), grant };
  }
  return { env, clock, request, call, start, complete, register };
}

test('existing administrator registers with unchanged factors, keeps old sessions, and signs in with ID/password/OTP', async t => {
  const f = fixture(t);
  const oldSession = await issueAdminSession(getAdminConfig(f.env), NOW);
  const registered = await f.register();
  assert.equal(registered.adminId, 'operator01');
  assert.equal(f.env.ADMIN_TOKEN, TOKEN);
  assert.equal(f.env.ADMIN_TOTP_SECRET, RFC_SECRET);
  assert.equal(f.env.ADMIN_SESSION_SECRET, SESSION);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_totp_state WHERE id = ?').get(1).last_step, Math.floor(NOW / 30000));
  for (const token of [registered.token, oldSession.token]) {
    const response = await f.call('session', { method: 'GET', token });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).adminId, 'operator01');
  }
  const replay = await f.call('login', { otp: '081804', data: { id: 'operator01', password: PASSWORD } });
  assert.equal(replay.status, 401);
  f.clock.mock.mockImplementation(() => NEXT);
  const loggedIn = await f.call('login', { otp: '050471', data: { id: 'operator01', password: PASSWORD } });
  assert.equal(loggedIn.status, 200);
  assert.equal((await loggedIn.json()).adminId, 'operator01');
  assert.equal((await f.call('login', { token: TOKEN, otp: '050471' })).status, 401);
  assert.equal((await f.call('register/start', { token: TOKEN, otp: '050471' })).status, 409);
  const stored = f.env.ADMIN_DB.sqlite.prepare('SELECT * FROM admin_accounts').get();
  assert.notEqual(stored.password_hash, PASSWORD);
  assert.equal(stored.password_salt.length, 32);
  assert.equal(stored.password_iterations, 100000);
  assert.ok(!JSON.stringify(registered).includes('password_hash'));
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT actor_id FROM admin_actions WHERE event_type = ?').get('password_login').actor_id, 'operator01');
});

test('issued credentials have independent replay state and the chosen login ID drives moderation audits', async t => {
  const extra = 'unit-test-placeholder-staff-token-not-a-credential';
  const f = fixture(t, { ADMIN_TOKEN_STAFF01: extra, ADMIN_TOTP_SECRET_STAFF01: RFC_SECRET });
  // Reusing the public vector in fixtures is intentional; no runtime keys are generated.
  assert.equal((await f.call('login', { token: TOKEN, otp: '081804' })).status, 200);
  const account = await f.register('teacher7', extra);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_identity_totp_state WHERE credential_id = ?').get('staff01').last_step, Math.floor(NOW / 30000));
  delete f.env.ADMIN_TOKEN_STAFF01; // A consumed additional invitation is no longer needed for login.
  f.clock.mock.mockImplementation(() => NEXT);
  const response = await f.call('login', { otp: '050471', data: { id: 'teacher7', password: PASSWORD } });
  assert.equal(response.status, 200);
  const session = await response.json();
  const id = crypto.randomUUID();
  f.env.DB.sqlite.prepare(`INSERT INTO posts
    (id,type,item,location,simple_description,nickname,password_salt,password_hash,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, 'lost', '[TEST] item', '[TEST] place', '[TEST] text',
      '[TEST] author', 'unused-test-salt', 'unused-test-hash', new Date(NOW).toISOString(), new Date(NOW).toISOString());
  for (const [suffix, method] of [['/hide', 'POST'], ['/unhide', 'POST'], ['?force=1', 'DELETE']]) {
    const result = await handleModerationRequest(f.request(`posts/${id}${suffix}`, { method, token: session.token }), f.env);
    assert.equal(result.status, 200);
  }
  const rows = f.env.ADMIN_DB.sqlite.prepare('SELECT actor_id, action, status FROM admin_actions WHERE target_type = ?').all('post');
  assert.deepEqual(rows.map(row => row.actor_id), ['teacher7', 'teacher7', 'teacher7']);
  assert.deepEqual(rows.map(row => row.action), ['hide', 'unhide', 'force_delete']);
  assert.ok(rows.every(row => row.status === 'ok'));
  const privateValues = [TOKEN, SESSION, PEPPER, PASSWORD, RFC_SECRET, '192.0.2.5', 'password_hash', 'password_salt'];
  for (const secret of privateValues) assert.ok(!JSON.stringify(rows).includes(secret));
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 0);
  assert.ok(account.token);
});

test('legacy token login cannot race account registration to bypass the new password', async t => {
  const f = fixture(t);
  const grant = await f.start();
  f.clock.mock.mockImplementation(() => NEXT);
  const prepare = f.env.ADMIN_DB.prepare.bind(f.env.ADMIN_DB);
  let registered = false;
  t.mock.method(f.env.ADMIN_DB, 'prepare', sql => {
    const statement = prepare(sql);
    if (sql === 'SELECT id FROM admin_accounts WHERE credential_id = ? LIMIT ?') {
      const first = statement.first.bind(statement);
      statement.first = async () => {
        const snapshot = await first();
        if (!snapshot && !registered) {
          registered = true;
          assert.equal((await f.complete(grant.registrationToken)).status, 201);
        }
        return snapshot;
      };
    }
    return statement;
  });
  assert.equal((await f.call('login', { token: TOKEN, otp: '050471' })).status, 401);
  assert.equal(registered, true);
  assert.equal((await f.call('login', { otp: '050471', data: { id: 'operator01', password: PASSWORD } })).status, 200);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_actions WHERE event_type = ?')
    .get('password_login').n, 1);
});

test('registration grants cannot access admin APIs, be substituted by sessions, or survive expiration and tampering', async t => {
  const f = fixture(t);
  const grant = await f.start();
  assert.equal((await f.call('session', { method: 'GET', token: grant.registrationToken })).status, 401);
  const normal = await issueAdminSession(getAdminConfig(f.env), NOW);
  assert.equal((await f.complete(normal.token)).status, 401);
  const parts = grant.registrationToken.split('.');
  const replacement = parts[1].startsWith('A') ? 'B' : 'A';
  parts[1] = replacement + parts[1].slice(1);
  assert.equal((await f.complete(parts.join('.'))).status, 401);
  f.clock.mock.mockImplementation(() => NOW + 300000);
  assert.equal((await f.complete(grant.registrationToken)).status, 401);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_accounts').get().n, 0);
});

test('one invitation can create only one account under concurrent completion', async t => {
  const f = fixture(t);
  const grant = await f.start();
  const results = await Promise.all([f.complete(grant.registrationToken, 'operator01'), f.complete(grant.registrationToken, 'operator02')]);
  assert.equal(results.filter(result => result.status === 201).length, 1);
  assert.ok(results.every(result => [201, 401, 409].includes(result.status)));
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_accounts').get().n, 1);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_registration_tickets').get().n, 0);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_actions WHERE event_type = ?').get('registration_complete').n, 1);
});

test('invalid and duplicate usernames do not consume a valid registration grant', async t => {
  const extra = 'unit-test-placeholder-second-token-not-a-credential';
  const f = fixture(t, { ADMIN_TOKEN_STAFF02: extra, ADMIN_TOTP_SECRET_STAFF02: RFC_SECRET });
  await f.register('operator01');
  const grant = await f.start(extra);
  for (const id of ['ab', 'Operator', 'operator_01', '<script>', 'admin', 'unknown', 'unregistered']) {
    assert.equal((await f.complete(grant.registrationToken, id)).status, 400);
  }
  assert.equal((await f.complete(grant.registrationToken, 'operator01')).status, 409);
  assert.equal((await f.complete(grant.registrationToken, 'operator02', 'short')).status, 400);
  assert.equal((await f.complete(grant.registrationToken, 'operator02')).status, 201);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_accounts').get().n, 2);
});

test('wrong ID, password and OTP use the same 401 and lock failures without writing password material to audits', async t => {
  const f = fixture(t);
  await f.register();
  f.clock.mock.mockImplementation(() => NEXT);
  const inputs = [
    { id: 'unknown', password: PASSWORD, otp: '050471' },
    { id: 'operator01', password: 'wrong-password-phrase', otp: '050471' },
    { id: 'operator01', password: PASSWORD, otp: '000000' },
    { id: 'unknown', password: 'wrong-password-phrase', otp: '000000' }
  ];
  const messages = [];
  for (const input of inputs) {
    const response = await f.call('login', { otp: input.otp, data: { id: input.id, password: input.password } });
    assert.equal(response.status, 401); messages.push(await response.text());
  }
  assert.equal(new Set(messages).size, 1);
  const locked = await f.call('login', { otp: '000000', data: { id: 'operator01', password: PASSWORD } });
  assert.equal(locked.status, 429);
  assert.equal(locked.headers.get('Retry-After'), '600');
  assert.equal((await f.call('login', { otp: '050471', data: { id: 'operator01', password: PASSWORD } })).status, 429);
  const audits = f.env.ADMIN_DB.sqlite.prepare('SELECT * FROM admin_actions WHERE action = ?').all('login_failed');
  assert.ok(audits.every(row => row.actor_id === 'unknown'));
  for (const value of [PASSWORD, PEPPER, TOKEN, RFC_SECRET, '192.0.2.5']) assert.ok(!JSON.stringify(audits).includes(value));
});

test('disabled accounts and bumped auth versions invalidate sessions, including inherited legacy sessions', async t => {
  const f = fixture(t);
  const old = await issueAdminSession(getAdminConfig(f.env), NOW);
  const account = await f.register();
  f.env.ADMIN_DB.sqlite.prepare('UPDATE admin_accounts SET auth_version = ? WHERE username = ?').run(2, 'operator01');
  assert.equal((await f.call('session', { method: 'GET', token: account.token })).status, 401);
  assert.equal((await f.call('session', { method: 'GET', token: old.token })).status, 401);
  f.env.ADMIN_DB.sqlite.prepare('UPDATE admin_accounts SET enabled = ? WHERE username = ?').run(0, 'operator01');
  assert.equal((await f.call('session', { method: 'GET', token: old.token })).status, 401);
  f.clock.mock.mockImplementation(() => NEXT);
  assert.equal((await f.call('login', { otp: '050471', data: { id: 'operator01', password: PASSWORD } })).status, 401);
});

test('registration is atomic with its audit and preserves consumed OTP state when the account transaction fails', async t => {
  const f = fixture(t);
  const grant = await f.start();
  f.env.ADMIN_DB.sqlite.exec(`CREATE TRIGGER fail_account_audit BEFORE INSERT ON admin_actions
    WHEN NEW.event_type = 'registration_complete' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
  const logged = [];
  t.mock.method(console, 'error', value => logged.push(String(value)));
  assert.equal((await f.complete(grant.registrationToken)).status, 500);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_accounts').get().n, 0);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_registration_tickets').get().n, 1);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_totp_state').get().last_step, Math.floor(NOW / 30000));
  assert.equal(logged.length, 1);
  assert.ok(!JSON.stringify(logged).includes('fixture failure'));
  f.env.ADMIN_DB.sqlite.exec('DROP TRIGGER fail_account_audit');
  assert.equal((await f.complete(grant.registrationToken)).status, 201);
});

test('new password configuration is required for registration while existing token login remains available', async t => {
  const f = fixture(t);
  const logged = [];
  t.mock.method(console, 'error', error => logged.push(String(error)));
  delete f.env.ADMIN_PASSWORD_PEPPER;
  assert.equal((await f.call('register/start', { token: TOKEN, otp: '081804' })).status, 503);
  assert.equal((await f.call('login', { token: TOKEN, otp: '081804' })).status, 200);
  f.env.ADMIN_PASSWORD_PEPPER = SESSION;
  assert.equal((await f.call('register/start', { token: TOKEN, otp: '050471' })).status, 503);
  f.env.ADMIN_TOKEN_STAFF01 = 'unit-test-placeholder-staff-pepper-collision';
  f.env.ADMIN_TOTP_SECRET_STAFF01 = RFC_SECRET;
  f.env.ADMIN_PASSWORD_PEPPER = f.env.ADMIN_TOKEN_STAFF01;
  assert.equal((await f.call('register/start', { token: TOKEN, otp: '050471' })).status, 503);
  assert.equal(logged.length, 3);
  assert.ok(!JSON.stringify(logged).includes(SESSION));
});

test('registration-start and password-login audit failures roll back the corresponding identity OTP step', async t => {
  const extra = 'unit-test-placeholder-audit-token-not-a-credential';
  const f = fixture(t, { ADMIN_TOKEN_STAFF01: extra, ADMIN_TOTP_SECRET_STAFF01: RFC_SECRET });
  const logged = [];
  t.mock.method(console, 'error', error => logged.push(String(error)));
  f.env.ADMIN_DB.sqlite.exec(`CREATE TRIGGER fail_start_audit BEFORE INSERT ON admin_actions
    WHEN NEW.event_type = 'registration_start' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
  assert.equal((await f.call('register/start', { token: extra, otp: '081804' })).status, 500);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_identity_totp_state').get().n, 0);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_registration_tickets').get().n, 0);
  f.env.ADMIN_DB.sqlite.exec('DROP TRIGGER fail_start_audit');
  await f.register('teacher7', extra);
  f.clock.mock.mockImplementation(() => NEXT);
  f.env.ADMIN_DB.sqlite.exec(`CREATE TRIGGER fail_login_audit BEFORE INSERT ON admin_actions
    WHEN NEW.event_type = 'password_login' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
  assert.equal((await f.call('login', { otp: '050471', data: { id: 'teacher7', password: PASSWORD } })).status, 500);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_identity_totp_state WHERE credential_id = ?')
    .get('staff01').last_step, Math.floor(NOW / 30000));
  f.env.ADMIN_DB.sqlite.exec('DROP TRIGGER fail_login_audit');
  assert.equal((await f.call('login', { otp: '050471', data: { id: 'teacher7', password: PASSWORD } })).status, 200);
  assert.equal(logged.length, 2);
  assert.ok(!JSON.stringify(logged).includes('fixture failure'));
});

test('new auth routes enforce Origin and never use the public content database', async t => {
  const f = fixture(t);
  f.env.DB = { prepare() { throw new Error('Authentication accessed public DB'); }, sqlite: f.env.DB.sqlite };
  assert.equal((await f.call('register/start', { token: TOKEN, otp: '081804', headers: { Origin: 'https://other.invalid' } })).status, 403);
  const grant = await f.start();
  assert.equal((await f.call('register/complete', { token: grant.registrationToken,
    data: { id: 'operator01', password: PASSWORD }, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await f.complete(grant.registrationToken)).status, 201);
  f.clock.mock.mockImplementation(() => NEXT);
  assert.equal((await f.call('login', { otp: '050471', data: { id: 'operator01', password: PASSWORD } })).status, 200);
});

test('account migration and additive rollback preserve old TOTP state, audits, and rate limits', t => {
  const db = memoryD1(false); t.after(() => db.sqlite.close());
  db.sqlite.exec(readFileSync(new URL('../cloudflare/admin/migrations/0001_admin_storage.sql', import.meta.url), 'utf8'));
  db.sqlite.prepare('UPDATE admin_totp_state SET last_step = ? WHERE id = ?').run(12345, 1);
  db.sqlite.prepare('INSERT INTO admin_actions (id,action,target_type,target_id,created_at) VALUES (?,?,?,?,?)')
    .run('old-audit', 'login_success', 'admin', 'admin', new Date(NOW).toISOString());
  db.sqlite.prepare('INSERT INTO admin_rate_limits VALUES (?,?,?)').run('old-limit', 2, NOW + 600000);
  db.sqlite.exec(readFileSync(new URL('../cloudflare/admin/migrations/0002_admin_accounts.sql', import.meta.url), 'utf8'));
  assert.equal(db.sqlite.prepare('SELECT actor_id FROM admin_actions WHERE id = ?').get('old-audit').actor_id, 'admin');
  assert.equal(db.sqlite.prepare('SELECT last_step FROM admin_totp_state').get().last_step, 12345);
  assert.equal(db.sqlite.prepare('SELECT count FROM admin_rate_limits WHERE key = ?').get('old-limit').count, 2);
  db.sqlite.exec(readFileSync(new URL('../cloudflare/admin/rollbacks/0002_admin_accounts.sql', import.meta.url), 'utf8'));
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_actions').get().n, 1);
  assert.equal(db.sqlite.prepare('SELECT last_step FROM admin_totp_state').get().last_step, 12345);
});
