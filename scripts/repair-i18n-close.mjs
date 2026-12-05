import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(child, out);
    else if (entry.name.endsWith('.tsx')) out.push(child);
  }
  return out;
}

for (const file of walk('src')) {
  const text = readFileSync(file, 'utf8');
  const next = text.replace(/=\{translate\((['"])([\s\S]*?)\1\)(?!\})/g, '={translate($1$2$1)}');
  if (next !== text) writeFileSync(file, next);
}
console.log('closed');
