import { reportPost, reportComment } from './api.js';
import { showToast } from './dom.js';

const pending = new Set();
export async function confirmReport(postId, commentId = null) {
  const key = commentId || postId;
  if (pending.has(key)) return false;
  if (!window.confirm('정상 게시물에 대한 무분별한 신고 행위 시 사용이 제한될 수 있습니다')) return false;
  pending.add(key);
  try {
    if (commentId) await reportComment(postId, commentId);
    else await reportPost(postId);
    showToast('신고가 접수되었어요.');
    return true;
  } catch (error) {
    showToast(error.message);
    return false;
  } finally { pending.delete(key); }
}
