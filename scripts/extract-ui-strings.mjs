import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(child, out);
    else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) out.push(child);
  }
  return out;
}

const found = new Set();
const literal = /(['"`])((?:\\.|(?!\1).)*?)\1/g;
for (const file of walk('src')) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(literal)) {
    const value = match[2];
    if (!/[\u4e00-\u9fff]/.test(value)) continue;
    if (value.includes('\n') || value.length > 120) continue;
    if (value.startsWith('[') || value.includes('console')) continue;
    found.add(value);
  }
}
const list = [...found].sort((a, b) => a.localeCompare(b, 'zh'));
writeFileSync('scripts/ui-strings.json', JSON.stringify(list, null, 2), 'utf8');
console.log(list.length);
