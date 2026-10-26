import { verify } from 'otplib';
import { createGuardrails } from '@otplib/core';
import { crypto as otpCrypto } from '@otplib/plugin-crypto-web';
// Included and pinned by otplib; no extra direct dependency.
import { base32 } from '@otplib/plugin-base32-scure';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const SESSION_SECONDS = 15 * 60;
const TEN_MINUTES = 10 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const GLOBAL_LOCK = 'admin:login:global:lock';
const GLOBAL_FAILURES = 'admin:login:global:failures';
const ACTIONS = new Set(['hide', 'unhide', 'delete', 'force_delete', 'login_success', 'login_failed']);
const CONFIG_ERROR = '관리자 기능이 설정되지 않았어요.';
const AUTH_ERROR = '인증에 실패했어요.';
const HMAC = { name: 'HMAC', hash: 'SHA-256' };

export class AdminError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function adminJson(data, status = 200, extraHeaders = {}) {
  return Response.json(data, { status, headers: {
    ...extraHeaders,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  } });
}

export function canonicalBase32(value) {
  if (typeof value !== 'string' || !/^[A-Za-z2-7]+={0,6}$/.test(value)) return null;
  try {
    const upper = value.toUpperCase();
    const bytes = base32.decode(upper);
    const canonical = base32.encode(bytes);
    if (canonical !== upper.replace(/=+$/, '')) return null;
    if (upper.includes('=') && base32.encode(bytes, { padding: true }) !== upper) return null;
    return { secret: canonical, bytes };
  } catch {
    return null;
  }
}

export function getAdminConfig(env) {
  if (!env.ADMIN_DB) throw new AdminError(503, CONFIG_ERROR);
  const token = env.ADMIN_TOKEN;
  const sessionSecret = env.ADMIN_SESSION_SECRET;
  const totp = canonicalBase32(env.ADMIN_TOTP_SECRET);
  if (typeof token !== 'string' || token.length < 32
    || typeof sessionSecret !== 'string' || sessionSecret.length < 32
    || !totp || totp.bytes.length < 20
    || token === sessionSecret || token === env.ADMIN_TOTP_SECRET
    || sessionSecret === env.ADMIN_TOTP_SECRET
    || token === totp.secret || sessionSecret === totp.secret) {
    throw new AdminError(503, CONFIG_ERROR);
  }
  const domain = env.ACCESS_TEAM_DOMAIN;
  const aud = env.ACCESS_AUD;
  const hasDomain = domain !== undefined && domain !== '';
  const hasAud = aud !== undefined && aud !== '';
  if (hasDomain !== hasAud || (hasDomain && (
    typeof domain !== 'string' || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/i.test(domain)
    || typeof aud !== 'string' || !aud.trim() || aud !== aud.trim()
  ))) throw new AdminError(503, CONFIG_ERROR);
  return { token, sessionSecret, totpSecret: totp.secret,
    access: hasDomain ? { issuer: `https://${domain.toLowerCase()}`, aud } : null };
}

export function checkAdminOrigin(request) {
  if (!['POST', 'PUT', 'DELETE'].includes(request.method)) return;
  const origin = request.headers.get('Origin');
  const site = request.headers.get('Sec-Fetch-Site');
  if ((origin !== null && origin !== new URL(request.url).origin)
    || (site !== null && site !== 'same-origin')) {
    throw new AdminError(403, '허용되지 않은 요청 출처예요.');
  }
}

export async function hmacKey(secret, usages) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), HMAC, false, usages);
}

export function encode64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decode64(value, maxLength) {
  if (!value || value.length > maxLength || !/^[A-Za-z0-9_-]+$/.test(value)) throw new AdminError(401, AUTH_ERROR);
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    if (encode64(bytes) !== value) throw new Error('Noncanonical encoding');
    return bytes;
  } catch {
    throw new AdminError(401, AUTH_ERROR);
  }
}

export async function hashIp(request, env) {
  const key = await hmacKey(env.ADMIN_SESSION_SECRET, ['sign']);
  // No client address is supplied by curl: share a single anonymous bucket.
  const address = request.headers.get('CF-Connecting-IP') || 'unknown';
  return encode64(await crypto.subtle.sign('HMAC', key, encoder.encode(address)));
}

export async function verifyTotp(secret, code, nowMs = Date.now()) {
  const formatValid = typeof code === 'string' && /^\d{6}$/.test(code);
  const step = Math.floor(nowMs / 30_000);
  const guardrails = createGuardrails({ MIN_SECRET_BYTES: 20,
    MAX_SECRET_BYTES: Math.max(64, base32.decode(secret).length) });
  // Always do all three checks, even for malformed input or a matching code.
  // A fixed well-formed candidate avoids otplib's early format rejection.
  const results = await Promise.all([0, -1, 1].map(async offset => {
    const candidateStep = Math.max(0, step + offset);
    const result = await verify({ secret, token: formatValid ? code : '000000',
      crypto: otpCrypto, base32, algorithm: 'sha1', digits: 6, period: 30,
      epoch: candidateStep * 30, epochTolerance: 0, guardrails });
    return result.valid ? candidateStep : null;
  }));
  return formatValid ? (results.find(value => value !== null) ?? null) : null;
}

export function bearer(request) {
  const header = request.headers.get('Authorization') || '';
  const match = /^Bearer ([^\s,]+)$/i.exec(header);
  return match ? match[1] : '';
}

export async function verifyAdminToken(request, config) {
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(bearer(request))),
    crypto.subtle.digest('SHA-256', encoder.encode(config.token))
  ]);
  // Workers extension. Node tests use a native crypto.timingSafeEqual adapter.
  return crypto.subtle.timingSafeEqual(actual, expected);
}

export async function issueAdminSession(config, nowMs = Date.now(), identity = null, db = null) {
  const exp = Math.floor(nowMs / 1000) + SESSION_SECONDS;
  const claims = { exp, jti: crypto.randomUUID() };
  if (identity) { claims.sub = identity.id; claims.ver = identity.auth_version; }
  const payload = encode64(encoder.encode(JSON.stringify(claims)));
  const key = await hmacKey(config.sessionSecret, ['sign']);
  const signature = encode64(await crypto.subtle.sign('HMAC', key, encoder.encode(payload)));
  if (db) {
    await db.prepare(`INSERT INTO admin_session_expiries (session_id, event_id, actor_id, expires_at)
      VALUES (?, ?, ?, ?)`).bind(claims.jti, crypto.randomUUID(), identity?.username || 'admin', exp * 1000).run();
  }
  return { token: `${payload}.${signature}`, expiresAt: new Date(exp * 1000).toISOString() };
}

export async function verifyAdminSession(request, config, nowMs = Date.now()) {
  const token = bearer(request);
  if (token.length > 1024) throw new AdminError(401, AUTH_ERROR);
  const parts = token.split('.');
  if (parts.length !== 2) throw new AdminError(401, AUTH_ERROR);
  const payloadBytes = decode64(parts[0], 512);
  const signature = decode64(parts[1], 64);
  if (signature.length !== 32) throw new AdminError(401, AUTH_ERROR);
  const key = await hmacKey(config.sessionSecret, ['verify']);
  if (!await crypto.subtle.verify('HMAC', key, signature, encoder.encode(parts[0]))) throw new AdminError(401, AUTH_ERROR);

  let payload;
  try { payload = JSON.parse(decoder.decode(payloadBytes)); }
  catch { throw new AdminError(401, AUTH_ERROR); }
  const now = Math.floor(nowMs / 1000);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || ![2, 4].includes(Object.keys(payload).length) || !Number.isSafeInteger(payload.exp)
    || payload.exp <= now || payload.exp > now + SESSION_SECONDS
    || typeof payload.jti !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.jti)) {
    throw new AdminError(401, AUTH_ERROR);
  }
  const hasIdentity = Object.hasOwn(payload, 'sub') || Object.hasOwn(payload, 'ver');
  if ((hasIdentity && (Object.keys(payload).length !== 4
    || typeof payload.sub !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.sub)
    || !Number.isSafeInteger(payload.ver) || payload.ver < 1))
    || (!hasIdentity && Object.keys(payload).length !== 2)) throw new AdminError(401, AUTH_ERROR);
  return { expiresAt: new Date(payload.exp * 1000).toISOString(), sessionId: payload.jti,
    ...(hasIdentity ? { accountId: payload.sub, authVersion: payload.ver } : {}) };
}

// Only public JWKS are cached; no request, credential, or identity is retained.
let jwksCache;
async function getJwks(issuer, refresh = false) {
  if (!refresh && jwksCache?.issuer === issuer && jwksCache.expires > Date.now()) return jwksCache.keys;
  try {
    const response = await fetch(`${issuer}/cdn-cgi/access/certs`, {
      redirect: 'error', signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error('JWKS unavailable');
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 64 * 1024) { await reader.cancel(); throw new Error('JWKS too large'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const jwks = JSON.parse(decoder.decode(bytes));
    if (!Array.isArray(jwks.keys) || jwks.keys.length > 32) throw new Error('Invalid JWKS');
    jwksCache = { issuer, keys: jwks.keys, expires: Date.now() + 60_000, refreshedAt: Date.now() };
    return jwks.keys;
  } catch {
    throw new AdminError(503, '관리자 인증 서비스를 확인할 수 없어요.');
  }
}

export async function verifyAccessJwt(request, config, nowMs = Date.now()) {
  if (!config.access) return;
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || '';
  if (token.length > 16 * 1024) throw new AdminError(401, AUTH_ERROR);
  const parts = token.split('.');
  if (parts.length !== 3) throw new AdminError(401, AUTH_ERROR);
  let header, payload, signature;
  try {
    header = JSON.parse(decoder.decode(decode64(parts[0], 2048)));
    payload = JSON.parse(decoder.decode(decode64(parts[1], 12 * 1024)));
    signature = decode64(parts[2], 2048);
  } catch { throw new AdminError(401, AUTH_ERROR); }
  const now = Math.floor(nowMs / 1000);
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length > 256
    || header.crit !== undefined || !payload || payload.iss !== config.access.issuer
    || !Number.isSafeInteger(payload.exp) || payload.exp <= now
    || (payload.nbf !== undefined && (!Number.isSafeInteger(payload.nbf) || payload.nbf > now))
    || !(payload.aud === config.access.aud || (Array.isArray(payload.aud) && payload.aud.includes(config.access.aud)))) {
    throw new AdminError(401, AUTH_ERROR);
  }
  async function check(keys) {
    const jwk = keys.find(key => key && typeof key === 'object' && key.kid === header.kid && key.kty === 'RSA'
      && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig'));
    if (!jwk) return false;
    try {
      const key = await crypto.subtle.importKey('jwk', jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
      return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, encoder.encode(`${parts[0]}.${parts[1]}`));
    } catch { return false; }
  }
  if (await check(await getJwks(config.access.issuer))) return;
  // Refresh on rotation, with a short cooldown against invalid-token fetch floods.
  if (Date.now() - jwksCache.refreshedAt >= 5000
    && await check(await getJwks(config.access.issuer, true))) return;
  throw new AdminError(401, AUTH_ERROR);
}

function rateLimited(until, nowMs) {
  return new AdminError(429, '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.', Math.max(1, Math.ceil((until - nowMs) / 1000)));
}

export async function checkAdminRateLimit(db, ipHash, nowMs = Date.now()) {
  const row = await db.prepare(`
    INSERT INTO admin_rate_limits (key, count, reset_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN admin_rate_limits.reset_at <= ? THEN 1 ELSE admin_rate_limits.count + 1 END,
      reset_at = CASE WHEN admin_rate_limits.reset_at <= ? THEN excluded.reset_at ELSE admin_rate_limits.reset_at END
    RETURNING count, reset_at
  `).bind(`admin:request:${ipHash}`, 1, nowMs + TEN_MINUTES, nowMs, nowMs).first();
  if (row.count > 300) throw rateLimited(row.reset_at, nowMs);
  // Low probability, bounded cleanup; touch only this feature's expired keys.
  if (crypto.getRandomValues(new Uint8Array(1))[0] === 0) {
    await db.prepare(`DELETE FROM admin_rate_limits WHERE key IN (
      SELECT key FROM admin_rate_limits WHERE key LIKE ? AND reset_at <= ? LIMIT ?
    )`).bind('admin:%', nowMs, 100).run();
  }
}

function ipFailureKey(ipHash) { return `admin:login:ip:${ipHash}`; }

export async function checkLoginLock(db, ipHash, nowMs = Date.now()) {
  const rows = await db.prepare(`SELECT reset_at FROM admin_rate_limits
    WHERE reset_at > ? AND ((key = ? AND count >= ?) OR (key = ? AND count >= ?))
    ORDER BY reset_at DESC LIMIT ?
  `).bind(nowMs, ipFailureKey(ipHash), 5, GLOBAL_LOCK, 1, 1).all();
  if (rows.results?.length) throw rateLimited(rows.results[0].reset_at, nowMs);
}

function actionValues(action, targetType, targetId, nowMs) {
  if (!ACTIONS.has(action) || !['admin', 'post', 'comment'].includes(targetType)
    || typeof targetId !== 'string' || targetId.length > 128
    || (targetType === 'admin' && !/^[a-z][a-z0-9]{2,31}$/.test(targetId))) throw new Error('Invalid admin audit action');
  return [crypto.randomUUID(), action, targetType, targetId, new Date(nowMs).toISOString()];
}

export async function recordAdminAction(adminDb, action, targetType, targetId, status = 'ok', actorId = 'admin', eventType = action, targetText = null) {
  if (!['pending', 'ok', 'failed'].includes(status)) throw new Error('Invalid admin audit status');
  if (!/^[a-z][a-z0-9]{2,31}$/.test(actorId) || !/^[a-z_]{1,40}$/.test(eventType)) throw new Error('Invalid admin audit identity');
  if (targetText !== null && (typeof targetText !== 'string' || targetText.length > 4096)) throw new Error('Invalid admin audit text');
  const values = actionValues(action, targetType, targetId, Date.now());
  await adminDb.prepare(`INSERT INTO admin_actions (id, action, target_type, target_id, created_at, status, actor_id, event_type, target_text)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...values, status, actorId, eventType, targetText).run();
  return values[0];
}

export async function updateAdminActionStatus(adminDb, id, status) {
  if (!['pending', 'ok', 'failed'].includes(status) || typeof id !== 'string') throw new Error('Invalid admin audit update');
  const result = await adminDb.prepare('UPDATE admin_actions SET status = ? WHERE id = ?').bind(status, id).run();
  // Successful completion can also insert an activity event through a trigger.
  if (!(Number(result.meta?.changes) > 0)) throw new Error('Admin audit entry not found');
}

// Recheck locks inside each transactional batch: concurrent requests cannot extend
// an active lock, consume a step while locked, or keep writing failed-login audits.
export const UNLOCKED = `NOT EXISTS (SELECT 1 FROM admin_rate_limits WHERE reset_at > ?
  AND ((key = ? AND count >= ?) OR (key = ? AND count >= ?)))`;
export function lockParams(ipHash, nowMs) { return [nowMs, ipFailureKey(ipHash), 5, GLOBAL_LOCK, 1]; }

export async function recordLoginFailure(db, ipHash, nowMs = Date.now()) {
  const upsertFailure = (key, duration) => db.prepare(`
    INSERT INTO admin_rate_limits (key, count, reset_at) SELECT ?, ?, ? WHERE ${UNLOCKED}
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN admin_rate_limits.reset_at <= ? THEN 1 ELSE admin_rate_limits.count + 1 END,
      reset_at = CASE WHEN admin_rate_limits.reset_at <= ? THEN excluded.reset_at ELSE admin_rate_limits.reset_at END
  `).bind(key, 1, nowMs + duration, ...lockParams(ipHash, nowMs), nowMs, nowMs);
  // Global increment precedes IP increment so the fifth IP failure counts globally.
  await db.batch([
    db.prepare(`INSERT INTO admin_actions (id, action, target_type, target_id, created_at, actor_id, event_type)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${UNLOCKED}`)
      .bind(...actionValues('login_failed', 'admin', 'admin', nowMs), 'unknown', 'login_failed', ...lockParams(ipHash, nowMs)),
    upsertFailure(GLOBAL_FAILURES, HOUR),
    upsertFailure(ipFailureKey(ipHash), TEN_MINUTES),
    db.prepare(`INSERT INTO admin_rate_limits (key, count, reset_at)
      SELECT ?, ?, ? FROM admin_rate_limits WHERE key = ? AND count > ? AND reset_at > ?
      ON CONFLICT(key) DO UPDATE SET count = excluded.count, reset_at = excluded.reset_at
      WHERE admin_rate_limits.reset_at <= ?`)
      .bind(GLOBAL_LOCK, 1, nowMs + SESSION_SECONDS * 1000, GLOBAL_FAILURES, 30, nowMs, nowMs)
  ]);
  await checkLoginLock(db, ipHash, nowMs);
}

export async function consumeTotpStep(db, step, ipHash, nowMs = Date.now()) {
  const result = await db.batch([
    db.prepare(`UPDATE admin_totp_state SET last_step = ?
      WHERE id = ? AND last_step < ?
      AND NOT EXISTS (SELECT 1 FROM admin_accounts WHERE credential_id = ?) AND ${UNLOCKED}`)
      .bind(step, 1, step, 'admin', ...lockParams(ipHash, nowMs)),
    db.prepare(`INSERT INTO admin_actions (id, action, target_type, target_id, created_at)
      SELECT ?, ?, ?, ?, ? WHERE changes() = ?`)
      .bind(...actionValues('login_success', 'admin', 'admin', nowMs), 1)
  ]);
  return Number(result[0]?.meta?.changes) === 1;
}

async function prepareAdminRequest(request, env, nowMs) {
  const config = getAdminConfig(env);
  // Authentication and request limits never access the content database.
  const adminDb = typeof env.ADMIN_DB.withSession === 'function'
    ? env.ADMIN_DB.withSession('first-primary') : env.ADMIN_DB;
  const { ensureAuditSchema } = await import('./admin-audit.js');
  await ensureAuditSchema(adminDb);
  const ipHash = await hashIp(request, env);
  await checkAdminRateLimit(adminDb, ipHash, nowMs);
  await verifyAccessJwt(request, config, nowMs);
  checkAdminOrigin(request);
  return { config, adminDb, ipHash };
}

export async function requireAdmin(request, env, nowMs = Date.now()) {
  const context = await prepareAdminRequest(request, env, nowMs);
  const session = await verifyAdminSession(request, context.config, nowMs);
  const { resolveAccountIdentity } = await import('./admin-accounts.js');
  const identity = await resolveAccountIdentity(context.adminDb, session, env, context.config);
  const { checkSessionRevocation } = await import('./admin-audit.js');
  await checkSessionRevocation(context.adminDb, session.sessionId, nowMs);
  return { ...context, ...session, ...identity };
}

export async function handleAdminRequest(request, env) {
  const nowMs = Date.now();
  const path = new URL(request.url).pathname;
  try {
    if ((path === '/api/admin/register/start' || path === '/api/admin/register/complete'
      || (path === '/api/admin/login' && !bearer(request)
        && request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/json'))
      && request.method === 'POST') {
      const context = await prepareAdminRequest(request, env, nowMs);
      const { handleAccountAuth } = await import('./admin-accounts.js');
      return await handleAccountAuth(request, env, context, nowMs);
    }
    if (path === '/api/admin/login' && request.method === 'POST') {
      const { config, adminDb, ipHash } = await prepareAdminRequest(request, env, nowMs);
      await checkLoginLock(adminDb, ipHash, nowMs);
      const [tokenValid, step] = await Promise.all([
        verifyAdminToken(request, config),
        verifyTotp(config.totpSecret, request.headers.get('X-Admin-OTP'), nowMs)
      ]);
      const { legacyLoginAvailable } = await import('./admin-accounts.js');
      if (tokenValid && step !== null && await legacyLoginAvailable(adminDb)
        && await consumeTotpStep(adminDb, step, ipHash, nowMs)) {
        return adminJson(await issueAdminSession(config, nowMs, null, adminDb));
      }
      await recordLoginFailure(adminDb, ipHash, nowMs);
      throw new AdminError(401, AUTH_ERROR);
    }
    const session = await requireAdmin(request, env, nowMs);
    if (path === '/api/admin/logs') {
      const { listAdminLogs } = await import('./admin-audit.js');
      return await listAdminLogs(request, session, env.DB, nowMs);
    }
    if (path === '/api/admin/logout') {
      const { logoutAdmin } = await import('./admin-audit.js');
      return await logoutAdmin(request, session, nowMs);
    }
    if (path === '/api/admin/session' && request.method === 'GET') {
      return adminJson({ ok: true, expiresAt: session.expiresAt, adminId: session.actorId });
    }
    return adminJson({ error: '요청한 경로를 찾을 수 없어요.' }, 404);
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export function adminErrorResponse(error) {
  // Never log raw library/DB errors, causes, requests or credentials.
  if (!(error instanceof AdminError)) error = new AdminError(500, '서버에서 처리 중 문제가 생겼어요.');
  if (error.status >= 500) console.error(error);
  return adminJson({ error: error.message }, error.status,
    error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {});
}
