import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { onRequest as oldPage } from '../functions/admin.js';
import { onRequest as oldHtml } from '../functions/admin.html.js';
import { onRequest as oldNested } from '../functions/admin/[[path]].js';

test('retired admin routes always return a non-cacheable 404 without credentials or redirects', async () => {
  for (const [handler, path] of [[oldPage, '/admin'], [oldHtml, '/admin.html'], [oldNested, '/admin/']]) {
    for (const method of ['GET', 'HEAD', 'POST', 'DELETE']) {
      const response = await handler({ request: new Request('https://test.invalid' + path, { method }) });
      assert.equal(response.status, 404);
      assert.equal(response.headers.get('location'), null);
      for (const name of ['cache-control', 'cdn-cache-control', 'cloudflare-cdn-cache-control']) {
        assert.equal(response.headers.get(name), 'no-store');
      }
      assert.equal(response.headers.get('access-control-allow-origin'), null);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(await response.text(), 'Not found');
    }
  }
});

test('only the retired UI routes join existing API and uploads Functions routes', () => {
  const config = JSON.parse(fs.readFileSync(new URL('../public/_routes.json', import.meta.url), 'utf8'));
  assert.deepEqual(config.include, ['/api/*', '/uploads/*', '/admin', '/admin.html', '/admin/*']);
  assert.deepEqual(config.exclude, []);
  assert.ok(!config.include.includes('/*') && !config.include.includes('/staff728419*'));
});
