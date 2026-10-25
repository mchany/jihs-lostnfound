const encoder = new TextEncoder();
export const ADMIN_PASSWORD_ITERATIONS = 100_000;

function hex(bytes) {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('');
}
function bytes(value) {
  return Uint8Array.from(value.match(/../g), part => Number.parseInt(part, 16));
}
export function validAdminPassword(password) {
  return typeof password === 'string' && password.length <= 128 && [...password].length >= 12
    && encoder.encode(password).length <= 512 && !/[\u0000-\u001f\u007f]/.test(password);
}
export function adminPasswordPepper(env) {
  const pepper = env.ADMIN_PASSWORD_PEPPER;
  if (typeof pepper !== 'string' || pepper.length < 32) return null;
  for (const name of Object.keys(env)) {
    if (!/^ADMIN_(?:SESSION_SECRET|TOKEN(?:_[A-Z][A-Z0-9]{2,31})?|TOTP_SECRET(?:_[A-Z][A-Z0-9]{2,31})?)$/.test(name)) continue;
    const value = env[name];
    if (typeof value === 'string' && (value === pepper || (name.startsWith('ADMIN_TOTP_SECRET')
      && value.toUpperCase().replace(/=+$/, '') === pepper.toUpperCase().replace(/=+$/, '')))) return null;
  }
  return pepper;
}
async function derive(password, salt, pepper) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  // Stay within Workers' production PBKDF2 cap. A separate server-only pepper
  // protects the derived password verifier if only the D1 database is exposed.
  const derived = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256',
    iterations: ADMIN_PASSWORD_ITERATIONS, salt }, material, 256);
  const key = await crypto.subtle.importKey('raw', encoder.encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, derived);
}
export async function hashAdminPassword(password, pepper) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: hex(salt), hash: hex(await derive(password, salt, pepper)), iterations: ADMIN_PASSWORD_ITERATIONS };
}
export async function verifyAdminPassword(password, row, pepper) {
  const validRecord = row && /^[a-f0-9]{32}$/.test(row.password_salt)
    && /^[a-f0-9]{64}$/.test(row.password_hash) && row.password_iterations === ADMIN_PASSWORD_ITERATIONS;
  const salt = validRecord ? bytes(row.password_salt) : new Uint8Array(16);
  const expected = validRecord ? bytes(row.password_hash) : new Uint8Array(32);
  const input = validAdminPassword(password) ? password : 'invalid-password-input';
  const actual = await derive(input, salt, pepper);
  const equal = crypto.subtle.timingSafeEqual(actual, expected);
  return Boolean(validRecord && validAdminPassword(password) && equal);
}
