import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import part1 from '../src/i18n/parts/en-1.json' with { type: 'json' };
import part2 from '../src/i18n/parts/en-2.json' with { type: 'json' };
import part3 from '../src/i18n/parts/en-3.json' with { type: 'json' };
import part4 from '../src/i18n/parts/en-4.json' with { type: 'json' };

const en = { ...part1, ...part2, ...part3, ...part4 };
function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(child, out);
    else if (/\.tsx?$/.test(entry.name) && !entry.name.includes('.test.')) out.push(child);
  }
  return out;
}
const missing = new Set();
const re = /translate\(\s*(['"`])([\s\S]*?)\1\s*\)/g;
for (const file of walk('src')) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(re)) {
    const key = match[2];
    if (key.includes('${')) continue;
    if (!Object.prototype.hasOwnProperty.call(en, key)) missing.add(key);
  }
}
const clean = [...missing].filter(key => /[\u4e00-\u9fff]/.test(key) && key.length <= 120 && !key.includes('\\d') && !key.startsWith(')'));
writeFileSync('scripts/missing-ui.json', JSON.stringify(clean, null, 2));
console.log('count', clean.length);
