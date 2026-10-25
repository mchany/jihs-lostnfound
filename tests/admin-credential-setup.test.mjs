import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { additionalAdminNames } from '../scripts/lib/admin-credential-policy.mjs';

test('additional administrator names never replace the existing administrator or session secret', () => {
  const original = ['ADMIN_TOKEN', 'ADMIN_TOTP_SECRET', 'ADMIN_SESSION_SECRET'];
  const first = additionalAdminNames('teacher01');
  const second = additionalAdminNames('teacher02');
  assert.notEqual(first.tokenName, second.tokenName);
  assert.notEqual(first.totpName, second.totpName);
  for (const names of [first, second]) {
    assert.ok(!original.includes(names.tokenName) && !original.includes(names.totpName));
    assert.ok(Object.isFrozen(names));
    assert.ok(!('sessionSecretName' in names));
  }
  assert.throws(() => additionalAdminNames('admin'), /예약/);
});

test('administrator IDs reject ambiguous normalization, injection and out-of-range values', () => {
  for (const id of [undefined, null, '', 'ab', '1teacher', 'Teacher01', 'teacher_01', 'teacher-01',
    'teacher01 ', ' teacher01', 'teacher\n01', 'teacher/01', 'teacher\u001b01', '관리자', 'a'.repeat(33)]) {
    assert.throws(() => additionalAdminNames(id));
  }
  const ids = ['abc', 'teacher01', 'teacher02', 'a'.repeat(32)];
  assert.equal(new Set(ids.map(id => additionalAdminNames(id).tokenName)).size, ids.length);
});

test('operator-only script is inspected without importing or executing its generation code', () => {
  const source = fs.readFileSync(new URL('../scripts/admin-credentials-setup.mjs', import.meta.url), 'utf8');
  const guard = source.indexOf('if (!stdin.isTTY || !stdout.isTTY)');
  const confirmation = source.indexOf('confirmation !== names.adminId');
  const generation = source.indexOf('const tokenBytes = crypto.getRandomValues');
  assert.ok(guard >= 0 && confirmation > guard && generation > confirmation);
  assert.ok(source.includes('historySize: 0'));
  assert.ok(source.includes('muted = true;') && source.includes('code = await rl.question'));
  assert.ok(source.includes('await verifyTotp('));
  assert.ok(!/process\.env|writeFile|appendFile|child_process|fetch\(|generateURI|console\.log/.test(source));
  assert.ok(!fs.existsSync(new URL('../public/scripts/admin-credentials-setup.mjs', import.meta.url)));
});
