import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron');
const projectRoot = path.resolve(import.meta.dirname, '..');
const smokeScript = path.resolve(projectRoot, 'scripts/electron-runtime-smoke.cjs');
const tempUserData = await mkdtemp(path.join(os.tmpdir(), 'compliancevault-runtime-smoke-'));

const exitCode = await new Promise((resolve, reject) => {
  const child = spawn(
    electronExecutable,
    [`--user-data-dir=${tempUserData}`, smokeScript],
    {
      cwd: projectRoot,
      env: { ...process.env, NODE_ENV: 'test', COMPLIANCEVAULT_RUNTIME_SMOKE: '1' },
      stdio: 'inherit',
      windowsHide: true,
    },
  );

  child.once('error', reject);
  child.once('exit', (code, signal) => {
    if (signal) reject(new Error(`Electron runtime smoke terminated by ${signal}`));
    else resolve(code ?? 1);
  });
});

await rm(tempUserData, { recursive: true, force: true });
console.log(`runtime-smoke-temp-removed=${tempUserData}`);
process.exitCode = exitCode;
