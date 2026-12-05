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

const pure = /^(\s*)([\u4e00-\u9fffA-Za-z0-9 ，。：:（）()+\-·…！?、/]{2,80})(\s*)$/;
let count = 0;
for (const file of walk('src/components')) {
  const lines = readFileSync(file, 'utf8').split(/\n/);
  let changed = false;
  const next = lines.map(line => {
    const match = line.match(pure);
    if (!match || !/[\u4e00-\u9fff]/.test(match[2])) return line;
    if (line.includes('translate(') || line.includes('//') || line.includes('import ')) return line;
    changed = true;
    count += 1;
    return `${match[1]}{translate(${JSON.stringify(match[2])})}${match[3]}`;
  });
  if (!changed) continue;
  let text = next.join('\n');
  if (!text.includes("from '@/i18n/translate'")) {
    const at = text.indexOf('import ');
    const row = "import { translate } from '@/i18n/translate';\n";
    text = at === -1 ? row + text : text.slice(0, at) + row + text.slice(at);
  }
  writeFileSync(file, text);
}
console.log('wrapped', count);
