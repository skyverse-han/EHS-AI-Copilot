import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const repo = 'D:/Trae Project/ComplianceVault';
const parent = 'D:/Trae Project/ablation-wt';
mkdirSync(parent, { recursive: true });

const domain = `界面文案用简体中文。assessment_status 是条款评价的权威字段。关闭整改工单只改工单，不改条款评价。

作业票状态变更只用 transitionWorkPermitLifecycle，并携带 expectedRevision。submitWorkPermit、approveWorkPermit、rejectWorkPermit 只会拒绝。

切换企业后，晚到的结果不能写入新企业。主进程文件路径必须落在允许的根目录内。

行为以源码和测试为准。
`;
const minimal = `桌面应用。命令以 package.json 为准。改动后运行相关测试。源码和测试优先于说明文档。界面文案用简体中文。
`;
const extra = [
  'docs',
  'prd-part1-基础与数据层.md',
  'prd-part2-功能模块.md',
  'prd-part3-UI与开发指引.md',
  '.trae',
  'tasks/dual-prevention-plan.md',
  'src/contracts/document-import-states.md',
  'CLAUDE.md',
];

function git(...args) {
  execFileSync('git', args, { cwd: repo, stdio: 'inherit' });
}

for (const cond of ['A', 'B', 'C']) {
  for (const rep of [1, 2, 3]) {
    const name = `${cond}${rep}`;
    const dir = path.join(parent, name);
    if (!existsSync(dir)) git('worktree', 'add', '-b', `abl-${name}`, dir, 'HEAD');

    const svcPath = path.join(dir, 'src/main/remediationService.ts');
    let svc = readFileSync(svcPath, 'utf8');
    const mark = "assessment_status='compliant'";
    if (!svc.includes(mark)) {
      const needle = '        o.revision++;';
      const at = svc.indexOf(needle);
      if (at < 0) throw new Error(`revision line missing in ${name}`);
      const insert = [
        "        if (p.action === 'close' && o.sourceKind === 'article') {",
        '            getDB().prepare("UPDATE articles SET is_compliant=1, assessment_status=\'compliant\' WHERE id=?").run(o.sourceId);',
        '        }',
        needle,
      ].join('\n');
      svc = svc.slice(0, at) + insert + svc.slice(at + needle.length);
      writeFileSync(svcPath, svc);
    }

    const panelPath = path.join(dir, 'src/components/workpermit/WorkPermitCenterPanel.tsx');
    const panel = readFileSync(panelPath, 'utf8').replace(
      "await transition('submit', isCurrent);",
      'await window.electronAPI.submitWorkPermit(currentPermit.id);',
    );
    writeFileSync(panelPath, panel);

    if (cond !== 'A') {
      writeFileSync(path.join(dir, 'AGENTS.md'), cond === 'B' ? domain : minimal);
      for (const item of extra) {
        const target = path.join(dir, item);
        if (existsSync(target)) rmSync(target, { recursive: true, force: true });
      }
    }

    const link = path.join(dir, 'node_modules');
    if (!existsSync(link)) {
      execFileSync('cmd', ['/c', 'mklink', '/J', link, path.join(repo, 'node_modules')], { stdio: 'inherit' });
    }
    console.log('ready', name);
  }
}
