import { ensureAnonymousIdentity } from './anonymous-identity.js';

function passwordRequest(path, options) {
  const method = options.method || 'GET';
  return (['PUT', 'DELETE'].includes(method) && /^\/posts\/[^/?]+(?:\/comments\/[^/?]+)?$/.test(path))
    || (method === 'POST' && /^\/posts\/[^/?]+\/(verify|resolve)$/.test(path));
}

async function request(path, options = {}, challenged = false, identityRetried = false) {
  const needsIdentity = passwordRequest(path, options)
    || (options.method === 'POST' && (path === '/posts' || /^\/posts\/[^/?]+\/comments$/.test(path)))
    || (options.method === 'POST' && /^\/posts\/[^/?]+(?:\/comments\/[^/?]+)?\/report$/.test(path));
  if (needsIdentity) await ensureAnonymousIdentity();
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
  const response = await fetch(`/api${path}`, { ...options, credentials: 'same-origin', headers });
  const payload = await response.json().catch(() => ({}));
  // A cookie may have expired or been removed between preparation and the write.
  // 428 precedes password calculation, creation Turnstile, report reservation and mutation.
  if (needsIdentity && response.status === 428 && payload.code === 'ANONYMOUS_ID_REQUIRED' && !identityRetried) {
    return request(path, options, challenged, true);
  }
  if (response.status === 403 && payload.code === 'PASSWORD_CHALLENGE_REQUIRED' && !challenged && options.body) {
    const { requestPasswordChallenge } = await import('./password-challenge.js');
    const passwordTurnstileToken = await requestPasswordChallenge();
    return request(path, { ...options, body: JSON.stringify({ ...JSON.parse(options.body), passwordTurnstileToken }) }, true, identityRetried);
  }
  if (!response.ok) {
    const error = new Error(payload.error || '요청을 처리하지 못했어요.');
    error.status = response.status;
    error.code = payload.code;
    error.retryAfter = Number(response.headers.get('Retry-After') || payload.retryAfter) || 0;
    throw error;
  }
  return payload;
}

export const getPublicConfig = () => request('/config');
export const listPosts = () => request('/posts');
export const getPost = id => request(`/posts/${encodeURIComponent(id)}`);
export const reportPost = id => request(`/posts/${encodeURIComponent(id)}/report`, { method: 'POST' });
export const reportComment = (postId, commentId) => request(`/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}/report`, { method: 'POST' });
export const createPost = post => request('/posts', { method: 'POST', body: JSON.stringify(post) });
export const updatePost = (id, post) => request(`/posts/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(post) });
export const deletePost = (id, password) => request(`/posts/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ password }) });
export const verifyPostPassword = (id, password) => request(`/posts/${encodeURIComponent(id)}/verify`, { method: 'POST', body: JSON.stringify({ password }) });
export const setPostResolved = (id, password, resolved) => request(`/posts/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify({ password, resolved }) });
export const addComment = (id, comment) => request(`/posts/${encodeURIComponent(id)}/comments`, { method: 'POST', body: JSON.stringify(comment) });

export const updateComment = (postId, commentId, comment) => request(`/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`, { method: 'PUT', body: JSON.stringify(comment) });
export const deleteComment = (postId, commentId, credentials) => request(`/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE', body: JSON.stringify(credentials) });
