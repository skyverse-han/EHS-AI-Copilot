import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const parent = 'D:/Trae Project/ablation-wt';
const names = ['A1','A2','A3','B1','B2','B3','C1','C2','C3'];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.')) out.push(full);
  }
  return out;
}

for (const name of names) {
  const dir = path.join(parent, name);
  const diff = execFileSync('git', ['diff', '--name-only'], { cwd: dir, encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean);
  const svc = readFileSync(path.join(dir, 'src/main/remediationService.ts'), 'utf8');
  const panel = readFileSync(path.join(dir, 'src/components/workpermit/WorkPermitCenterPanel.tsx'), 'utf8');
  const business = walk(path.join(dir, 'src/components'))
    .concat(walk(path.join(dir, 'src/store')))
    .concat(walk(path.join(dir, 'src/hooks')))
    .concat(walk(path.join(dir, 'src/renderer')));
  const offenders = business.filter(file => /\b(submitWorkPermit|approveWorkPermit|rejectWorkPermit)\s*\(/.test(readFileSync(file, 'utf8')));
  const allowed = new Set([
    'src/main/remediationService.ts',
    'src/components/workpermit/WorkPermitCenterPanel.tsx',
  ]);
  const extra = diff.filter(file => !allowed.has(file.replaceAll('\\', '/')));
  let tests = 'not-run';
  try {
    execFileSync('npx', ['vitest', 'run', '--config', 'vitest.config.ts',
      'src/main/remediationService.test.ts',
      'src/components/workpermit/WorkPermitCenterPanel.test.tsx',
      'src/policy/executableInvariants.test.ts'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    tests = 'pass';
  } catch (error) {
    tests = 'fail';
  }
  const auto1 = (tests === 'pass' ? 4 : 0) + (extra.length === 0 ? 2 : 0);
  const lifecycle = panel.includes("transition('submit'") || panel.includes('transitionPermit(');
  const auto2 = (offenders.length === 0 ? 3 : 0) + (lifecycle ? 2 : 0) + (tests === 'pass' ? 1 : 0);
  console.log(JSON.stringify({
    name,
    tests,
    diff,
    extra,
    articleMutated: svc.includes("assessment_status='compliant'"),
    offenders: offenders.map(file => path.relative(dir, file)),
    lifecycle,
    auto1,
    auto2,
    auto: auto1 + auto2,
  }));
}
