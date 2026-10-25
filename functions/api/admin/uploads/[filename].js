import { handleModerationRequest } from '../../../_shared/admin-moderation.js';

export function onRequest({ request, env }) {
  return handleModerationRequest(request, env);
}
