import { passwordAttemptKeys } from '../../server/password-attempts.js';

function fail(status, message) { return Object.assign(new Error(message), { status }); }

export async function submitReport(request, env, postId, commentId = null) {
  const origin = new URL(request.url).origin;
  if (request.headers.get('Origin') !== origin
    || (request.headers.has('Sec-Fetch-Site') && request.headers.get('Sec-Fetch-Site') !== 'same-origin')) {
    throw fail(403, '같은 사이트에서 다시 신고해 주세요.');
  }
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip) throw fail(503, '신고 기능을 사용할 수 없어요. 잠시 후 다시 시도해 주세요.');
  if (typeof env.PASSWORD_PEPPER !== 'string' || env.PASSWORD_PEPPER.length < 32) throw fail(503, '신고 기능이 설정되지 않았어요.');
  postId = postId.toLowerCase();
  commentId = commentId?.toLowerCase() || null;
  let reporter;
  try {
    ({ pair: reporter } = await passwordAttemptKeys(env.PASSWORD_PEPPER, ip, commentId ? 'comment' : 'post', commentId || postId));
  } catch { throw fail(503, '신고 기능이 설정되지 않았어요.'); }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.PASSWORD_PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = async value => [...new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const network = await digest(`content-report-network\0${ip}`);
  const db = env.DB.withSession ? env.DB.withSession('first-primary') : env.DB;
  const alreadyReported = () => db.prepare(`SELECT id FROM content_reports WHERE post_id = ? AND comment_id IS ? AND reporter_hash = ?`)
    .bind(postId, commentId, reporter).first();
  // Lifetime deduplication is independent of visibility, review and rate windows.
  if (await alreadyReported()) throw fail(409, '이미 신고한 게시글입니다.');
  const now = Date.now();
  const limit = await db.prepare(`INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
      reset_at = CASE WHEN reset_at <= ? THEN excluded.reset_at ELSE reset_at END RETURNING count`)
    .bind(`report:${network}`, now + 3600000, now, now).first();
  if (Number(limit?.count) > 20) throw fail(429, '신고 요청이 많아요. 한 시간 뒤 다시 시도해 주세요.');
  // The INSERT itself checks visibility, parent ownership and duplicates, closing read/write races.
  const target = commentId
    ? 'EXISTS (SELECT 1 FROM post_comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ? AND c.post_id = ? AND c.hidden = 0 AND p.hidden = 0)'
    : 'EXISTS (SELECT 1 FROM posts WHERE id = ? AND hidden = 0)';
  const result = await db.prepare(`INSERT INTO content_reports (id, post_id, comment_id, reporter_hash, created_at)
    SELECT ?, ?, ?, ?, ? WHERE ${target}
    ON CONFLICT DO NOTHING`)
    .bind(crypto.randomUUID(), postId, commentId, reporter, new Date(now).toISOString(), ...(commentId ? [commentId, postId] : [postId])).run();
  if (!Number(result.meta?.changes)) {
    if (await alreadyReported()) throw fail(409, '이미 신고한 게시글입니다.');
    throw fail(404, '신고할 항목을 찾을 수 없어요.');
  }
  return { ok: true };
}
