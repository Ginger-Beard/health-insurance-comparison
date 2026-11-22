// Builds a second copy of the site with a base path (/demo) into .next-demo/, so the base-path
// tests can check the app under a sub-path without touching .next/ or out/.
import { rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

rmSync('.next-demo', { recursive: true, force: true });
const r = spawnSync('npx', ['next', 'build'], {
  stdio: 'inherit',
  env: { ...process.env, NEXT_DIST_DIR: '.next-demo', NEXT_PUBLIC_BASE_PATH: '/demo' },
});
process.exit(r.status ?? 1);
