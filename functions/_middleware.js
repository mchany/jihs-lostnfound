import { primaryDatabase, requestAuthorToken } from './_shared/user-blocks.js';
import { blockedResponse } from './_shared/block-notice.js';

const PUBLIC_HTML_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "connect-src 'self'",
  'frame-src https://challenges.cloudflare.com',
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'"
].join('; ');

function noStore(response, method) {
  const headers = new Headers(response.headers);
  for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control']) headers.set(name, 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'text/html') {
    if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', PUBLIC_HTML_POLICY);
    if (!headers.has('X-Frame-Options')) headers.set('X-Frame-Options', 'DENY');
  }
  return new Response(method === 'HEAD' ? null : response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function onRequest(context) {
  const { request, env } = context;
  let blocked;
  try {
    const token = await requestAuthorToken(request, env);
    // New visitors can load the site and establish an identity. Protected writes
    // independently require a valid cookie before Turnstile or any mutation.
    blocked = token && await primaryDatabase(env.DB).prepare(`SELECT duration, expires_at, reason FROM user_blocks
      WHERE token = ? AND (expires_at IS NULL OR expires_at > ?) LIMIT 1`).bind(token, Date.now()).first();
  } catch {
    return noStore(new Response('Service unavailable', { status: 503 }), request.method);
  }
  if (blocked) return noStore(blockedResponse(request, blocked), request.method);
  return noStore(await context.next(), request.method);
}
