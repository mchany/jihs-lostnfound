import { ReportError, REPORT_PREFIX, REPORT_LIMIT, REPORT_WINDOW, requireReportIdentity, reportCookieKeys,
  duplicateReport, reportRateLimited, reportUnavailable } from '../../server/report-limits.js';

export async function submitReport(request, env, postId, commentId = null) {
  try {
    const identityId = await requireReportIdentity(request, env);
    postId = postId.toLowerCase(); commentId = commentId?.toLowerCase() || null;
    const keys = await reportCookieKeys(identityId, commentId ? 'comment' : 'post', commentId || postId);
    const db = env.DB.withSession ? env.DB.withSession('first-primary') : env.DB;
    const existingSql = 'SELECT id FROM content_reports WHERE post_id = ? AND comment_id IS ? AND reporter_hash = ?';
    const alreadyReported = () => db.prepare(existingSql).bind(postId, commentId, keys.reporter).first();
    if (await alreadyReported()) throw duplicateReport();
    const now = Date.now();
    const target = commentId
      ? 'EXISTS (SELECT 1 FROM post_comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ? AND c.post_id = ? AND c.hidden = 0 AND p.hidden = 0)'
      : 'EXISTS (SELECT 1 FROM posts WHERE id = ? AND hidden = 0)';
    // One primary-backed transaction reserves the quota and inserts the report.
    // Concurrent duplicates do not consume quota or increment the target count.
    const results = await db.batch([
      db.prepare(`INSERT INTO rate_limits (key, count, reset_at) SELECT ?, 1, ?
        WHERE NOT EXISTS (${existingSql}) ON CONFLICT(key) DO UPDATE SET
        count = CASE WHEN reset_at <= ? THEN 1 ELSE MIN(count + 1, ?) END,
        reset_at = CASE WHEN reset_at <= ? THEN excluded.reset_at ELSE reset_at END`)
        .bind(keys.rate, now + REPORT_WINDOW, postId, commentId, keys.reporter, now, REPORT_LIMIT + 1, now),
      db.prepare(`INSERT INTO content_reports (id, post_id, comment_id, reporter_hash, created_at)
        SELECT ?, ?, ?, ?, ? WHERE ${target}
        AND EXISTS (SELECT 1 FROM rate_limits WHERE key = ? AND count <= ? AND reset_at > ?)
        ON CONFLICT DO NOTHING`)
        .bind(crypto.randomUUID(), postId, commentId, keys.reporter, new Date(now).toISOString(),
          ...(commentId ? [commentId, postId] : [postId]), keys.rate, REPORT_LIMIT, now),
      // Clean only expired cookie quotas and the exact legacy report:<64 hex> form.
      db.prepare(`DELETE FROM rate_limits WHERE key IN (SELECT key FROM rate_limits WHERE reset_at <= ? AND
        ((key >= ? AND key < ?) OR (length(key) = ? AND key LIKE ? AND substr(key, 8) NOT GLOB ?)) LIMIT ?)`)
        .bind(now, REPORT_PREFIX, REPORT_PREFIX + '\uffff', 71, 'report:%', '*[^0-9a-f]*', 100)
    ]);
    if (results.some(result => result.success === false)) throw reportUnavailable();
    if (Number(results[1]?.meta?.changes) > 0) return { ok: true };
    if (await alreadyReported()) throw duplicateReport();
    const limit = await db.prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?').bind(keys.rate).first();
    if (Number(limit?.count) > REPORT_LIMIT && limit.reset_at > now) throw reportRateLimited(limit.reset_at, now);
    throw new ReportError(404, '신고할 항목을 찾을 수 없어요.', 'REPORT_TARGET_NOT_FOUND');
  } catch (error) {
    if (error instanceof ReportError) throw error;
    throw reportUnavailable();
  }
}
