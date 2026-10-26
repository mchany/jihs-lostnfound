// Shared policy for Pages/D1 and the single-process local development server.
// No passwords, request objects, raw addresses or client-provided identities are stored.
export const PASSWORD_LIMITS = Object.freeze({ window: 600_000, pair: 10,
  burstWindow: 60_000, burst: 60, networkChallenge: 60, targetFailures: 20 });
export const PASSWORD_PREFIX = 'public-password:v1:';

export class PasswordAttemptError extends Error {
  constructor(status, message, code, retryAfter = 0) {
    super(message);
    Object.assign(this, { status, code, retryAfter });
  }
}
export function passwordStorageError() {
  return new PasswordAttemptError(503, '비밀번호 확인을 일시적으로 사용할 수 없어요. 잠시 후 다시 시도해 주세요.', 'PASSWORD_CHECK_UNAVAILABLE');
}
async function passwordSigner(secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw passwordStorageError();
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return async parts => [...new Uint8Array(await crypto.subtle.sign('HMAC', key,
    encoder.encode(JSON.stringify([PASSWORD_PREFIX, ...parts]))))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function passwordNetworkToken(secret, address) {
  if (typeof address !== 'string' || !address || address.length > 128) throw passwordStorageError();
  const digest = await passwordSigner(secret);
  return PASSWORD_PREFIX + 'network:' + await digest(['network', address]);
}
export async function passwordAttemptKeys(secret, address, type, id) {
  if (!['post', 'comment'].includes(type) || typeof id !== 'string' || !/^[a-f0-9-]{1,64}$/i.test(id)
    || typeof address !== 'string' || !address || address.length > 128) throw passwordStorageError();
  const digest = await passwordSigner(secret);
  const target = [type, id.toLowerCase()];
  const [pair, network, failure] = await Promise.all([
    digest(['pair', address, ...target]), digest(['network', address]), digest(['failure', ...target])
  ]);
  return { pair: PASSWORD_PREFIX + 'pair:' + pair, burst: PASSWORD_PREFIX + 'burst:' + network,
    network: PASSWORD_PREFIX + 'network:' + network, failure: PASSWORD_PREFIX + 'failure:' + failure };
}
function limited(resetAt, now, type) {
  const retryAfter = Math.max(1, Math.ceil((resetAt - now) / 1000));
  const wait = retryAfter < 60 ? `${retryAfter}초` : `${Math.ceil(retryAfter / 60)}분`;
  return new PasswordAttemptError(429, type === 'pair'
    ? `이 글 또는 댓글의 비밀번호를 여러 번 확인했어요. ${wait} 후 다시 시도해 주세요.`
    : `비밀번호 확인 요청이 많아요. ${wait} 후 다시 시도해 주세요.`, 'PASSWORD_RATE_LIMITED', retryAfter);
}
export async function checkContentPassword({ store, secret, address, type, id, verify, challengeToken, verifyChallenge }) {
  let keys, state;
  const now = Date.now();
  try {
    keys = await passwordAttemptKeys(secret, address, type, id);
    state = await store.reserve(keys, now);
    if (!state?.pair || !Number.isSafeInteger(state.pair.count) || state.pair.count < 1
      || !Number.isSafeInteger(state.pair.reset_at) || state.pair.reset_at <= now) throw passwordStorageError();
    if (state.pair.count <= PASSWORD_LIMITS.pair) {
      const required = state.burst?.count > PASSWORD_LIMITS.burst ? [state.burst] : [state.burst, state.network];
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
  if (state.network.count > PASSWORD_LIMITS.networkChallenge || (state.failure?.count || 0) >= PASSWORD_LIMITS.targetFailures) {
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
      const network = pair.count <= PASSWORD_LIMITS.pair && burst.count <= PASSWORD_LIMITS.burst
        ? increment(keys.network, now, PASSWORD_LIMITS.window, PASSWORD_LIMITS.networkChallenge + 1) : rows.get(keys.network);
      return { pair, burst, network, failure: rows.get(keys.failure) };
    },
    async failure(keys, now) { prune(now); increment(keys.failure, now, PASSWORD_LIMITS.window, PASSWORD_LIMITS.targetFailures); }
  };
}
