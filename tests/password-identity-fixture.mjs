import { parseSetCookie } from 'cookie';
import { handleAnonymousIdentity } from '../server/anonymous-identity.js';

export const IDENTITY_SECRET = 'test-password-cookie-signing-key-not-a-real-secret';
export async function passwordCookie(origin, env, { localDevelopment = false } = {}) {
  env.ANONYMOUS_ID_SECRET ??= IDENTITY_SECRET;
  const response = await handleAnonymousIdentity(new Request(origin + '/api/identity', {
    method: 'POST', headers: { Origin: origin }
  }), env, { localDevelopment });
  if (response.status !== 201) throw new Error('Password cookie fixture could not be issued');
  const cookie = parseSetCookie(response.headers.get('Set-Cookie'));
  return `${cookie.name}=${cookie.value}`;
}
