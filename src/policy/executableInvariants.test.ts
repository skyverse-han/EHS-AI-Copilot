import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');

function sourceFiles(dir: string): string[] {
  const full = path.join(root, dir);
  return readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(child);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [child] : [];
  });
}

describe('可执行约束', () => {
  it('业务界面和 store 不调用已弃用的作业票审批桥', () => {
    const offenders: string[] = [];
    for (const dir of ['src/components', 'src/store', 'src/hooks', 'src/renderer']) {
      for (const file of sourceFiles(dir)) {
        const text = readFileSync(path.join(root, file), 'utf8');
        if (/\b(submitWorkPermit|approveWorkPermit|rejectWorkPermit)\s*\(/.test(text)) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('主进程打包把原生依赖留在 external', () => {
    const config = readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
    const block = config.slice(config.indexOf('external: ['), config.indexOf('],', config.indexOf('external: [')));
    for (const name of ['better-sqlite3', 'onnxruntime-node', 'electron-log', 'fs-extra', 'archiver', 'extract-zip', 'exceljs']) {
      expect(block, name).toContain(`'${name}'`);
    }
    expect(statSync(path.join(root, 'vite.config.ts')).isFile()).toBe(true);
  });

  it('根说明不再承载过时架构或可执行规则', () => {
    expect(existsSync(path.join(root, 'CLAUDE.md'))).toBe(false);
    expect(existsSync(path.join(root, 'src/contracts/document-import-states.md'))).toBe(false);
    const agents = readFileSync(path.join(root, 'AGENTS.md'));
    expect(agents.byteLength).toBeLessThan(400);
    const text = agents.toString('utf8');
    expect(text).not.toMatch(/Electron 28|VaultSetup|六个表|6 tables/);
    expect(text).toContain('界面文案用简体中文');
    expect(text).toContain('src/i18n/dictionaryIntegrity.test.ts');
  });
});
