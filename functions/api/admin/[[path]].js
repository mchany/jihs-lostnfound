import { handleAdminRequest } from '../../_shared/admin.js';

export function onRequest(context) {
  return handleAdminRequest(context.request, context.env);
}
