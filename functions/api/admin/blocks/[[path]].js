import { handleModerationRequest } from '../../../_shared/admin-moderation.js';

export function onRequest(context) {
  return handleModerationRequest(context.request, context.env);
}
