export const PHOTO_FILENAME = /^[a-f0-9-]+\.(?:jpg|png|webp|gif)$/i;
const UPLOAD_PREFIX = '/uploads/';

export function photoObjectKey(photo) {
  if (typeof photo !== 'string' || !photo.startsWith(UPLOAD_PREFIX)) return '';
  const key = photo.slice(UPLOAD_PREFIX.length);
  return PHOTO_FILENAME.test(key) ? key : '';
}

export async function deleteDetachedPhoto(db, bucket, photo) {
  const key = photoObjectKey(photo);
  if (!key) return false;
  const primary = db.withSession ? db.withSession('first-primary') : db;
  const referenced = await primary.prepare('SELECT 1 FROM posts WHERE photo = ? LIMIT 1').bind(photo).first();
  if (referenced) return false;
  await bucket.delete(key);
  await db.prepare('DELETE FROM photo_cleanup_queue WHERE photo = ?').bind(photo).run();
  return true;
}

export async function tryDeleteDetachedPhoto(db, bucket, photo) {
  try { await deleteDetachedPhoto(db, bucket, photo); }
  catch { console.error(new Error('Detached photo cleanup failed.')); }
}

export async function discardUnattachedPhoto(db, bucket, photo) {
  if (!photoObjectKey(photo)) return;
  try {
    await db.prepare('INSERT OR IGNORE INTO photo_cleanup_queue (photo, created_at) VALUES (?, ?)')
      .bind(photo, new Date().toISOString()).run();
  } catch { console.error(new Error('Unattached photo could not be queued.')); }
  await tryDeleteDetachedPhoto(db, bucket, photo);
}
