import { readAnonymousIdentity } from './anonymous-identity.js';

// Shared cookie policy for Pages/D1 and the single-process local server.
// No cookie bearer tokens, passwords or IP addresses are stored in rate buckets.
export const PASSWORD_LIMITS = Object.freeze({ window: 600_000, pair: 10,
  burstWindow: 60_000, burst: 60, browserChallenge: 60, targetFailures: 20 });
export const PASSWORD_PREFIX = 'public-password:cookie:v1:';

export class PasswordAttemptError extends Error {
  constructor(status, message, code, retryAfter = 0) {
    super(message);
    Object.assign(this, { status, code, retryAfter });
  }
}
export function passwordStorageError() {
  return new PasswordAttemptError(503, '비밀번호 확인을 일시적으로 사용할 수 없어요. 잠시 후 다시 시도해 주세요.', 'PASSWORD_CHECK_UNAVAILABLE');
}
// Reporting compatibility only. Reports still depend on this exact HMAC format.
// The password checker below never calls this function or consumes these buckets.
export async function passwordAttemptKeys(secret, address, type, id) {
  if (typeof secret !== 'string' || secret.length < 32 || !['post', 'comment'].includes(type)
    || typeof id !== 'string' || !/^[a-f0-9-]{1,64}$/i.test(id)
    || typeof address !== 'string' || !address || address.length > 128) throw passwordStorageError();
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = async parts => [...new Uint8Array(await crypto.subtle.sign('HMAC', key,
    encoder.encode(JSON.stringify(['public-password:v1:', ...parts]))))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const target = [type, id.toLowerCase()];
  const [pair, network, failure] = await Promise.all([
    digest(['pair', address, ...target]), digest(['network', address]), digest(['failure', ...target])
  ]);
  return { pair: 'public-password:v1:pair:' + pair, burst: 'public-password:v1:burst:' + network,
    network: 'public-password:v1:network:' + network, failure: 'public-password:v1:failure:' + failure };
}

export async function requirePasswordIdentity(request, env, options) {
  const origin = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
  if ((origin !== null && origin !== new URL(request.url).origin) || (site !== null && site !== 'same-origin')) {
    throw new PasswordAttemptError(403, '같은 사이트에서 다시 시도해 주세요.', 'PASSWORD_ORIGIN_REJECTED');
  }
  let identity;
  try { identity = await readAnonymousIdentity(request, env, options); }
  catch { throw passwordStorageError(); }
  if (!identity) throw new PasswordAttemptError(428, '비밀번호를 확인하려면 익명 식별 쿠키를 허용해 주세요.', 'ANONYMOUS_ID_REQUIRED');
  return identity.id;
}

export async function cookiePasswordAttemptKeys(identityId, type, id) {
  if (typeof identityId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(identityId)
    || !['post', 'comment'].includes(type) || typeof id !== 'string' || !/^[a-f0-9-]{1,64}$/i.test(id)) throw passwordStorageError();
  const encoder = new TextEncoder();
  const digest = async parts => [...new Uint8Array(await crypto.subtle.digest('SHA-256',
    encoder.encode(JSON.stringify([PASSWORD_PREFIX, ...parts]))))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const target = [type, id.toLowerCase()];
  const [pair, browser, failure] = await Promise.all([
    digest(['pair', identityId, ...target]), digest(['browser', identityId]), digest(['failure', ...target])
  ]);
  return { pair: PASSWORD_PREFIX + 'pair:' + pair, burst: PASSWORD_PREFIX + 'burst:' + browser,
    browser: PASSWORD_PREFIX + 'browser:' + browser, failure: PASSWORD_PREFIX + 'failure:' + failure };
}
function limited(resetAt, now, type) {
  const retryAfter = Math.max(1, Math.ceil((resetAt - now) / 1000));
  const wait = retryAfter < 60 ? `${retryAfter}초` : `${Math.ceil(retryAfter / 60)}분`;
  return new PasswordAttemptError(429, type === 'pair'
    ? `이 글 또는 댓글의 비밀번호를 여러 번 확인했어요. ${wait} 후 다시 시도해 주세요.`
    : `비밀번호 확인 요청이 많아요. ${wait} 후 다시 시도해 주세요.`, 'PASSWORD_RATE_LIMITED', retryAfter);
}
export async function checkContentPassword({ store, identityId, type, id, verify, challengeToken, verifyChallenge }) {
  let keys, state;
  const now = Date.now();
  try {
    keys = await cookiePasswordAttemptKeys(identityId, type, id);
    state = await store.reserve(keys, now);
    if (!state?.pair || !Number.isSafeInteger(state.pair.count) || state.pair.count < 1
      || !Number.isSafeInteger(state.pair.reset_at) || state.pair.reset_at <= now) throw passwordStorageError();
    if (state.pair.count <= PASSWORD_LIMITS.pair) {
      const required = state.burst?.count > PASSWORD_LIMITS.burst ? [state.burst] : [state.burst, state.browser];
      for (const row of required) {
        if (!row || !Number.isSafeInteger(row.count) || row.count < 1
          || !Number.isSafeInteger(row.reset_at) || row.reset_at <= now) throw passwordStorageError();
      }
    }
    if (state.failure && (!Number.isSafeInteger(state.failure.count) || state.failure.count < 1
      || !Number.isSafeInteger(state.failure.reset_at) || state.failure.reset_at <= now)) throw passwordStorageError();
  } catch { throw passwordStorageError(); }
  if (state.pair.count > PASSWORD_LIMITS.pair) throw limited(state.pair.reset_at, now, 'pair');
  if (state.burst.count > PASSWORD_LIMITS.burst) throw limited(state.burst.reset_at, now, 'burst');
  if (state.browser.count > PASSWORD_LIMITS.browserChallenge || (state.failure?.count || 0) >= PASSWORD_LIMITS.targetFailures) {
    if (!await verifyChallenge(challengeToken)) throw new PasswordAttemptError(403,
      '비밀번호를 확인하려면 추가 인증을 완료해 주세요.', 'PASSWORD_CHALLENGE_REQUIRED');
  }
  const valid = await verify();
  if (!valid) {
    try { await store.failure(keys, Date.now()); }
    catch { throw passwordStorageError(); }
  }
  return valid;
}

// Development only: process-local, bounded memory. Pages always uses D1.
export function memoryPasswordAttemptStore() {
  const rows = new Map();
  function prune(now) { for (const [key, row] of rows) if (row.reset_at <= now) rows.delete(key); }
  function increment(key, now, duration, cap) {
    if (!rows.has(key) && rows.size >= 10_000) throw passwordStorageError();
    let row = rows.get(key);
    if (!row || row.reset_at <= now) row = { count: 0, reset_at: now + duration };
    row.count = Math.min(row.count + 1, cap);
    rows.set(key, row);
    return { ...row };
  }
  return {
    async reserve(keys, now) {
      prune(now);
      const pair = increment(keys.pair, now, PASSWORD_LIMITS.window, PASSWORD_LIMITS.pair + 1);
      const burst = pair.count <= PASSWORD_LIMITS.pair
        ? increment(keys.burst, now, PASSWORD_LIMITS.burstWindow, PASSWORD_LIMITS.burst + 1) : rows.get(keys.burst);
      const browser = pair.count <= PASSWORD_LIMITS.pair && burst.count <= PASSWORD_LIMITS.burst
        ? increment(keys.browser, now, PASSWORD_LIMITS.window, PASSWORD_LIMITS.browserChallenge + 1) : rows.get(keys.browser);
      return { pair, burst, browser, failure: rows.get(keys.failure) };
    },
    async failure(keys, now) { prune(now); increment(keys.failure, now, PASSWORD_LIMITS.window, PASSWORD_LIMITS.targetFailures); }
  };
}
