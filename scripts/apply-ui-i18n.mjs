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

const ATTRS = new Set(['placeholder', 'title', 'aria-label', 'aria-description', 'alt']);

function escape(value, quote) {
  return value.replace(/\\/g, '\\\\').replace(new RegExp(quote, 'g'), `\\${quote}`);
}

function transform(source) {
  let changed = false;
  const stack = [];
  let armed = false;
  let out = '';
  let i = 0;

  function inFunction() {
    return stack.includes('fn') || armed;
  }

  while (i < source.length) {
    const rest = source.slice(i);
    if (rest.startsWith('//')) {
      const end = source.indexOf('\n', i);
      const next = end === -1 ? source.length : end;
      out += source.slice(i, next);
      i = next;
      continue;
    }
    if (rest.startsWith('/*')) {
      const end = source.indexOf('*/', i + 2);
      const next = end === -1 ? source.length : end + 2;
      out += source.slice(i, next);
      i = next;
      continue;
    }
    if (rest.startsWith('=>')) {
      armed = true;
      out += '=>';
      i += 2;
      continue;
    }
    if (/\bfunction\b/.test(rest.slice(0, 8)) && rest.startsWith('function')) {
      armed = true;
      out += 'function';
      i += 8;
      continue;
    }
    const ch = source[i];
    if (ch === '{') {
      stack.push(armed ? 'fn' : 'other');
      armed = false;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '}') {
      stack.pop();
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      let j = i + 1;
      let value = '';
      while (j < source.length) {
        if (source[j] === '\\') {
          value += source[j] + (source[j + 1] ?? '');
          j += 2;
          continue;
        }
        if (source[j] === ch) break;
        value += source[j];
        j += 1;
      }
      const literal = source.slice(i, j + 1);
      const before = out.slice(-30);
      const already = /translate\(\s*$/.test(before);
      const chinese = /[\u4e00-\u9fff]/.test(value);
      const next = source[j + 1];
      const isKey = next === ':';
      if (chinese && inFunction() && !already && !isKey && !value.includes('\n')) {
        const quote = ch === '`' ? '`' : '\'';
        const body = ch === '`' ? value : value.replace(/\\'/g, "'").replace(/\\"/g, '"');
        out += `translate(${quote}${escape(body, quote)}${quote})`;
        changed = true;
      } else {
        out += literal;
      }
      i = j + 1;
      if (armed && ch !== '`') armed = false;
      continue;
    }
    if (ch === '>' && inFunction()) {
      const close = source.indexOf('<', i + 1);
      if (close !== -1) {
        const inner = source.slice(i + 1, close);
        if (/^[\s\n]*[\u4e00-\u9fff][^<{]*$/.test(inner) && !inner.includes('translate(')) {
          const text = inner.trim();
          const lead = inner.match(/^\s*/)?.[0] ?? '';
          const trail = inner.match(/\s*$/)?.[0] ?? '';
          out += `>${lead}{translate(${JSON.stringify(text)})}${trail}`;
          changed = true;
          i = close;
          continue;
        }
      }
    }
    if (/[A-Za-z]/.test(ch)) {
      const word = rest.match(/^[A-Za-z][\w-]*/)?.[0] ?? ch;
      if (ATTRS.has(word) && source[i + word.length] === '=') {
        const q = source[i + word.length + 1];
        if (q === '"' || q === '\'') {
          const end = source.indexOf(q, i + word.length + 2);
          const value = source.slice(i + word.length + 2, end);
          if (/[\u4e00-\u9fff]/.test(value)) {
            out += `${word}={translate(${JSON.stringify(value)})}`;
            changed = true;
            i = end + 1;
            continue;
          }
        }
      }
      out += word;
      i += word.length;
      if (armed && word !== 'function') {
        /* keep armed until a value starts */
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  if (!changed) return source;
  if (!source.includes("from '@/i18n/translate'") && !source.includes('from "@/i18n/translate"')) {
    const importLine = "import { translate } from '@/i18n/translate';\n";
    const firstImport = out.indexOf('import ');
    out = firstImport === -1 ? importLine + out : out.slice(0, firstImport) + importLine + out.slice(firstImport);
  }
  return out;
}

let count = 0;
for (const file of walk('src')) {
  const source = readFileSync(file, 'utf8');
  if (!/[\u4e00-\u9fff]/.test(source)) continue;
  const next = transform(source);
  if (next !== source) {
    writeFileSync(file, next);
    count += 1;
  }
}
console.log('updated', count);
