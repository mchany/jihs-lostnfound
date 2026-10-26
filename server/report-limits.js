import { readAnonymousIdentity } from './anonymous-identity.js';

export const REPORT_PREFIX = 'report:cookie:v1:';
export const REPORT_LIMIT = 20;
export const REPORT_WINDOW = 3600000;

export class ReportError extends Error {
  constructor(status, message, code, retryAfter = 0) {
    super(message); Object.assign(this, { status, code, retryAfter });
  }
}
export const reportUnavailable = () => new ReportError(503, '신고 기능을 일시적으로 사용할 수 없어요. 잠시 후 다시 시도해 주세요.', 'REPORT_UNAVAILABLE');
export const duplicateReport = () => new ReportError(409, '이미 신고한 게시글입니다.', 'REPORT_ALREADY_SUBMITTED');
export function reportRateLimited(resetAt, now) {
  const retryAfter = Math.max(1, Math.ceil((resetAt - now) / 1000));
  return new ReportError(429, `신고 요청이 많아요. ${Math.ceil(retryAfter / 60)}분 뒤 다시 시도해 주세요.`, 'REPORT_RATE_LIMITED', retryAfter);
}

export async function requireReportIdentity(request, env, options) {
  if (request.headers.get('Origin') !== new URL(request.url).origin
    || (request.headers.has('Sec-Fetch-Site') && request.headers.get('Sec-Fetch-Site') !== 'same-origin')) {
    throw new ReportError(403, '같은 사이트에서 다시 신고해 주세요.', 'REPORT_ORIGIN_REJECTED');
  }
  let identity;
  try { identity = await readAnonymousIdentity(request, env, options); }
  catch { throw reportUnavailable(); }
  if (!identity) throw new ReportError(428, '신고하려면 익명 식별 쿠키를 허용해 주세요.', 'ANONYMOUS_ID_REQUIRED');
  return identity.id;
}

export async function reportCookieKeys(identityId, type, id) {
  if (typeof identityId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(identityId)
    || !['post', 'comment'].includes(type) || typeof id !== 'string' || !/^[a-f0-9-]{1,64}$/i.test(id)) throw reportUnavailable();
  const encoder = new TextEncoder();
  const digest = async parts => [...new Uint8Array(await crypto.subtle.digest('SHA-256',
    encoder.encode(JSON.stringify(['report-cookie:v1', ...parts]))))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const [reporter, browser] = await Promise.all([digest(['target', identityId, type, id.toLowerCase()]), digest(['browser', identityId])]);
  return { reporter: `cookie-report:v1:${reporter}`, rate: REPORT_PREFIX + browser };
}

// Development only: no IP fallback, stable bounds, fixed windows, no extensions.
export function memoryReportLimiter() {
  const rows = new Map();
  return {
    reserve(key, now = Date.now()) {
      for (const [name, row] of rows) if (row.resetAt <= now) rows.delete(name);
      if (!rows.has(key) && rows.size >= 10000) throw reportUnavailable();
      const row = rows.get(key) || { count: 0, resetAt: now + REPORT_WINDOW };
      row.count = Math.min(row.count + 1, REPORT_LIMIT + 1); rows.set(key, row);
      if (row.count > REPORT_LIMIT) throw reportRateLimited(row.resetAt, now);
    }
  };
}
