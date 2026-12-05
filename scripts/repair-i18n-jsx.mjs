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

for (const file of walk('src')) {
  let text = readFileSync(file, 'utf8');
  const next = text
    .replace(/value=translate\((['"])([\s\S]*?)\1\)/g, 'value="$2"')
    .replace(/([A-Za-z][\w-]*)=translate\(/g, '$1={translate(');
  if (next !== text) writeFileSync(file, next);
}
console.log('repaired');
