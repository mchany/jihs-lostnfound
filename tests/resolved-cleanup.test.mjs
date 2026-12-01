import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryD1 } from './d1.mjs';
import { cleanupExpiredResolvedPosts } from '../functions/_shared/resolved-cleanup.js';
import worker from '../workers/resolved-post-cleanup/index.js';

const NOW = new Date('2026-10-25T15:00:00.000Z');
const OLD = '2026-09-01T00:00:00.000Z';
const RECENT = '2026-10-24T00:00:00.000Z';

function fixture(t) {
  const DB = memoryD1();
  t.after(() => DB.sqlite.close());
  const deleted = [];
  const IMAGES = { async delete(key) { deleted.push(key); } };
  return { DB, IMAGES, deleted };
}

function post(DB, id, { hidden = 0, resolved = 1, resolvedAt = OLD, photo = '' } = {}) {
  DB.sqlite.prepare(`INSERT INTO posts
    (id, type, item, location, simple_description, nickname, photo,
     password_salt, password_hash, created_at, updated_at, resolved, resolved_at, hidden, hidden_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, 'lost', '[TEST] cleanup item', '[TEST] location', '[TEST] description',
      '[TEST] operator', photo, 'unused-test-salt', 'unused-test-hash', OLD, OLD,
      resolved, resolvedAt, hidden, hidden ? OLD : null);
  DB.sqlite.prepare(`INSERT INTO post_comments
    (id, post_id, nickname, content, password_salt, password_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id + '-comment', id, '[TEST] commenter', '[TEST] comment',
      'unused-test-salt', 'unused-test-hash', OLD);
}

function exists(DB, table, id) {
  // Table identifiers are fixed by the test, never supplied by a request.
  return DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE id = ?`).get(id).n === 1;
}

test('cleanup preserves all hidden posts and their comments while removing expired visible posts', async t => {
  const { DB, IMAGES, deleted } = fixture(t);
  post(DB, 'hidden-old', { hidden: 1, photo: '/uploads/12345678-abcd.jpg' });
  post(DB, 'hidden-legacy', { hidden: 1, resolvedAt: null });
  post(DB, 'visible-old');
  post(DB, 'visible-legacy', { resolvedAt: null });
  post(DB, 'visible-recent', { resolvedAt: RECENT });
  post(DB, 'unresolved', { resolved: 0 });
  const counts = await cleanupExpiredResolvedPosts(DB, IMAGES, NOW);
  assert.equal(counts.postsDeleted, 2);
  assert.equal(counts.skippedInvalidPhoto, 0, 'hidden photos must not enter the candidate scan');
  for (const id of ['hidden-old', 'hidden-legacy', 'visible-recent', 'unresolved']) {
    assert.ok(exists(DB, 'posts', id));
    assert.ok(exists(DB, 'post_comments', id + '-comment'));
  }
  for (const id of ['visible-old', 'visible-legacy']) {
    assert.ok(!exists(DB, 'posts', id));
    assert.ok(!exists(DB, 'post_comments', id + '-comment'));
  }
  assert.equal(DB.sqlite.prepare('SELECT resolved_at FROM posts WHERE id = ?').get('hidden-legacy').resolved_at, null);
  assert.deepEqual(deleted, []);
});

test('hiding a selected post before the deletion batch preserves both the post and its comments', async t => {
  const { DB, IMAGES, deleted } = fixture(t);
  post(DB, 'hide-race');
  const batch = DB.batch.bind(DB);
  let selected = false;
  DB.batch = async statements => {
    selected = true;
    DB.sqlite.prepare('UPDATE posts SET hidden = ?, hidden_at = ? WHERE id = ?')
      .run(1, NOW.toISOString(), 'hide-race');
    return batch(statements);
  };
  const counts = await cleanupExpiredResolvedPosts(DB, IMAGES, NOW);
  assert.ok(selected);
  assert.equal(counts.postsDeleted, 0);
  assert.ok(exists(DB, 'posts', 'hide-race'));
  assert.ok(exists(DB, 'post_comments', 'hide-race-comment'));
  assert.deepEqual(deleted, []);
  assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM post_image_cleanup_queue').get().n, 0);
});

test('cleanup removes an expired public post and its generated image', async t => {
  const { DB, IMAGES, deleted } = fixture(t);
  const filename = `${crypto.randomUUID()}.webp`;
  post(DB, 'expired-with-photo', { photo: `/uploads/${filename}` });

  const counts = await cleanupExpiredResolvedPosts(DB, IMAGES, NOW);
  assert.equal(counts.postsDeleted, 1);
  assert.equal(counts.imagesDeleted, 1);
  assert.equal(counts.skippedInvalidPhoto, 0);
  assert.deepEqual(deleted, [filename]);
  assert.ok(!exists(DB, 'posts', 'expired-with-photo'));
});

test('restoring an old resolved post makes it eligible for the next scheduled cleanup', async t => {
  const { DB, IMAGES } = fixture(t);
  post(DB, 'restore', { hidden: 1 });
  assert.equal((await cleanupExpiredResolvedPosts(DB, IMAGES, NOW)).postsDeleted, 0);
  DB.sqlite.prepare('UPDATE posts SET hidden = ?, hidden_at = ? WHERE id = ?').run(0, null, 'restore');
  assert.equal((await cleanupExpiredResolvedPosts(DB, IMAGES, NOW)).postsDeleted, 1);
  assert.ok(!exists(DB, 'posts', 'restore'));
  assert.ok(!exists(DB, 'post_comments', 'restore-comment'));
});

test('the image outbox never deletes a photo while its hidden parent still exists', async t => {
  const { DB, IMAGES, deleted } = fixture(t);
  post(DB, 'hidden-with-outbox', { hidden: 1, photo: '/uploads/12345678-abcd.jpg' });
  for (const [id, key] of [['hidden-with-outbox', '12345678-abcd.jpg'], ['already-deleted', 'abcd-12345678.webp']]) {
    DB.sqlite.prepare('INSERT INTO post_image_cleanup_queue (post_id, object_key, created_at) VALUES (?, ?, ?)')
      .run(id, key, OLD);
  }
  const counts = await cleanupExpiredResolvedPosts(DB, IMAGES, NOW);
  assert.equal(counts.imagesDeleted, 1);
  assert.deepEqual(deleted, ['abcd-12345678.webp']);
  assert.ok(exists(DB, 'posts', 'hidden-with-outbox'));
  assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM post_image_cleanup_queue WHERE post_id = ?')
    .get('hidden-with-outbox').n, 1);
});

test('failed orphan image deletion remains queued for retry', async t => {
  const { DB, IMAGES } = fixture(t);
  DB.sqlite.prepare('INSERT INTO post_image_cleanup_queue (post_id, object_key, created_at) VALUES (?, ?, ?)')
    .run('already-deleted', 'abcd-12345678.webp', OLD);
  IMAGES.delete = async () => { throw new Error('Unit test R2 failure'); };
  const counts = await cleanupExpiredResolvedPosts(DB, IMAGES, NOW);
  assert.equal(counts.imagesDeleted, 0);
  assert.equal(counts.pendingImages, 1);
  assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM post_image_cleanup_queue').get().n, 1);
});

test('replacing an image queues the detached file until successful cleanup', async t => {
  const { DB, IMAGES, deleted } = fixture(t);
  const oldFilename = `${crypto.randomUUID()}.webp`;
  const newFilename = `${crypto.randomUUID()}.webp`;
  post(DB, 'photo-change', { resolved: 0, photo: `/uploads/${oldFilename}` });
  DB.sqlite.prepare('UPDATE posts SET photo = ? WHERE id = ?').run(`/uploads/${newFilename}`, 'photo-change');
  const queue = () => DB.sqlite.prepare('SELECT photo FROM photo_cleanup_queue').all().map(row => row.photo);
  assert.deepEqual(queue(), [`/uploads/${oldFilename}`]);
  const deletion = t.mock.method(IMAGES, 'delete', async () => { throw new Error('Fixture cleanup failure'); });
  assert.equal((await cleanupExpiredResolvedPosts(DB, IMAGES, NOW)).pendingImages, 1);
  assert.deepEqual(queue(), [`/uploads/${oldFilename}`]);
  deletion.mock.restore();
  assert.equal((await cleanupExpiredResolvedPosts(DB, IMAGES, NOW)).imagesDeleted, 1);
  assert.deepEqual(deleted, [oldFilename]);
  assert.deepEqual(queue(), []);
  assert.ok(exists(DB, 'posts', 'photo-change'));
});

test('a schema missing hidden fails closed before any schema or user data write', async t => {
  const DB = memoryD1(false);
  t.after(() => DB.sqlite.close());
  DB.sqlite.exec('CREATE TABLE posts (id TEXT PRIMARY KEY, resolved INTEGER, updated_at TEXT)');
  DB.sqlite.prepare('INSERT INTO posts VALUES (?, ?, ?)').run('[TEST] legacy', 1, OLD);
  const deleted = [];
  await assert.rejects(cleanupExpiredResolvedPosts(DB, { async delete(key) { deleted.push(key); } }, NOW), /hidden column/);
  assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM posts').get().n, 1);
  assert.deepEqual(DB.sqlite.prepare('PRAGMA table_info(posts)').all().map(row => row.name), ['id', 'resolved', 'updated_at']);
  assert.equal(DB.sqlite.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE name = ?')
    .get('post_image_cleanup_queue').n, 0);
  assert.deepEqual(deleted, []);
});

test('the deployed Worker entry point uses the hidden-safe cleanup without an HTTP trigger', async t => {
  const { DB, IMAGES } = fixture(t);
  post(DB, 'scheduled-hidden', { hidden: 1 });
  const messages = [];
  t.mock.method(console, 'log', message => messages.push(JSON.parse(message)));
  await worker.scheduled({ scheduledTime: NOW.valueOf(), cron: '0 15 * * *' }, { DB, IMAGES });
  assert.ok(exists(DB, 'posts', 'scheduled-hidden'));
  assert.equal(messages.length, 1);
  assert.equal(messages[0].postsDeleted, 0);
  assert.equal((await worker.fetch()).status, 404);
});
