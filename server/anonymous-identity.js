import { parseCookie, stringifySetCookie } from 'cookie';

// Anonymous identity lives in an HttpOnly cookie, never in a D1 row or JS storage.
export const IDENTITY_COOKIE = '__Host-jihs-anon';
export const IDENTITY_MAX_AGE = 180 * 86400;
export const IDENTITY_RENEW_WINDOW = 30 * 86400;
const LOCAL_COOKIE = 'jihs-anon-dev';
const encoder = new TextEncoder();

function encode(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decode(value) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='), char => char.charCodeAt(0));
  return bytes.length === 32 && encode(bytes) === value ? bytes : null;
}
function payload(origin, id, expires) { return encoder.encode(JSON.stringify(['anonymous-identity:v1', origin, id, expires])); }
function response(body, status = 200, cookie = null) {
  const headers = { 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store',
    'Cloudflare-CDN-Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Cookie' };
  if (cookie) headers['Set-Cookie'] = cookie;
  return Response.json(body, { status, headers });
}
function cookieValue(header, name) {
  if (header.length > 8192) throw new Error('Invalid cookie header');
  const values = header.split(';').map(part => part.trim()).filter(part => part.split('=', 1)[0].trim() === name);
  if (values.length > 1) throw new Error('Ambiguous identity cookie');
  // Keep the signed token canonical instead of accepting URI-encoded aliases.
  return parseCookie(header, { decode: value => value })[name] ?? null;
}

// Read-only verification for protected APIs: never issue or renew a cookie here.
// A missing/invalid token must complete the separate storage-confirmation flow.
export async function readAnonymousIdentity(request, env, { localDevelopment = false } = {}) {
  const url = new URL(request.url);
  const local = localDevelopment && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) return null;
  const secret = env.ANONYMOUS_ID_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Identity key is unavailable');
  let value;
  try { value = cookieValue(request.headers.get('Cookie') || '', local ? LOCAL_COOKIE : IDENTITY_COOKIE); }
  catch { return null; }
  if (!value || value.length > 160) return null;
  const parts = value.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1' || !decode(parts[1]) || !/^[1-9]\d{0,11}$/.test(parts[2])) return null;
  const expires = Number(parts[2]), signature = decode(parts[3]), now = Math.floor(Date.now() / 1000);
  if (!signature || expires <= now || expires > now + IDENTITY_MAX_AGE) return null;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  if (!await crypto.subtle.verify('HMAC', key, signature, payload(url.origin, parts[1], expires))) return null;
  return { id: parts[1], expires };
}

async function identityRequest(request, env, localDevelopment) {
  if (request.method !== 'POST') {
    const result = response({ error: 'POST 요청을 사용해 주세요.' }, 405);
    result.headers.set('Allow', 'POST'); return result;
  }
  const url = new URL(request.url);
  if (request.headers.get('Origin') !== url.origin
    || (request.headers.has('Sec-Fetch-Site') && request.headers.get('Sec-Fetch-Site') !== 'same-origin')) {
    return response({ error: '같은 사이트에서 다시 시도해 주세요.' }, 403);
  }
  const local = localDevelopment && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) return response({ error: 'HTTPS 연결이 필요해요.' }, 400);
  const name = local ? LOCAL_COOKIE : IDENTITY_COOKIE;
  let value;
  try { value = cookieValue(request.headers.get('Cookie') || '', name); }
  catch { return response({ error: '쿠키 정보를 확인할 수 없어요.', code: 'INVALID_IDENTITY_COOKIE' }, 400); }
  const secret = env.ANONYMOUS_ID_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Identity key is unavailable');
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const now = Math.floor(Date.now() / 1000);
  const identity = await readAnonymousIdentity(request, env, { localDevelopment });
  let id = identity?.id, expires = identity?.expires;
  const confirmed = Boolean(id);
  let cookie = null;
  if (!confirmed || expires - now <= IDENTITY_RENEW_WINDOW) {
    // Renewal extends expiry without changing the browser's identity.
    id ||= encode(crypto.getRandomValues(new Uint8Array(32)));
    expires = now + IDENTITY_MAX_AGE;
    const signature = encode(await crypto.subtle.sign('HMAC', key, payload(url.origin, id, expires)));
    cookie = stringifySetCookie({ name, value: `v1.${id}.${expires}.${signature}`,
      path: '/', maxAge: IDENTITY_MAX_AGE, expires: new Date(expires * 1000),
      httpOnly: true, sameSite: 'strict', secure: !local
    });
  }
  // Never return the identifier or signed token in the JSON response.
  return response({ ok: true, confirmed, expiresAt: new Date(expires * 1000).toISOString() }, confirmed ? 200 : 201, cookie);
}

export async function handleAnonymousIdentity(request, env, { localDevelopment = false } = {}) {
  try { return await identityRequest(request, env, localDevelopment); }
  catch {
    return response({ error: '익명 식별 쿠키를 발급할 수 없어요. 잠시 후 다시 시도해 주세요.', code: 'ANONYMOUS_ID_UNAVAILABLE' }, 503);
  }
}
