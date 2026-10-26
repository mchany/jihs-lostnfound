import { handleAnonymousIdentity } from '../../server/anonymous-identity.js';

export function onRequest({ request, env }) {
  return handleAnonymousIdentity(request, env);
}
