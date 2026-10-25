export async function onRequestGet({ params, env }) {
  const filename = String(params.filename || '');
  if (!/^[a-f\d-]+\.(?:jpg|png|webp|gif)$/i.test(filename)) return new Response('Not found', { status: 404 });
  if (!env.IMAGES) return new Response('Image storage is not configured', { status: 503 });
  if (!env.DB) return new Response('Database is not configured', { status: 503 });
  try {
    const hidden = await env.DB.prepare('SELECT id FROM posts WHERE photo = ? AND hidden = ? LIMIT ?')
      .bind(`/uploads/${filename}`, 1, 1).first();
    if (hidden) return new Response('Not found', { status: 404,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    const object = await env.IMAGES.get(filename);
    if (!object) return new Response('Not found', { status: 404 });
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('etag', object.httpEtag);
    headers.set('X-Content-Type-Options', 'nosniff');
    // Intentionally unchanged: see the stage-two cache-impact report.
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    return new Response(object.body, { headers });
  } catch {
    const error = new Error('Public image retrieval failed.');
    console.error(error);
    return new Response('Image retrieval failed', { status: 500,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  }
}
