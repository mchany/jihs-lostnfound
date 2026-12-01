import { PHOTO_FILENAME } from '../_shared/photos.js';
import { primaryDatabase } from '../_shared/user-blocks.js';

const SECURITY_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function notFound() {
  return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
}

export async function onRequestGet({ params, env }) {
  const filename = String(params.filename || '');
  if (!PHOTO_FILENAME.test(filename)) return notFound();
  if (!env.IMAGES) return new Response('Image storage is not configured', { status: 503, headers: SECURITY_HEADERS });
  if (!env.DB) return new Response('Database is not configured', { status: 503, headers: SECURITY_HEADERS });
  try {
    const visible = await primaryDatabase(env.DB).prepare('SELECT 1 FROM posts WHERE photo = ? AND hidden = 0 LIMIT 1')
      .bind(`/uploads/${filename}`).first();
    if (!visible) return notFound();
    const object = await env.IMAGES.get(filename);
    if (!object) return notFound();
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Cache-Control', 'no-store');
    return new Response(object.body, { headers });
  } catch {
    const error = new Error('Public image retrieval failed.');
    console.error(error);
    return new Response('Image retrieval failed', { status: 500, headers: SECURITY_HEADERS });
  }
}
