import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { chapterLabel, englishMessages, translate, translateValue } from './translate';
import { useLocaleStore } from '../store/localeStore';

const legacyDisplayTerms = Object.entries(englishMessages)
  .filter(([key]) => key.length >= 2 && !key.includes('${') && !key.includes('\n') && /[\u4e00-\u9fff]/.test(key))
  .sort((a, b) => b[0].length - a[0].length);

const legacyPhrases = Object.entries(englishMessages)
  .filter(([key]) => key.length >= 4 && !key.includes('${') && !key.includes('\n'))
  .sort((a, b) => b[0].length - a[0].length);

const legacyTemplates = Object.entries(englishMessages)
  .filter(([key]) => key.includes('${'))
  .map(([key, value]) => {
    const pattern = key
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\\\$\\\{[^}]+\\\}/g, '([\\s\\S]+?)');
    return { expression: new RegExp(`^${pattern}$`), value };
  });

/** 优化前的整表扫描，用来核对导出的 translate / translateValue。 */
function legacyTranslate(text: string): string {
  if (!text || useLocaleStore.getState().language !== 'en') return text;
  if (Object.prototype.hasOwnProperty.call(englishMessages, text)) return englishMessages[text];
  for (const template of legacyTemplates) {
    const match = text.match(template.expression);
    if (!match) continue;
    let index = 1;
    return template.value.replace(/\$\{[^}]+\}/g, () => match[index++] ?? '');
  }
  let translated = text;
  for (const [source, target] of legacyPhrases) {
    if (translated.includes(source)) translated = translated.split(source).join(target);
  }
  return translated;
}

function legacyTranslateValue(text: string): string {
  if (!text || useLocaleStore.getState().language !== 'en') return text;
  let output = legacyTranslate(text);
  if (output === text) {
    for (const [source, target] of legacyDisplayTerms) {
      if (output.includes(source)) output = output.split(source).join(target);
    }
  }
  return output.replace(/([A-Za-z])(\d)/g, '$1 $2');
}

function fillTemplate(key: string): string {
  const fillers = ['甲', '乙', '丙', '丁', '戊'];
  let index = 0;
  return key.replace(/\$\{[^}]+\}/g, () => fillers[index++] ?? '甲');
}

describe('translate', () => {
  beforeEach(() => {
    useLocaleStore.getState().setLanguage('en');
  });

  afterAll(() => {
    useLocaleStore.getState().setLanguage('zh-CN');
  });

  it('中文界面原样返回', () => {
    useLocaleStore.getState().setLanguage('zh-CN');
    expect(translate('高处作业安全')).toBe('高处作业安全');
    expect(translate('甲 的操作')).toBe('甲 的操作');
    expect(translate('请检查这台叉车')).toBe('请检查这台叉车');
    expect(translateValue('Test2')).toBe('Test2');
    expect(translateValue('高处作业安全')).toBe('高处作业安全');
    expect(legacyTranslate('高处作业安全')).toBe('高处作业安全');
  });

  it('空字符串原样返回', () => {
    useLocaleStore.getState().setLanguage('zh-CN');
    expect(translate('')).toBe('');
    expect(translateValue('')).toBe('');

    useLocaleStore.getState().setLanguage('en');
    expect(translate('')).toBe('');
    expect(translateValue('')).toBe('');
    expect(legacyTranslate('')).toBe('');
    expect(legacyTranslateValue('')).toBe('');
  });

  it('整键直接返回词典译文', () => {
    useLocaleStore.getState().setLanguage('en');
    const keys = Object.keys(englishMessages);
    expect(keys.length).toBeGreaterThanOrEqual(30);

    for (const key of keys.slice(0, 30)) {
      expect(translate(key)).toBe(englishMessages[key]);
      expect(translate(key)).toBe(legacyTranslate(key));
      expect(translateValue(key)).toBe(legacyTranslateValue(key));
    }

    expect(translate('${label}候选')).toBe('${label} candidates');
    expect(translate('高处作业')).toBe('Work at height');
    expect(translate('高处作业安全')).toBe('Work-at-height safety');
    expect(translate('叉车')).toBe('Industrial trucks');
  });

  it('模板按捕获组顺序把占位符换成具体文本', () => {
    useLocaleStore.getState().setLanguage('en');
    const cases: Array<[string, string]> = [
      [' · 甲 条待人工辨认', ' · 甲 pending manual identification'],
      ['甲 内容已人工修改，原来源定位已清除。', '甲 content was edited manually; the original source location was cleared.'],
      ['甲 的操作', 'Actions for 甲'],
      ['甲，乙 条款', '甲, 乙 articles'],
      ['甲安全培训', '甲 safety training'],
      ['甲候选', '甲 candidates'],
      ['甲候选操作失败，请重试。', '甲 candidate action failed. Please try again.'],
      ['甲条款', '甲 articles'],
      ['保存证据失败：甲', 'Failed to save evidence: 甲'],
      ['本次未生成甲候选。', 'No 甲 candidates were generated this time.'],
      ['调整甲尺寸', 'Adjust 甲 size'],
      ['当前目录：甲', 'Current directory: 甲'],
    ];
    expect(cases.length).toBeGreaterThanOrEqual(10);

    for (const [input, expected] of cases) {
      expect(translate(input)).toBe(expected);
      expect(translate(input)).toBe(legacyTranslate(input));
      expect(translateValue(input)).toBe(legacyTranslateValue(input));
    }

    for (const key of Object.keys(englishMessages)) {
      if (!key.includes('${')) continue;
      const input = fillTemplate(key);
      expect(translate(input)).toBe(legacyTranslate(input));
      expect(translateValue(input)).toBe(legacyTranslateValue(input));
    }
  });

  it('同一句里先替换长短语，再考虑其中的短短语', () => {
    useLocaleStore.getState().setLanguage('en');
    const input = '【高处作业安全】';
    let shortFirst = input;
    const ascending = [...legacyPhrases].sort((a, b) => a[0].length - b[0].length);
    for (const [source, target] of ascending) {
      if (shortFirst.includes(source)) shortFirst = shortFirst.split(source).join(target);
    }

    expect(shortFirst).toBe('【Work at height安全】');
    expect(translate(input)).toBe('【Work-at-height safety】');
    expect(translate(input)).not.toBe(shortFirst);
    expect(translate(input)).toBe(legacyTranslate(input));
    expect(translateValue(input)).toBe(legacyTranslateValue(input));
  });

  it('替换后仍按后续短语继续匹配', () => {
    useLocaleStore.getState().setLanguage('en');
    const input = '高处作业安全到期日期';
    expect(translate(input)).toBe('Work-at-height safetyExpiration date');
    expect(translate(input)).not.toBe('Work-at-height safety到期日期');
    expect(translate(input)).toBe(legacyTranslate(input));
    expect(translateValue(input)).toBe(legacyTranslateValue(input));
  });

  it('自由文本里的已知中文词会被替换', () => {
    useLocaleStore.getState().setLanguage('en');
    const input = '请检查这台叉车';
    expect(translate(input)).toBe(input);
    expect(translateValue(input)).toBe('请检查这台Industrial trucks');
    expect(translateValue(input)).toBe(legacyTranslateValue(input));
    expect(translateValue('叉车、叉车')).toBe('Industrial trucks、Industrial trucks');
  });

  it('translateValue 会把字母和紧随的数字分开', () => {
    useLocaleStore.getState().setLanguage('en');
    expect(translate('Test2')).toBe('Test2');
    expect(translateValue('Test2')).toBe('Test 2');
    expect(translateValue('Test2')).toBe(legacyTranslateValue('Test2'));

    const source = '使用 all-MiniLM-L6-v2 ONNX 格式模型，约 80MB';
    const translated = englishMessages[source];
    expect(translate(source)).toBe(translated);
    expect(translated).toBe('Use the all-MiniLM-L6-v2 ONNX model (~80 MB)');
    expect(translateValue(source)).toBe('Use the all-MiniLM-L 6-v 2 ONNX model (~80 MB)');
    expect(translateValue(source)).toBe(legacyTranslateValue(source));
    expect(translateValue(source)).not.toBe(translated);
  });

  it('整键查找不读取原型链', () => {
    useLocaleStore.getState().setLanguage('en');
    expect(Object.prototype.hasOwnProperty.call(englishMessages, 'toString')).toBe(false);
    expect(translate('toString')).toBe('toString');
    expect(translateValue('toString')).toBe('toString');
    expect(translate('toString')).toBe(legacyTranslate('toString'));
  });

  it('全部短语放进句子后仍与旧循环一致', () => {
    useLocaleStore.getState().setLanguage('en');
    for (const [source] of legacyPhrases) {
      const input = `前${source}后`;
      expect(translate(input)).toBe(legacyTranslate(input));
      expect(translateValue(input)).toBe(legacyTranslateValue(input));
    }
    for (let i = 0; i < legacyDisplayTerms.length; i += 1) {
      const [source] = legacyDisplayTerms[i];
      const input = `前${source}后`;
      expect(translateValue(input)).toBe(legacyTranslateValue(input));
    }
    for (let i = 0; i < legacyPhrases.length; i += 11) {
      const [left] = legacyPhrases[i];
      const [right] = legacyPhrases[(i + 5) % legacyPhrases.length];
      const input = `${left}${right}`;
      expect(translate(input)).toBe(legacyTranslate(input));
    }
  });

  it('抽样短语与旧循环一致', () => {
    useLocaleStore.getState().setLanguage('en');
    const samples = legacyPhrases.filter((_, index) => index % 40 === 0);
    expect(samples.length).toBeGreaterThanOrEqual(10);
    for (const [source] of samples) {
      const input = `《${source}》`;
      expect(translate(input)).toBe(legacyTranslate(input));
      expect(translateValue(input)).toBe(legacyTranslateValue(input));
    }
  });

  it('章节标题保持原有格式', () => {
    useLocaleStore.getState().setLanguage('zh-CN');
    expect(chapterLabel(0)).toBe('第1章');
    expect(chapterLabel(1, '入职')).toBe('第2章: 入职');

    useLocaleStore.getState().setLanguage('en');
    expect(chapterLabel(0)).toBe('Chapter 1');
    expect(chapterLabel(1, 'Intro')).toBe('Chapter 2: Intro');
  });
});
