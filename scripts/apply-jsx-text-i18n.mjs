import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'i18n') continue;
      walk(child, out);
    } else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) out.push(child);
  }
  return out;
}

function wrap(inner, before, after) {
  if (!/[\u4e00-\u9fff]/.test(inner) || inner.includes('translate(')) return null;
  const text = inner.trim();
  if (!text) return null;
  const lead = inner.match(/^\s*/)?.[0] ?? '';
  const trail = inner.match(/\s*$/)?.[0] ?? '';
  return `${before}${lead}{translate(${JSON.stringify(text)})}${trail}${after}`;
}

function transform(source) {
  let next = source;
  const rules = [
    [/>([^<>{}\n]*[\u4e00-\u9fff][^<>{}\n]*)</g, (m, inner) => wrap(inner, '>', '<') ?? m],
    [/>([^<>{}\n]*[\u4e00-\u9fff][^<>{}\n]*)\{/g, (m, inner) => wrap(inner, '>', '{') ?? m],
    [/\}([^<>{}\n]*[\u4e00-\u9fff][^<>{}\n]*)</g, (m, inner) => wrap(inner, '}', '<') ?? m],
    [/\}([^<>{}\n]*[\u4e00-\u9fff][^<>{}\n]*)\{/g, (m, inner) => wrap(inner, '}', '{') ?? m],
  ];
  for (const [pattern, replacer] of rules) next = next.replace(pattern, replacer);
  if (next === source) return source;
  if (!next.includes("from '@/i18n/translate'")) {
    const at = next.indexOf('import ');
    const line = "import { translate } from '@/i18n/translate';\n";
    next = at === -1 ? line + next : next.slice(0, at) + line + next.slice(at);
  }
  return next;
}

let count = 0;
for (const file of walk('src')) {
  const source = readFileSync(file, 'utf8');
  const next = transform(source);
  if (next !== source) {
    writeFileSync(file, next);
    count += 1;
  }
}
console.log('jsx text updated', count);
