// Discovers and runs every tests/*.test.ts file, printing pass/fail per file and exiting non-zero on failure.
import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const testsDir = __dirname;
const appRoot = join(testsDir, '..');
const localTsx = join(appRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
const tsxBin = existsSync(localTsx) ? localTsx : 'tsx';

const files = readdirSync(testsDir)
  .filter(f => f.endsWith('.test.ts'))
  .sort();

if (!files.length) {
  console.error('No *.test.ts files found in', testsDir);
  process.exit(1);
}

let passed = 0;
let failed = 0;

for (const file of files) {
  const rel = join('tests', file);
  const res = spawnSync(tsxBin, [rel], { cwd: appRoot, encoding: 'utf8' });
  const out = (res.stdout || '').trim();
  const err = (res.stderr || '').trim();
  if (res.status === 0) {
    passed++;
    console.log(`PASS  ${rel}${out ? ' — ' + out.replace(/\s+/g, ' ') : ''}`);
  } else {
    failed++;
    console.error(`FAIL  ${rel} (exit ${res.status ?? 'signal'})`);
    if (out) console.error(out);
    if (err) console.error(err);
  }
}

console.log(`\nTest files: ${passed} passed, ${failed} failed, ${files.length} total`);
if (failed > 0) process.exit(1);
