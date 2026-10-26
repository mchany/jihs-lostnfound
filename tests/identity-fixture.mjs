import { copyFile, cp, mkdir } from 'node:fs/promises';
import path from 'node:path';

// Isolated HTTP-server tests need the same runtime dependency as the real app.
export async function copyIdentitySupport(root) {
  await mkdir(path.join(root, 'server'), { recursive: true });
  await copyFile(new URL('../server/anonymous-identity.js', import.meta.url), path.join(root, 'server/anonymous-identity.js'));
  await copyFile(new URL('../server/report-limits.js', import.meta.url), path.join(root, 'server/report-limits.js'));
  await cp(new URL('../node_modules/cookie/', import.meta.url), path.join(root, 'node_modules/cookie'), { recursive: true });
}
