import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { memoryD1, memoryAdminD1 } from './d1.mjs';
import { handleAdminRequest, issueAdminSession, getAdminConfig, recordAdminAction, updateAdminActionStatus } from '../functions/_shared/admin.js';
import { handleModerationRequest } from '../functions/_shared/admin-moderation.js';
import { formatAdminLog, formatLogTime } from '../public/js/admin-log-format.js';
import { recordExpiredSessions } from '../functions/_shared/admin-audit.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const TOKEN = 'unit-test-placeholder-activity-token-not-a-credential';
const SESSION = 'unit-test-placeholder-activity-session-not-a-credential';
const PEPPER = 'unit-test-placeholder-activity-pepper-not-a-credential';
const PASSWORD = 'unit-test-password-phrase';
const NOW = 1_111_111_109_000, NEXT = 1_111_111_111_000;
Object.defineProperty(webcrypto.subtle, 'timingSafeEqual', {
  configurable: true, value: (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b))
});

async function fixture(t) {
  const clock = t.mock.method(Date, 'now', () => NOW);
  const env = { DB: memoryD1(), ADMIN_DB: memoryAdminD1(), ADMIN_TOKEN: TOKEN,
    ADMIN_TOTP_SECRET: RFC_SECRET, ADMIN_SESSION_SECRET: SESSION, ADMIN_PASSWORD_PEPPER: PEPPER,
    IMAGES: { async delete() {} } };
  t.after(() => { env.DB.sqlite.close(); env.ADMIN_DB.sqlite.close(); });
  const session = await issueAdminSession(getAdminConfig(env), NOW);
  function request(path, { method = 'GET', token = session.token, data, headers = {} } = {}) {
    return new Request('https://activity-test.invalid/api/admin/' + path, { method,
      headers: { Authorization: `Bearer ${token}`, 'CF-Connecting-IP': '192.0.2.8',
        ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(data ? { body: JSON.stringify(data) } : {}) });
  }
  const call = (path, options) => handleAdminRequest(request(path, options), env);
  const moderate = (path, options) => handleModerationRequest(request(path, options), env);
  function seed() {
    const postId = crypto.randomUUID(), commentId = crypto.randomUUID();
    env.DB.sqlite.prepare(`INSERT INTO posts
      (id,type,item,location,simple_description,nickname,password_salt,password_hash,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(postId, 'lost', '[TEST] 우산', '[TEST] 장소', '[TEST] 설명',
        '[TEST] 작성자', 'unused', 'unused', new Date(NOW).toISOString(), new Date(NOW).toISOString());
    env.DB.sqlite.prepare(`INSERT INTO post_comments
      (id,post_id,nickname,content,password_salt,password_hash,created_at)
      VALUES (?,?,?,?,?,?,?)`).run(commentId, postId, '[TEST] 댓글 작성자', '[TEST] 댓글\n<script>alert(1)</script>',
        'unused', 'unused', new Date(NOW).toISOString());
    return { postId, commentId };
  }
  return { env, clock, session, request, call, moderate, seed };
}

test('all post/comment moderation actions retain their title/content and actor after permanent deletion', async t => {
  const f = await fixture(t), { postId, commentId } = f.seed();
  for (const [type, id] of [['comments', commentId], ['posts', postId]]) {
    for (const action of ['hide', 'unhide']) assert.equal((await f.moderate(`${type}/${id}/${action}`, { method: 'POST' })).status, 200);
    assert.equal((await f.moderate(`${type}/${id}?force=1`, { method: 'DELETE' })).status, 200);
  }
  const response = await f.call('logs');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  const result = await response.json();
  assert.equal(result.logs.length, 6);
  for (const log of result.logs) {
    assert.equal(log.adminId, 'admin');
    assert.ok(['hide', 'unhide', 'force_delete'].includes(log.eventType));
    assert.equal(log.targetText, log.targetType === 'post' ? '[TEST] 우산' : '[TEST] 댓글\n<script>alert(1)</script>');
    assert.equal(log.targetId, log.targetType === 'post' ? postId : commentId);
    assert.equal(log.createdAt, new Date(NOW).toISOString());
  }
  for (const secret of [TOKEN, SESSION, PEPPER, RFC_SECRET, '192.0.2.8', 'password_hash', 'password_salt', 'sessionId']) {
    assert.ok(!JSON.stringify(result).includes(secret));
  }
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 0);
  assert.equal(f.env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM post_comments').get().n, 0);
});

test('activity events and original audit metadata reject UPDATE, DELETE, REPLACE and UPSERT', async t => {
  const f = await fixture(t);
  const id = await recordAdminAction(f.env.ADMIN_DB, 'hide', 'post', crypto.randomUUID(), 'ok', 'teacher7', 'hide', '[TEST] 원본 제목');
  for (const table of ['admin_actions', 'admin_audit_events']) {
    for (const sql of [`UPDATE ${table} SET actor_id = ? WHERE id = ?`, `DELETE FROM ${table} WHERE id = ?`]) {
      assert.throws(() => f.env.ADMIN_DB.sqlite.prepare(sql).run(...(sql.startsWith('UPDATE') ? ['changed', id] : [id])));
    }
    const row = f.env.ADMIN_DB.sqlite.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
    const columns = Object.keys(row), values = Object.values(row);
    const insert = `INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`;
    assert.throws(() => f.env.ADMIN_DB.sqlite.prepare('INSERT OR REPLACE ' + insert).run(...values));
    assert.throws(() => f.env.ADMIN_DB.sqlite.prepare('INSERT ' + insert + ' ON CONFLICT(id) DO UPDATE SET actor_id = excluded.actor_id').run(...values));
    assert.equal(f.env.ADMIN_DB.sqlite.prepare(`SELECT actor_id FROM ${table} WHERE id = ?`).get(id).actor_id, 'teacher7');
  }
  const pending = await recordAdminAction(f.env.ADMIN_DB, 'delete', 'post', crypto.randomUUID(), 'pending', 'teacher7', 'delete', '[TEST] 제목');
  assert.throws(() => f.env.ADMIN_DB.sqlite.prepare('UPDATE admin_actions SET target_text = ? WHERE id = ?').run('changed', pending));
  await updateAdminActionStatus(f.env.ADMIN_DB, pending, 'ok');
  await assert.rejects(updateAdminActionStatus(f.env.ADMIN_DB, pending, 'failed'));
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_audit_events').get().n, 2);
});

test('logs have no mutation endpoint and require a valid unexpired signed session', async t => {
  const f = await fixture(t);
  for (const token of ['', TOKEN, 'invalid', f.session.token.slice(0, -3) + 'bad']) {
    assert.equal((await f.call('logs', { token })).status, 401);
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const response = await f.call('logs', { method });
    assert.equal(response.status, 405); assert.equal(response.headers.get('Allow'), 'GET');
  }
  assert.equal((await f.call('logs', { method: 'DELETE', headers: { Origin: 'https://other.invalid' } })).status, 403);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_audit_events').get().n, 0);
  f.clock.mock.mockImplementation(() => NOW + 900000);
  assert.equal((await f.call('logs')).status, 401);
});

test('logout records once, revokes only that session, and checks Origin', async t => {
  const f = await fixture(t);
  const other = await issueAdminSession(getAdminConfig(f.env), NOW);
  assert.equal((await f.call('logout', { method: 'POST', headers: { Origin: 'https://other.invalid' } })).status, 403);
  const concurrent = await Promise.all([f.call('logout', { method: 'POST' }), f.call('logout', { method: 'POST' })]);
  assert.ok(concurrent.every(response => [200, 401].includes(response.status)));
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_audit_events WHERE event_type = ?').get('logout').n, 1);
  assert.equal((await f.call('session')).status, 401);
  assert.equal((await f.moderate('posts')).status, 401);
  assert.equal((await f.call('logs')).status, 401);
  assert.equal((await f.call('session', { token: other.token })).status, 200);
  const event = f.env.ADMIN_DB.sqlite.prepare('SELECT actor_id,event_type FROM admin_audit_events').get();
  assert.deepEqual({ ...event }, { actor_id: 'admin', event_type: 'logout' });
});

test('logout audit failure rolls back revocation and logs only a sanitized error', async t => {
  const f = await fixture(t), logged = [];
  t.mock.method(console, 'error', error => logged.push(String(error)));
  f.env.ADMIN_DB.sqlite.exec(`CREATE TRIGGER fail_logout BEFORE INSERT ON admin_audit_events
    WHEN NEW.event_type = 'logout' BEGIN SELECT RAISE(ABORT, 'fixture private error'); END`);
  assert.equal((await f.call('logout', { method: 'POST' })).status, 500);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_session_revocations').get().n, 0);
  assert.equal((await f.call('session')).status, 200);
  assert.equal(logged.length, 1); assert.ok(!logged[0].includes('fixture private error'));
});

test('server-tracked expiry is logged once at its expiry time even without a browser request', async t => {
  const f = await fixture(t);
  const tracked = await issueAdminSession(getAdminConfig(f.env), NOW,
    { id: crypto.randomUUID(), username: 'mchanystaff0', auth_version: 1 }, f.env.ADMIN_DB);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_session_expiries').get().n, 1);
  assert.equal((await f.call('logs?category=auth').then(r => r.json())).logs.length, 0);
  const expiry = Date.parse(tracked.expiresAt);
  const pendingId = f.env.ADMIN_DB.sqlite.prepare('SELECT session_id FROM admin_session_expiries').get().session_id;
  f.clock.mock.mockImplementation(() => expiry + 123456);
  const reader = await issueAdminSession(getAdminConfig(f.env), expiry + 123456);
  const results = await Promise.all([0, 1].map(() => f.call('logs?category=auth', { token: reader.token }).then(r => r.json())));
  for (const result of results) {
    assert.equal(result.logs.length, 1);
    const log = result.logs[0];
    assert.equal(log.adminId, 'mchanystaff0'); assert.equal(log.eventType, 'logout');
    assert.equal(log.reason, 'session_expired'); assert.equal(log.createdAt, tracked.expiresAt);
    assert.equal(formatAdminLog(log), `${formatLogTime(tracked.expiresAt)} 관리자 mchanystaff0가 로그아웃했습니다. (세션 만료)`);
    assert.ok(!JSON.stringify(result).includes(tracked.token));
    assert.ok(!JSON.stringify(result).includes(pendingId));
    assert.ok(!JSON.stringify(result).includes('sessionId'));
  }
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_session_expiries').get().n, 0);
  assert.equal((await f.call('logs?category=content', { token: reader.token }).then(r => r.json())).logs.length, 0);
  assert.equal((await f.call('session', { token: tracked.token })).status, 401);
});

test('explicit logout suppresses expiry while an independent session expires normally', async t => {
  const f = await fixture(t);
  const first = await issueAdminSession(getAdminConfig(f.env), NOW, null, f.env.ADMIN_DB);
  const second = await issueAdminSession(getAdminConfig(f.env), NOW, null, f.env.ADMIN_DB);
  assert.equal((await f.call('logout', { method: 'POST', token: first.token })).status, 200);
  const expiry = Date.parse(second.expiresAt);
  await recordExpiredSessions(f.env.ADMIN_DB, expiry - 1);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_audit_events').get().n, 1);
  await recordExpiredSessions(f.env.ADMIN_DB, expiry);
  await recordExpiredSessions(f.env.ADMIN_DB, expiry + 1000);
  const logs = f.env.ADMIN_DB.sqlite.prepare('SELECT target_text FROM admin_audit_events').all();
  assert.equal(logs.length, 2);
  assert.equal(logs.filter(row => row.target_text === 'session_expired').length, 1);
  assert.equal(logs.filter(row => row.target_text === null).length, 1);
});

test('expiry audit failure retains pending sessions for retry, without exposing DB errors', async t => {
  const f = await fixture(t), logged = [];
  await issueAdminSession(getAdminConfig(f.env), NOW, null, f.env.ADMIN_DB);
  f.env.ADMIN_DB.sqlite.exec(`CREATE TRIGGER fail_expiry BEFORE INSERT ON admin_audit_events
    WHEN NEW.target_text = 'session_expired' BEGIN SELECT RAISE(ABORT, 'private fixture'); END`);
  f.clock.mock.mockImplementation(() => NOW + 900000);
  const reader = await issueAdminSession(getAdminConfig(f.env), NOW + 900000);
  t.mock.method(console, 'error', error => logged.push(String(error)));
  assert.equal((await f.call('logs', { token: reader.token })).status, 500);
  assert.equal(logged.length, 1); assert.ok(!logged[0].includes('private fixture'));
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_session_expiries').get().n, 1);
  f.env.ADMIN_DB.sqlite.exec('DROP TRIGGER fail_expiry');
  assert.equal((await f.call('logs', { token: reader.token }).then(r => r.json())).logs.length, 1);
});

test('0004 preserves existing immutable logs and fails closed until installed', async t => {
  const f = await fixture(t);
  await recordAdminAction(f.env.ADMIN_DB, 'hide', 'post', crypto.randomUUID(), 'ok', 'teacher7', 'hide', 'original');
  f.env.ADMIN_DB.sqlite.exec('DROP TABLE admin_session_expiries');
  // A fresh binding object bypasses only the per-binding schema-ready cache.
  f.env.ADMIN_DB = { ...f.env.ADMIN_DB, withSession: undefined };
  t.mock.method(console, 'error', () => {});
  assert.equal((await f.call('session')).status, 503);
  f.env.ADMIN_DB.sqlite.exec(readFileSync(new URL('../cloudflare/admin/migrations/0004_admin_session_expiry.sql', import.meta.url), 'utf8'));
  assert.equal((await f.call('session')).status, 200);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT target_text FROM admin_audit_events').get().target_text, 'original');
  assert.throws(() => f.env.ADMIN_DB.sqlite.prepare('DELETE FROM admin_audit_events').run());
});

test('registered login and logout use the chosen administrator ID, with no login event for registration-start', async t => {
  const f = await fixture(t);
  const start = await f.call('register/start', { method: 'POST', token: TOKEN, headers: { 'X-Admin-OTP': '081804' } });
  assert.equal(start.status, 200);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_audit_events').get().n, 0);
  const grant = await start.json();
  assert.equal((await f.call('register/complete', { method: 'POST', token: grant.registrationToken,
    data: { id: 'teacher7', password: PASSWORD } })).status, 201);
  f.clock.mock.mockImplementation(() => NEXT);
  const login = await f.call('login', { method: 'POST', token: '', headers: { 'X-Admin-OTP': '050471' }, data: { id: 'teacher7', password: PASSWORD } });
  assert.equal(login.status, 200);
  const session = await login.json();
  const pending = f.env.ADMIN_DB.sqlite.prepare('SELECT actor_id,expires_at FROM admin_session_expiries ORDER BY rowid').all();
  assert.equal(pending.length, 2); // Enrollment and password login both track expiry.
  assert.ok(pending.every(row => row.actor_id === 'teacher7'));
  assert.equal(pending[1].expires_at, Date.parse(session.expiresAt));
  assert.equal((await f.call('logout', { method: 'POST', token: session.token })).status, 200);
  const events = f.env.ADMIN_DB.sqlite.prepare('SELECT actor_id,event_type FROM admin_audit_events ORDER BY rowid').all();
  assert.deepEqual(events.map(row => row.event_type), ['login', 'login', 'logout']);
  assert.ok(events.every(row => row.actor_id === 'teacher7'));
});

test('log pagination is stable for tied seconds; authentication filtering does not query the content DB', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 55; i++) {
    f.env.ADMIN_DB.sqlite.prepare(`INSERT INTO admin_audit_events VALUES (?,?,?,?,?,?,?)`)
      .run(crypto.randomUUID(), i % 2 ? 'hide' : 'login', 'teacher7', i % 2 ? 'post' : 'admin',
        crypto.randomUUID(), i % 2 ? '[TEST] 제목' : null, new Date(NOW).toISOString());
  }
  const seen = []; let cursor = null;
  do {
    const response = await f.call('logs' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
    const page = await response.json(); assert.ok(page.logs.length <= 20);
    seen.push(...page.logs.map(row => row.id)); cursor = page.nextCursor;
  } while (cursor);
  assert.equal(seen.length, 55); assert.equal(new Set(seen).size, 55);
  assert.deepEqual(seen, f.env.ADMIN_DB.sqlite.prepare('SELECT id FROM admin_audit_events ORDER BY created_at DESC,id DESC').all().map(row => row.id));
  const content = await f.call('logs?category=content&limit=999').then(r => r.json());
  assert.ok(content.logs.every(row => row.eventType === 'hide'));
  const contentDb = f.env.DB;
  f.env.DB = { prepare() { throw new Error('Authentication logs accessed content DB'); }, sqlite: contentDb.sqlite };
  const auth = await f.call('logs?category=auth').then(r => r.json());
  assert.ok(auth.logs.every(row => row.eventType === 'login'));
  f.env.DB = contentDb;
  assert.equal((await f.call('logs?limit=999').then(r => r.json())).logs.length, 50);
  for (const query of ['limit=0', 'limit=-1', 'limit=1.5', 'category=bad', 'cursor=bad']) {
    assert.equal((await f.call('logs?' + query)).status, 400);
  }
});

test('a failed final activity insert leaves an immutable intent and an unconfirmed count instead of a false success log', async t => {
  const f = await fixture(t), { postId } = f.seed();
  t.mock.method(console, 'error', () => {});
  f.env.ADMIN_DB.sqlite.exec(`CREATE TRIGGER fail_final_activity BEFORE INSERT ON admin_audit_events
    WHEN NEW.event_type = 'hide' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`);
  assert.equal((await f.moderate(`posts/${postId}/hide`, { method: 'POST' })).status, 200);
  assert.equal(f.env.DB.sqlite.prepare('SELECT hidden FROM posts WHERE id = ?').get(postId).hidden, 1);
  const result = await f.call('logs').then(r => r.json());
  assert.equal(result.logs.length, 0); assert.equal(result.unconfirmedCount, 1);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT status,target_text FROM admin_actions WHERE target_id = ?').get(postId).status, 'pending');
});

test('0003 preserves old accounts/state/audits and backfills successful events without inventing deleted text', t => {
  const db = memoryD1(false); t.after(() => db.sqlite.close());
  for (const name of ['0001_admin_storage.sql', '0002_admin_accounts.sql']) {
    db.sqlite.exec(readFileSync(new URL('../cloudflare/admin/migrations/' + name, import.meta.url), 'utf8'));
  }
  db.sqlite.prepare('UPDATE admin_totp_state SET last_step = ? WHERE id = ?').run(123456, 1);
  db.sqlite.prepare('INSERT INTO admin_actions (id,action,target_type,target_id,created_at) VALUES (?,?,?,?,?)')
    .run('past-delete', 'delete', 'post', crypto.randomUUID(), new Date(NOW).toISOString());
  db.sqlite.prepare('INSERT INTO admin_rate_limits VALUES (?,?,?)').run('unchanged', 2, NOW + 600000);
  db.sqlite.exec(readFileSync(new URL('../cloudflare/admin/migrations/0003_admin_activity_logs.sql', import.meta.url), 'utf8'));
  assert.equal(db.sqlite.prepare('SELECT last_step FROM admin_totp_state').get().last_step, 123456);
  assert.equal(db.sqlite.prepare('SELECT count FROM admin_rate_limits WHERE key=?').get('unchanged').count, 2);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM admin_actions').get().n, 1);
  const event = db.sqlite.prepare('SELECT event_type,target_text FROM admin_audit_events').get();
  assert.equal(event.event_type, 'delete'); assert.equal(event.target_text, null);
});

test('missing activity migration fails closed before OTP consumption and public content changes', async t => {
  const f = await fixture(t);
  f.env.ADMIN_DB.sqlite.exec('DROP TRIGGER admin_audit_events_no_delete');
  t.mock.method(console, 'error', () => {});
  const response = await f.call('login', { method: 'POST', token: TOKEN, headers: { 'X-Admin-OTP': '081804' } });
  assert.equal(response.status, 503);
  assert.equal(f.env.ADMIN_DB.sqlite.prepare('SELECT last_step FROM admin_totp_state').get().last_step, 0);
});

test('log messages use KST to the second and render source text as text without truncating it', () => {
  assert.equal(formatLogTime('2026-10-25T13:45:42.123Z'), '2026-10-25 22:45:42');
  const log = { createdAt: '2026-10-25T13:45:42Z', adminId: 'teacher7', eventType: 'hide',
    targetType: 'post', targetText: '[TEST] 우산', targetId: 'example-uuid' };
  assert.equal(formatAdminLog(log), '2026-10-25 22:45:42 관리자 teacher7가 게시물 [TEST] 우산 (example-uuid)를 숨겼습니다.');
  assert.ok(formatAdminLog({ ...log, eventType: 'unhide' }).endsWith('복구했습니다.'));
  assert.ok(formatAdminLog({ ...log, eventType: 'logout' }).endsWith('관리자 teacher7가 로그아웃했습니다.'));
  assert.ok(formatAdminLog({ ...log, targetType: 'comment', targetText: '<script>text</script>' }).includes('<script>text</script>'));
  assert.ok(formatAdminLog({ ...log, targetText: null }).includes('제목 기록 없음'));
  const js = readFileSync(new URL('../public/js/admin.js', import.meta.url), 'utf8');
  assert.ok(js.includes("element('li', '', formatAdminLog(log))"));
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(js));
});
