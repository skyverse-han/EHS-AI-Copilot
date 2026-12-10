import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');

const rewriteScripts = [
  'scripts/apply-ui-i18n.mjs',
  'scripts/apply-jsx-text-i18n.mjs',
  'scripts/wrap-plain-chinese.mjs',
  'scripts/repair-i18n-close.mjs',
  'scripts/repair-i18n-jsx.mjs',
];

function sourceFiles(dir: string): string[] {
  const full = path.join(root, dir);
  return readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(child);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [child] : [];
  });
}

describe('界面文案不能靠改写脚本塞进代码', () => {
  it('仓库里不再留着会改写 tsx 的国际化脚本', () => {
    const present = rewriteScripts.filter(file => existsSync(path.join(root, file)));
    expect(
      present,
      '删掉这些脚本。界面上的整句直接写 translate()，不要再用脚本扫描源码替换。',
    ).toEqual([]);
  });

  it('正则字面量里没有 translate() 调用', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles('src')) {
      const lines = readFileSync(path.join(root, file), 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (/\.(?:match|exec|test|replace)\(\s*\/[^/\n]*translate\(/.test(line) || /new RegExp\([^)\n]*translate\(/.test(line)) {
          offenders.push(`${file}:${index + 1}`);
        }
      });
    }
    expect(
      offenders,
      'translate() 只包住给用户看的整句。解析用的正则保持原文，例如 /(\\d{4})年(\\d{1,2})月(\\d{1,2})日/。',
    ).toEqual([]);
  });

  it('translate() 的参数用真实换行，不写反斜杠 n', () => {
    const offenders: string[] = [];
    const call = /translate(?:Value)?\(\s*(['"])([\s\S]*?)\1/g;
    for (const file of sourceFiles('src')) {
      const text = readFileSync(path.join(root, file), 'utf8');
      for (const match of text.matchAll(call)) {
        if (match[2].includes('\\\\n')) offenders.push(`${file}: ${match[2].slice(0, 48)}`);
      }
    }
    expect(
      offenders,
      '换行在源码里只写一个反斜杠加 n。两个反斜杠会让输入框显示反斜杠。',
    ).toEqual([]);
  });
});
