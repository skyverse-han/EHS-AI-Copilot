import { useLocaleStore } from '../store/localeStore';
import part1 from './parts/en-1.json';
import part2 from './parts/en-2.json';
import part3 from './parts/en-3.json';
import part4 from './parts/en-4.json';
import part5 from './parts/en-5.json';
import part6 from './parts/en-6.json';

export const englishMessages: Record<string, string> = {
  ...part1,
  ...part2,
  ...part3,
  ...part4,
  ...part5,
  ...part6,
};

interface Term {
  source: string;
  target: string;
}

function asTerms(entries: [string, string][]): Term[] {
  return entries.map(([source, target]) => ({ source, target }));
}

interface Automaton {
  next: Array<Map<string, number>>;
  fail: number[];
  outs: number[][];
}

/** 一次扫过正文就能知道哪些词条出现过，避免对每个词条各扫一遍。 */
function buildAutomaton(terms: readonly Term[]): Automaton {
  const next: Array<Map<string, number>> = [new Map()];
  const fail = [0];
  const outs: number[][] = [[]];
  terms.forEach((term, termIndex) => {
    let state = 0;
    for (let i = 0; i < term.source.length; i += 1) {
      const ch = term.source[i];
      let child = next[state].get(ch);
      if (child === undefined) {
        child = next.length;
        next[state].set(ch, child);
        next.push(new Map());
        fail.push(0);
        outs.push([]);
      }
      state = child;
    }
    outs[state].push(termIndex);
  });

  const queue: number[] = [];
  for (const child of next[0].values()) queue.push(child);
  let head = 0;
  while (head < queue.length) {
    const state = queue[head++];
    for (const [ch, child] of next[state]) {
      queue.push(child);
      let suffix = fail[state];
      while (suffix && !next[suffix].has(ch)) suffix = fail[suffix];
      const linked = next[suffix].get(ch) ?? 0;
      fail[child] = linked === child ? 0 : linked;
    }
  }
  return { next, fail, outs };
}

const displayTerms = asTerms(
  Object.entries(englishMessages)
    .filter(([key]) => key.length >= 2 && !key.includes('${') && !key.includes('\n') && /[\u4e00-\u9fff]/.test(key))
    .sort((a, b) => b[0].length - a[0].length),
);

const phrases = asTerms(
  Object.entries(englishMessages)
    .filter(([key]) => key.length >= 4 && !key.includes('${') && !key.includes('\n'))
    .sort((a, b) => b[0].length - a[0].length),
);

const phraseAutomaton = buildAutomaton(phrases);
const displayTermAutomaton = buildAutomaton(displayTerms);

interface CompiledTemplate {
  expression: RegExp;
  value: string;
  /** First literal character before ${, or '$' when the source starts with ${. */
  bucket: string;
  order: number;
  /** Starts with ${, so the match is not tied to one literal first character. */
  open: boolean;
}

const templates: CompiledTemplate[] = [];
const templatesByBucket = new Map<string, CompiledTemplate[]>();

for (const [key, value] of Object.entries(englishMessages)) {
  if (!key.includes('${')) continue;
  const pattern = key
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\$\\\{[^}]+\\\}/g, '([\\s\\S]+?)');
  const open = key.startsWith('${');
  const template: CompiledTemplate = {
    expression: new RegExp(`^${pattern}$`),
    value,
    bucket: open ? '$' : key.charAt(0),
    order: templates.length,
    open,
  };
  templates.push(template);
  const list = templatesByBucket.get(template.bucket);
  if (list) list.push(template);
  else templatesByBucket.set(template.bucket, [template]);
}

const openTemplates = templates.filter((template) => template.open);

function mergeByOrder(left: readonly CompiledTemplate[], right: readonly CompiledTemplate[]): CompiledTemplate[] {
  const merged: CompiledTemplate[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i].order < right[j].order) merged.push(left[i++]);
    else merged.push(right[j++]);
  }
  while (i < left.length) merged.push(left[i++]);
  while (j < right.length) merged.push(right[j++]);
  return merged;
}

// Open templates live in the '$' bucket. A literal prefix still has to share
// the original order with them, because those patterns can match any head.
const templatesForHead = new Map<string, CompiledTemplate[]>();
for (const [bucket, bucketTemplates] of templatesByBucket) {
  templatesForHead.set(bucket, bucket === '$' ? bucketTemplates : mergeByOrder(bucketTemplates, openTemplates));
}

function applyTemplate(text: string): string | undefined {
  const list = templatesForHead.get(text.charAt(0)) ?? openTemplates;
  for (const template of list) {
    const match = text.match(template.expression);
    if (!match) continue;
    let index = 1;
    return template.value.replace(/\$\{[^}]+\}/g, () => match[index++] ?? '');
  }
  return undefined;
}

function findTermMatches(text: string, terms: readonly Term[], automaton: Automaton, fromIndex: number): Array<{ start: number; end: number; index: number }> {
  const matches: Array<{ start: number; end: number; index: number }> = [];
  let state = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    while (state && !automaton.next[state].has(ch)) state = automaton.fail[state];
    state = automaton.next[state].get(ch) ?? 0;
    let outState = state;
    while (outState) {
      const found = automaton.outs[outState];
      for (let k = 0; k < found.length; k += 1) {
        const index = found[k];
        if (index < fromIndex) continue;
        const length = terms[index].source.length;
        matches.push({ start: i - length + 1, end: i + 1, index });
      }
      outState = automaton.fail[outState];
    }
  }
  return matches;
}

function introducesLaterTerm(terms: readonly Term[], automaton: Automaton): boolean[] {
  return terms.map((term, index) => findTermMatches(term.target, terms, automaton, index + 1).length > 0);
}

const phraseIntroducesLater = introducesLaterTerm(phrases, phraseAutomaton);
const displayIntroducesLater = introducesLaterTerm(displayTerms, displayTermAutomaton);

/**
 * 一次扫完全部词条。长词优先，互不重叠的命中按原文字位置替换。
 * 只有译文里又出现了更靠后的词条时才再扫一轮，结果与逐条 split/join 相同。
 */
function replaceTerms(text: string, terms: readonly Term[], automaton: Automaton, introduced: readonly boolean[]): string {
  let translated = text;
  for (let pass = 0; pass < terms.length; pass += 1) {
    const matches = findTermMatches(translated, terms, automaton, 0);
    if (matches.length === 0) return translated;
    matches.sort((left, right) => left.index - right.index || left.start - right.start);
    const chosen: Array<{ start: number; end: number; index: number }> = [];
    for (const match of matches) {
      if (chosen.some(span => match.start < span.end && span.start < match.end)) continue;
      chosen.push(match);
    }
    chosen.sort((left, right) => left.start - right.start);
    let output = '';
    let cursor = 0;
    let again = false;
    for (const match of chosen) {
      output += translated.slice(cursor, match.start);
      output += terms[match.index].target;
      cursor = match.end;
      if (introduced[match.index]) again = true;
    }
    output += translated.slice(cursor);
    if (!again || output === translated) return output;
    translated = output;
  }
  return translated;
}

/** Translate a user-visible string. Unknown text, including stored company data, is returned unchanged. */
export function translate(text: string): string {
  if (!text || useLocaleStore.getState().language !== 'en') return text;
  if (Object.prototype.hasOwnProperty.call(englishMessages, text)) return englishMessages[text];
  const templated = applyTemplate(text);
  if (templated !== undefined) return templated;
  return replaceTerms(text, phrases, phraseAutomaton, phraseIntroducesLater);
}

/** Translate stored labels and short field values, including known terms inside a longer name. */
export function translateValue(text: string): string {
  if (!text || useLocaleStore.getState().language !== 'en') return text;
  let output = translate(text);
  if (output === text) output = replaceTerms(output, displayTerms, displayTermAutomaton, displayIntroducesLater);
  return output.replace(/([A-Za-z])(\d)/g, '$1 $2');
}

export function chapterLabel(index: number, title?: string): string {
  const number = index + 1;
  if (useLocaleStore.getState().language === 'en') {
    return title ? `Chapter ${number}: ${title}` : `Chapter ${number}`;
  }
  return title ? `第${number}章: ${title}` : `第${number}章`;
}
