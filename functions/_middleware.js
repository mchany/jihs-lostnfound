import { primaryDatabase, requestAuthorToken } from './_shared/user-blocks.js';

function noStore(response, method) {
  const headers = new Headers(response.headers);
  for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control']) headers.set(name, 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(method === 'HEAD' ? null : response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function onRequest(context) {
  const { request, env } = context;
  let blocked;
  try {
    const token = await requestAuthorToken(request, env);
    // New visitors can load the site and establish an identity. Protected writes
    // independently require a valid cookie before Turnstile or any mutation.
    blocked = token && await primaryDatabase(env.DB).prepare(`SELECT token FROM user_blocks
      WHERE token = ? AND (expires_at IS NULL OR expires_at > ?) LIMIT 1`).bind(token, Date.now()).first();
  } catch {
    return noStore(new Response('Service unavailable', { status: 503 }), request.method);
  }
  if (blocked) return noStore(new Response('403 Forbidden', { status: 403,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' } }), request.method);
  return noStore(await context.next(), request.method);
}
