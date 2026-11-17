// End-to-end checks against the same scanner image as the security workflow.
// All credentials below are synthetic or public test vectors; no provider calls.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const image = 'ghcr.io/betterleaks/betterleaks:v2.0.0-rc.4';
const root = resolve(import.meta.dirname, '..');
const temporary = mkdtempSync(join(tmpdir(), 'betterleaks-boundaries-'));
const vector = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const cases = [
  ['tests/public-api.test.mjs', 'test-password', 'generic-password', true],
  ['tests/admin-moderation.test.mjs', 'wrong', 'generic-password', true],
  ['tests/admin-accounts.test.mjs', 'unit-test-password-phrase', 'generic-password', true],
  ['tests/admin-auth-ui.test.mjs', 'ui-test-password-phrase', 'generic-password', true],
  ['tests/admin-accounts.test.mjs', 'wrong-password-phrase', 'generic-password', true],
  ['functions/_shared/admin-password.js', 'invalid-password-input', 'generic-password', true],
  ['tests/admin.test.mjs', vector, 'generic-api-key', true],
  // Same file with a new value must still be detected.
  ['tests/public-api.test.mjs', randomBytes(24).toString('hex'), 'generic-password', false],
  ['tests/admin.test.mjs', randomBytes(24).toString('hex'), 'generic-api-key', false],
  // Existing value at a different path or under a different rule stays visible.
  ['server/credentials.js', 'test-password', 'generic-password', false],
  ['tests/new-secret.test.mjs', 'test-password', 'generic-password', false],
  ['nested/tests/public-api.test.mjs', 'test-password', 'generic-password', false],
  ['tests/admin.test.mjs', vector, 'generic-password', false],
  ['server/totp.js', vector, 'generic-api-key', false],
];

function fixtureLine(value, rule) {
  return rule === 'generic-api-key'
    ? `const RFC_SECRET = '${value}';`
    : `const credentials = { username: 'operator', password: '${value}' };`;
}

function scan(configured) {
  const result = spawnSync('docker', [
    'run', '--rm', '--network', 'none',
    '--mount', `type=bind,source=${temporary},target=/fixtures,readonly`,
    '--mount', `type=bind,source=${root},target=/policy,readonly`,
    '--workdir', '/fixtures', image, 'fs', '.', '--redact', '--output', '-',
    ...(configured ? ['--config', '/policy/.betterleaks.toml'] : []),
  ], { encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.ok([0, 1].includes(result.status), result.stderr);
  const report = JSON.parse(result.stdout);
  assert.ok(Array.isArray(report.findings), 'Scanner must return a complete JSON report');
  return report.findings;
}

try {
  const files = new Map();
  for (const [path, value, rule] of cases) {
    files.set(path, [...(files.get(path) || []), fixtureLine(value, rule)]);
  }
  for (const [path, lines] of files) {
    const target = join(temporary, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, lines.join('\n') + '\n');
  }
  const baseline = scan(false);
  const filtered = scan(true);
  for (const [path, value, rule, allowed] of cases) {
    // Identify by source line so two values in one file cannot hide each other.
    const sourceLine = files.get(path).indexOf(fixtureLine(value, rule)) + 1;
    const matches = finding => finding.rule_id === rule
      && finding.location.path.replace(/^\.\//, '') === path
      && finding.location.start_line === sourceLine;
    assert.ok(baseline.some(matches), `Default rules must detect ${rule} at ${path}:${sourceLine}`);
    assert.equal(filtered.some(matches), !allowed, `Exception boundary failed at ${path}:${sourceLine}`);
  }
  assert.equal(filtered.length, cases.filter(entry => !entry[3]).length);
  console.log(`Verified ${cases.length} exception boundaries against default and configured scans.`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
