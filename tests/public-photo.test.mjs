import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../functions/uploads/[filename].js';
import { memoryD1 } from './d1.mjs';

test('public photo availability follows its current visible post on the primary database', async t => {
  const DB = memoryD1();
  t.after(() => DB.sqlite.close());
  const filename = '12345678-abcd-4000-8000-123456789abc.jpg';
  DB.sqlite.prepare(`INSERT INTO posts
    (id, type, item, location, simple_description, nickname, photo, password_salt, password_hash, created_at, updated_at)
    VALUES ('test-post', 'lost', 'item', 'location', 'description', 'nickname', ?, 'salt', 'hash', 'date', 'date')`)
    .run(`/uploads/${filename}`);
  const primary = t.mock.method(DB, 'withSession');
  const IMAGES = { async get() {
    return { httpEtag: '"test"', body: new Uint8Array([0xff, 0xd8]),
      writeHttpMetadata(headers) { headers.set('Content-Type', 'image/jpeg'); } };
  } };
  const lookup = () => onRequestGet({ params: { filename }, env: { DB, IMAGES } });

  const response = await lookup();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(primary.mock.calls[0].arguments[0], 'first-primary');

  DB.sqlite.exec("UPDATE posts SET hidden = 1 WHERE id = 'test-post'");
  assert.equal((await lookup()).status, 404);
  DB.sqlite.exec("DELETE FROM posts WHERE id = 'test-post'");
  assert.equal((await lookup()).status, 404);
});
