import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { useLocaleStore } from '../store/localeStore';
import { englishMessages, translate } from './translate';

const root = path.resolve(import.meta.dirname, '../..');
const partsDir = path.join(root, 'src/i18n/parts');

function loadParts(): { merged: Record<string, string>; owners: Map<string, string>; duplicates: string[] } {
  const merged: Record<string, string> = {};
  const owners = new Map<string, string>();
  const duplicates: string[] = [];
  for (const name of readdirSync(partsDir).filter(file => file.endsWith('.json')).sort()) {
    const data = JSON.parse(readFileSync(path.join(partsDir, name), 'utf8')) as Record<string, string>;
    for (const [key, value] of Object.entries(data)) {
      const previous = owners.get(key);
      if (previous) duplicates.push(`${previous} 与 ${name} 都写了「${key}」`);
      else {
        owners.set(key, name);
        merged[key] = value;
      }
    }
  }
  return { merged, owners, duplicates };
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(child);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [child] : [];
  });
}

describe('英文译文只有 src/i18n/parts 一份', () => {
  afterAll(() => {
    useLocaleStore.getState().setLanguage('zh-CN');
  });

  it('同一中文键只出现在一个 part 文件', () => {
    const { duplicates } = loadParts();
    expect(duplicates, '同一个中文键只留在 src/i18n/parts 的一个文件里。').toEqual([]);
  });

  it('translate() 返回 part 文件里的英文，没有第二份词典覆盖', () => {
    useLocaleStore.getState().setLanguage('en');
    const { merged, owners } = loadParts();
    const onlyInCode = Object.keys(englishMessages).filter(key => !owners.has(key));
    const overridden = Object.entries(merged).flatMap(([key, value]) => {
      const actual = translate(key);
      return actual === value ? [] : [`${owners.get(key)} 「${key}」文件是 ${JSON.stringify(value)}，界面是 ${JSON.stringify(actual)}`];
    });
    expect(
      { onlyInCode, overridden },
      '英文只写在 src/i18n/parts。删掉 translate.ts 里的 EXTRA。界面必须显示 part 文件里的那句英文。',
    ).toEqual({ onlyInCode: [], overridden: [] });
  });

  it('界面上的 translate() 词条都在 part 文件里', () => {
    const { owners } = loadParts();
    const missing: string[] = [];
    const call = /translate(?:Value)?\(\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
    for (const file of sourceFiles(path.join(root, 'src'))) {
      if (file.endsWith(`${path.sep}src${path.sep}i18n${path.sep}translate.ts`) || file.includes(`${path.sep}i18n${path.sep}translate.ts`)) continue;
      const text = readFileSync(file, 'utf8');
      for (const line of text.split('\n')) {
        if (/\.(?:match|exec)\(\s*\//.test(line)) continue;
        for (const match of line.matchAll(call)) {
          const key = match[2].replace(/\\(.)/g, (_, ch: string) => (ch === 'n' ? '\n' : ch));
          if (key.includes('${')) continue;
          if (!owners.has(key)) missing.push(`${path.relative(root, file)}: ${key}`);
        }
      }
    }
    expect(
      missing,
      '把缺的中文键和英文译文加进 src/i18n/parts。不要再用 scripts/missing-i18n.mjs，它只读 en-1 到 en-4。',
    ).toEqual([]);
  });

  it('不再用只读四个 part 文件的检查脚本', () => {
    expect(
      existsSync(path.join(root, 'scripts/missing-i18n.mjs')),
      '删掉 scripts/missing-i18n.mjs。词条是否齐全由本测试读取全部 src/i18n/parts。',
    ).toBe(false);
  });
});
