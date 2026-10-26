import { AdminError, adminJson, canonicalBase32, verifyAdminToken, verifyTotp,
  checkLoginLock, recordLoginFailure, issueAdminSession, hmacKey, encode64, decode64,
  bearer, UNLOCKED, lockParams } from './admin.js';
import { adminPasswordPepper, validAdminPassword, hashAdminPassword, verifyAdminPassword } from './admin-password.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const CONFIG_ERROR = '관리자 기능이 설정되지 않았어요.';
const AUTH_ERROR = '인증에 실패했어요.';
const ID = /^[a-z][a-z0-9]{2,31}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TICKET_SECONDS = 300;
const schemaChecks = new WeakMap();

async function ensureAccountSchema(db) {
  let check = schemaChecks.get(db);
  if (!check) {
    check = (async () => {
      const tables = await db.prepare(`SELECT name FROM sqlite_schema WHERE type = ?
        AND name IN (?, ?, ?)`).bind('table', 'admin_accounts', 'admin_identity_totp_state', 'admin_registration_tickets').all();
      const columns = await db.prepare('PRAGMA table_info(admin_actions)').bind().all();
      const names = new Set((columns.results || []).map(column => column.name));
      if (tables.results?.length !== 3 || !names.has('actor_id') || !names.has('event_type')) {
        throw new AdminError(503, CONFIG_ERROR);
      }
    })().catch(error => { schemaChecks.delete(db); throw error; });
    schemaChecks.set(db, check);
  }
  return check;
}

function credential(env, config, id, enrollment = false) {
  if (id === 'admin') return { id, token: config.token, totpSecret: config.totpSecret };
  if (!ID.test(id) || id === 'admin') return null;
  const suffix = id.toUpperCase();
  const token = env[`ADMIN_TOKEN_${suffix}`];
  const totp = canonicalBase32(env[`ADMIN_TOTP_SECRET_${suffix}`]);
  if (!totp || totp.bytes.length < 20 || totp.secret === config.sessionSecret
    || totp.secret === env.ADMIN_PASSWORD_PEPPER) return null;
  if (enrollment && (typeof token !== 'string' || token.length < 32
    || [totp.secret, config.sessionSecret, env.ADMIN_PASSWORD_PEPPER].includes(token))) return null;
  return { id, token, totpSecret: totp.secret };
}

async function matchInvitation(request, env, config) {
  const ids = Object.keys(env).map(name => /^ADMIN_TOKEN_([A-Z][A-Z0-9]{2,31})$/.exec(name)?.[1]?.toLowerCase())
    .filter(id => id && id !== 'admin');
  const list = [credential(env, config, 'admin', true),
    ...ids.map(id => credential(env, config, id, true)).filter(Boolean)];
  if (list.length > 24) throw new AdminError(503, CONFIG_ERROR);
  const matches = await Promise.all(list.map(async candidate => ({ candidate,
    valid: await verifyAdminToken(request, candidate) })));
  const matched = matches.filter(value => value.valid);
  return matched.length === 1 ? matched[0].candidate : null;
}

async function body(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new AdminError(400, '요청 형식을 확인해 주세요.');
  }
  const reader = request.body?.getReader();
  if (!reader) return {};
  let length = 0;
  const chunks = [];
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > 4096) { await reader.cancel(); throw new AdminError(413, '요청 용량이 너무 커요.'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  try {
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const parsed = JSON.parse(decoder.decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON');
    return parsed;
  } catch { throw new AdminError(400, '요청 내용을 읽을 수 없어요.'); }
}

function identityAudit(db, actor, target, event, nowMs) {
  return db.prepare(`INSERT INTO admin_actions
    (id, action, target_type, target_id, actor_id, event_type, status, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = ?`)
    .bind(crypto.randomUUID(), 'login_success', 'admin', target, actor, event, 'ok', new Date(nowMs).toISOString(), 1);
}

function stepStatements(db, selected, step, ipHash, nowMs, account = null) {
  const statements = [];
  if (selected.id !== 'admin') {
    statements.push(db.prepare(`INSERT OR IGNORE INTO admin_identity_totp_state (credential_id, last_step)
      VALUES (?, ?)`).bind(selected.id, 0));
  }
  const owner = selected.id === 'admin';
  const table = owner ? 'admin_totp_state' : 'admin_identity_totp_state';
  const key = owner ? 'id' : 'credential_id';
  const condition = account
    ? 'EXISTS (SELECT 1 FROM admin_accounts WHERE id = ? AND enabled = ? AND auth_version = ?)'
    : 'NOT EXISTS (SELECT 1 FROM admin_accounts WHERE credential_id = ?)';
  const args = account ? [account.id, 1, account.auth_version] : [selected.id];
  const index = statements.length;
  statements.push(db.prepare(`UPDATE ${table} SET last_step = ? WHERE ${key} = ?
    AND last_step < ? AND ${condition} AND ${UNLOCKED}`)
    .bind(step, owner ? 1 : selected.id, step, ...args, ...lockParams(ipHash, nowMs)));
  return { statements, index };
}

async function ticket(config, selected, id, nowMs) {
  const payload = encode64(encoder.encode(JSON.stringify({ purpose: 'register', credential: selected.id,
    jti: id, exp: Math.floor(nowMs / 1000) + TICKET_SECONDS })));
  const key = await hmacKey(config.sessionSecret, ['sign']);
  const signature = encode64(await crypto.subtle.sign('HMAC', key, encoder.encode(`admin-registration:v1:${payload}`)));
  return `reg.${payload}.${signature}`;
}

async function verifyTicket(request, config, nowMs) {
  const value = bearer(request);
  if (value.length > 1024) throw new AdminError(401, AUTH_ERROR);
  const parts = value.split('.');
  if (parts.length !== 3 || parts[0] !== 'reg') throw new AdminError(401, AUTH_ERROR);
  const bytes = decode64(parts[1], 512), signature = decode64(parts[2], 64);
  const key = await hmacKey(config.sessionSecret, ['verify']);
  if (signature.length !== 32 || !await crypto.subtle.verify('HMAC', key, signature,
    encoder.encode(`admin-registration:v1:${parts[1]}`))) throw new AdminError(401, AUTH_ERROR);
  let claims;
  try { claims = JSON.parse(decoder.decode(bytes)); } catch { throw new AdminError(401, AUTH_ERROR); }
  const now = Math.floor(nowMs / 1000);
  if (!claims || Object.keys(claims).length !== 4 || claims.purpose !== 'register'
    || !ID.test(claims.credential) || !UUID.test(claims.jti) || !Number.isSafeInteger(claims.exp)
    || claims.exp <= now || claims.exp > now + TICKET_SECONDS) throw new AdminError(401, AUTH_ERROR);
  return claims;
}

async function failed(db, ipHash, nowMs) {
  await recordLoginFailure(db, ipHash, nowMs);
  throw new AdminError(401, AUTH_ERROR);
}

async function startRegistration(request, env, context, nowMs) {
  const { config, adminDb: db, ipHash } = context;
  const selected = await matchInvitation(request, env, config);
  const step = await verifyTotp(selected?.totpSecret || config.totpSecret, request.headers.get('X-Admin-OTP'), nowMs);
  if (!selected || step === null) return failed(db, ipHash, nowMs);
  const exists = await db.prepare('SELECT id FROM admin_accounts WHERE credential_id = ? LIMIT ?').bind(selected.id, 1).first();
  if (exists) throw new AdminError(409, '이미 등록된 토큰이에요. 아이디와 비밀번호로 로그인해 주세요.');
  const id = crypto.randomUUID(), expiresAt = nowMs + TICKET_SECONDS * 1000;
  const { statements, index } = stepStatements(db, selected, step, ipHash, nowMs);
  statements.push(db.prepare(`INSERT INTO admin_registration_tickets (credential_id, ticket_id, expires_at, created_at)
    SELECT ?, ?, ?, ? WHERE changes() = ? ON CONFLICT(credential_id)
    DO UPDATE SET ticket_id = excluded.ticket_id, expires_at = excluded.expires_at, created_at = excluded.created_at`)
    .bind(selected.id, id, expiresAt, new Date(nowMs).toISOString(), 1));
  statements.push(identityAudit(db, 'unregistered', selected.id, 'registration_start', nowMs));
  const result = await db.batch(statements);
  if (Number(result[index]?.meta?.changes) !== 1) return failed(db, ipHash, nowMs);
  return adminJson({ registrationToken: await ticket(config, selected, id, nowMs),
    expiresAt: new Date(expiresAt).toISOString() });
}

async function finishRegistration(request, env, context, nowMs, pepper) {
  const { config, adminDb: db, ipHash } = context;
  const claims = await verifyTicket(request, config, nowMs);
  if (!credential(env, config, claims.credential)) return failed(db, ipHash, nowMs);
  const pending = await db.prepare(`SELECT ticket_id FROM admin_registration_tickets
    WHERE credential_id = ? AND ticket_id = ? AND expires_at > ? LIMIT ?`)
    .bind(claims.credential, claims.jti, nowMs, 1).first();
  if (!pending) throw new AdminError(401, AUTH_ERROR);
  const data = await body(request);
  if (typeof data.id !== 'string' || !ID.test(data.id)) {
    throw new AdminError(400, '아이디는 소문자 영문으로 시작하는 영문·숫자 3~32자로 정해 주세요.');
  }
  if (['unknown', 'unregistered'].includes(data.id) || (data.id === 'admin' && claims.credential !== 'admin')) {
    throw new AdminError(400, '사용할 수 없는 아이디예요. 다른 아이디로 정해 주세요.');
  }
  if (!validAdminPassword(data.password)) throw new AdminError(400, '비밀번호는 제어 문자 없이 12~128자로 정해 주세요.');
  const password = await hashAdminPassword(data.password, pepper);
  const account = { id: crypto.randomUUID(), username: data.id, auth_version: 1 };
  const result = await db.batch([
    db.prepare(`INSERT INTO admin_accounts
      (id, username, credential_id, password_salt, password_hash, password_iterations, enabled, auth_version, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS
        (SELECT 1 FROM admin_registration_tickets WHERE credential_id = ? AND ticket_id = ? AND expires_at > ?)
      AND NOT EXISTS (SELECT 1 FROM admin_accounts WHERE username = ? OR credential_id = ?) AND ${UNLOCKED}`)
      .bind(account.id, account.username, claims.credential, password.salt, password.hash, password.iterations,
        1, 1, new Date(nowMs).toISOString(), claims.credential, claims.jti, nowMs,
        account.username, claims.credential, ...lockParams(ipHash, nowMs)),
    identityAudit(db, account.username, account.username, 'registration_complete', nowMs),
    db.prepare(`DELETE FROM admin_registration_tickets WHERE credential_id = ? AND ticket_id = ?
      AND EXISTS (SELECT 1 FROM admin_accounts WHERE id = ?)`).bind(claims.credential, claims.jti, account.id)
  ]);
  if (Number(result[0]?.meta?.changes) !== 1) {
    await checkLoginLock(db, ipHash, nowMs);
    throw new AdminError(409, '사용할 수 없는 아이디이거나 등록 정보가 변경됐어요. 다시 확인해 주세요.');
  }
  return adminJson({ ...await issueAdminSession(config, nowMs, account, db), adminId: account.username }, 201);
}

async function login(request, env, context, nowMs, pepper) {
  const { config, adminDb: db, ipHash } = context;
  const data = await body(request);
  const username = typeof data.id === 'string' && ID.test(data.id) ? data.id : '';
  const row = await db.prepare(`SELECT id, username, credential_id, password_salt, password_hash,
    password_iterations, enabled, auth_version FROM admin_accounts WHERE username = ? LIMIT ?`).bind(username, 1).first();
  const selected = row ? credential(env, config, row.credential_id) : null;
  const [passwordValid, step] = await Promise.all([
    verifyAdminPassword(data.password, row, pepper),
    verifyTotp(selected?.totpSecret || config.totpSecret, request.headers.get('X-Admin-OTP'), nowMs)
  ]);
  if (!row || !row.enabled || !selected || !passwordValid || step === null) return failed(db, ipHash, nowMs);
  const { statements, index } = stepStatements(db, selected, step, ipHash, nowMs, row);
  statements.push(identityAudit(db, row.username, row.username, 'password_login', nowMs));
  const result = await db.batch(statements);
  if (Number(result[index]?.meta?.changes) !== 1) return failed(db, ipHash, nowMs);
  return adminJson({ ...await issueAdminSession(config, nowMs, row, db), adminId: row.username });
}

export async function legacyLoginAvailable(db) {
  await ensureAccountSchema(db);
  return !await db.prepare('SELECT id FROM admin_accounts WHERE credential_id = ? LIMIT ?').bind('admin', 1).first();
}

export async function resolveAccountIdentity(db, session, env, config) {
  await ensureAccountSchema(db);
  const columns = 'id, username, credential_id, enabled, auth_version';
  const row = session.accountId
    ? await db.prepare(`SELECT ${columns} FROM admin_accounts WHERE id = ? LIMIT ?`).bind(session.accountId, 1).first()
    : await db.prepare(`SELECT ${columns} FROM admin_accounts WHERE credential_id = ? LIMIT ?`).bind('admin', 1).first();
  if (!session.accountId && !row) return { actorId: 'admin' };
  if (!row || !row.enabled || (session.accountId ? row.auth_version !== session.authVersion : row.auth_version !== 1)
    || !credential(env, config, row.credential_id)) throw new AdminError(401, AUTH_ERROR);
  return { actorId: row.username, accountId: row.id, authVersion: row.auth_version };
}

export async function handleAccountAuth(request, env, context, nowMs) {
  await ensureAccountSchema(context.adminDb);
  await checkLoginLock(context.adminDb, context.ipHash, nowMs);
  const pepper = adminPasswordPepper(env);
  if (!pepper) throw new AdminError(503, CONFIG_ERROR);
  const path = new URL(request.url).pathname;
  if (path === '/api/admin/register/start') return startRegistration(request, env, context, nowMs);
  if (path === '/api/admin/register/complete') return finishRegistration(request, env, context, nowMs, pepper);
  return login(request, env, context, nowMs, pepper);
}
