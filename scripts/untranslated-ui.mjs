import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(child, out);
    else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) out.push(child);
  }
  return out;
}

const hits = [];
for (const file of walk('src')) {
  const lines = readFileSync(file, 'utf8').split(/\n/);
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!/[\u4e00-\u9fff]/.test(trimmed)) return;
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
    if (trimmed.includes('translate(') || trimmed.includes('translateValue(')) return;
    hits.push(`${path.relative('src', file).replaceAll('\\', '/')}:${index + 1}: ${trimmed.slice(0, 160)}`);
  });
}
console.log(hits.join('\n'));
console.log('---', hits.length);
