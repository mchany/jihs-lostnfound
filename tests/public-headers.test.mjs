import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/_middleware.js';
import { IDENTITY_SECRET } from './password-identity-fixture.mjs';

const render = (headers, method = 'GET') => onRequest({
  request: new Request('https://board.test/', { method }),
  env: { ANONYMOUS_ID_SECRET: IDENTITY_SECRET },
  next: async () => new Response('test response', { headers })
});

test('public HTML allows Turnstile but denies embedding and object content', async () => {
  const response = await render({ 'Content-Type': 'text/html; charset=utf-8' }, 'HEAD');
  const policy = response.headers.get('Content-Security-Policy');
  assert.match(policy, /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
  assert.match(policy, /frame-src https:\/\/challenges\.cloudflare\.com/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /object-src 'none'/);
  assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(await response.text(), '');
});

test('route-specific HTML policies stay in force and JSON payloads keep their response type', async () => {
  const policy = "default-src 'none'";
  const html = await render({ 'Content-Type': 'text/html', 'Content-Security-Policy': policy });
  assert.equal(html.headers.get('Content-Security-Policy'), policy);
  const api = await render({ 'Content-Type': 'application/json' });
  assert.equal(api.headers.get('Content-Security-Policy'), null);
  assert.equal(api.headers.get('Cache-Control'), 'no-store');
});
