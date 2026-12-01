import { deleteDetachedPhoto, photoObjectKey } from './photos.js';

const schemaPromises = new WeakMap();
// Include cold-start schema reads and leave room under D1's Free query limit.
const MAX_POSTS_PER_RUN = 20;
const MAX_IMAGES_PER_RUN = 8;

function oneMonthBefore(date) {
  const cutoff = new Date(date);
  const day = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 1);
  const lastDay = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
  cutoff.setUTCDate(Math.min(day, lastDay));
  return cutoff.toISOString();
}

async function readPostColumns(db) {
  const result = await db.prepare('PRAGMA table_info(posts)').bind().all();
  return new Set((result.results || []).map(column => column.name));
}

export async function ensureResolvedCleanupSchema(db) {
  let ready = schemaPromises.get(db);
  if (!ready) {
    ready = (async () => {
      let columns = await readPostColumns(db);
      // Never clean up against a pre-migration schema without moderation state.
      if (!columns.has('hidden')) throw new Error('Resolved cleanup requires the hidden column.');
      // A missing outbox is a migration error. Verify it before deleting records.
      await db.prepare('SELECT photo FROM photo_cleanup_queue LIMIT 0').bind().all();
      if (!columns.has('resolved_at')) {
        try {
          await db.prepare('ALTER TABLE posts ADD COLUMN resolved_at TEXT').bind().run();
        } catch (error) {
          columns = await readPostColumns(db);
          if (!columns.has('resolved_at')) throw error;
        }
      }

      await db.prepare(
        'UPDATE posts SET resolved_at = updated_at WHERE resolved = ? AND hidden = ? AND resolved_at IS NULL'
      ).bind(1, 0).run();
      await db.prepare(`
        CREATE TABLE IF NOT EXISTS post_image_cleanup_queue (
          post_id TEXT PRIMARY KEY,
          object_key TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `).bind().run();
    })().catch(error => {
      schemaPromises.delete(db);
      throw error;
    });
    schemaPromises.set(db, ready);
  }
  return ready;
}

export async function cleanupExpiredResolvedPosts(db, images, now = new Date()) {
  await ensureResolvedCleanupSchema(db);
  const cutoff = oneMonthBefore(now);
  const candidates = await db.prepare(`
    SELECT id, COALESCE(photo, '') AS photo
    FROM posts
    WHERE resolved = 1 AND hidden = 0 AND resolved_at IS NOT NULL AND resolved_at <= ?
    ORDER BY resolved_at ASC
    LIMIT ?
  `).bind(cutoff, MAX_POSTS_PER_RUN).all();

  let postsDeleted = 0;
  let skippedInvalidPhoto = 0;
  for (const post of candidates.results || []) {
    const photo = post.photo || '';
    const objectKey = photoObjectKey(photo);
    if (photo && !objectKey) {
      skippedInvalidPhoto += 1;
      continue;
    }

    // Recheck within the atomic batch: a moderator may hide a selected post.
    const eligible = `id = ? AND resolved = 1 AND hidden = 0 AND resolved_at IS NOT NULL
      AND resolved_at <= ? AND COALESCE(photo, '') = ?`;
    const statements = [db.prepare(`
      DELETE FROM post_comments
      WHERE post_id = ? AND EXISTS (SELECT 1 FROM posts WHERE ${eligible})
    `).bind(post.id, post.id, cutoff, photo),
    db.prepare(`DELETE FROM posts WHERE ${eligible}`).bind(post.id, cutoff, photo)];

    const result = await db.batch(statements);
    if (Number(result.at(-1)?.meta?.changes || 0) > 0) postsDeleted += 1;
  }

  const queued = await db.prepare(`
    SELECT q.post_id, q.object_key FROM post_image_cleanup_queue AS q
    WHERE NOT EXISTS (SELECT 1 FROM posts AS p WHERE p.id = q.post_id)
      AND NOT EXISTS (SELECT 1 FROM posts AS p WHERE p.photo = '/uploads/' || q.object_key)
    ORDER BY q.created_at ASC LIMIT ?
  `).bind(Math.floor(MAX_IMAGES_PER_RUN / 2)).all();

  let imagesDeleted = 0;
  let pendingImages = 0;
  for (const image of queued.results || []) {
    try {
      const photo = `/uploads/${image.object_key}`;
      const valid = Boolean(photoObjectKey(photo));
      if (valid && !await deleteDetachedPhoto(db, images, photo)) continue;
      await db.prepare(
        'DELETE FROM post_image_cleanup_queue WHERE post_id = ? AND object_key = ?'
      ).bind(image.post_id, image.object_key).run();
      if (valid) imagesDeleted += 1;
      else skippedInvalidPhoto += 1;
    } catch {
      // Keep the outbox row so the next scheduled run retries this idempotent delete.
      pendingImages += 1;
    }
  }

  const detached = await db.prepare(`
    SELECT q.photo FROM photo_cleanup_queue AS q
    WHERE NOT EXISTS (SELECT 1 FROM posts AS p WHERE p.photo = q.photo)
    ORDER BY q.created_at ASC, q.photo ASC LIMIT ?
  `).bind(MAX_IMAGES_PER_RUN - (queued.results?.length || 0)).all();
  for (const { photo } of detached.results || []) {
    try {
      if (!photoObjectKey(photo)) {
        await db.prepare('DELETE FROM photo_cleanup_queue WHERE photo = ?').bind(photo).run();
        skippedInvalidPhoto += 1;
      } else if (await deleteDetachedPhoto(db, images, photo)) imagesDeleted += 1;
    } catch {
      pendingImages += 1;
    }
  }

  return { postsDeleted, imagesDeleted, pendingImages, skippedInvalidPhoto };
}
