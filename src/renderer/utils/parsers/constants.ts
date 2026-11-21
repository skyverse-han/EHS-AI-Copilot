/**
 * 文件解析器常量配置
 * 集中管理所有解析相关的魔法数字和正则模式
 */
export const PARSER_CONSTANTS = {
  // 文件大小限制
  MAX_FILE_SIZE: 100 * 1024 * 1024, // 100MB

  // OCR 相关常量
  OCR_SCALE: 3.0,
  OCR_MAX_SIDE: 4096,
  OCR_MAX_PIXELS: 4_000_000,
  OCR_MIN_HAN_CHARS: 4,
  OCR_MIN_LATIN_LETTERS: 8,

  // 文本验证常量
  MIN_CHINESE_CHARS: 30,
  MIN_TOTAL_CHARS: 80,

  // 列检测常量
  MIN_ITEMS_FOR_COLUMN_DETECT: 6,
  COLUMN_RANGE_RATIO: 0.3,
  BUCKET_COUNT: 10,
  MIN_ITEMS_PER_COLUMN: 3,

  // 文本合并常量
  Y_DIFF_RATIO: 0.5,
  SAME_COLUMN_RATIO: 2,
  GAP_THRESHOLD_RATIO: 0.3,
  DEFAULT_CHAR_HEIGHT: 10,
  SHORT_CONTENT_THRESHOLD: 10,

  // OCR 错误修复模式
  OCR_FIXES: [
    [/(第[一二三四五六七八九十百千零\d]+)茶/g, '$1条'],
    [/筹([一二三四五六七八九十百千零\d]+条)/g, '第$1'],
    [/筹([一二三四五六七八九十百千零\d]+)茶/g, '第$1条'],
    [/(第[一二三四五六七八九十百千零\d]+)拿/g, '$1章'],
    [/(第[一二三四五六七八九十百千零\d]+)芳/g, '$1节'],
  ] as [RegExp, string][],

  // 机构名称提取模式
  ORG_PATTERNS: [
    /（([^）]*人民代表大会常务委员会[^）]*)）/,
    /（([^）]*国务院[^）]*)）/,
    /（([^）]*部[^）]*令[^）]*)）/,
    /（([^）]*部[^）]*)）/,
  ],

  // 发布日期提取模式
  PUBLISH_DATE_PATTERNS: [
    /(\d{4})年(\d{1,2})月(\d{1,2})日/,
    /通过日期[：:]\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/,
  ],

  // 生效日期提取模式
  EFFECTIVE_DATE_PATTERNS: [
    /(?:施行|生效)[日期：]*[自从]*\s*(\d{4})年(\d{1,2})月(\d{1,2})日/,
    /(?:施行|生效)[日期：]*\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/,
  ],

  // 条款识别模式
  ARTICLE_PATTERNS: [
    { format: 'chapter', pattern: /第([一二三四五六七八九十百千零\d]+)章/g },
    { format: 'section', pattern: /第([一二三四五六七八九十百千零\d]+)节/g },
    { format: 'article', pattern: /第([一二三四五六七八九十百千零\d]+)条/g },
    { format: 'bracket_num', pattern: /（([一二三四五六七八九十百零]+)）/g },
    { format: 'chinese_num', pattern: /^([一二三四五六七八九十百零]+)、/gm },
    { format: 'arabic_num', pattern: /^(\d{1,2})[.、．]/gm },
  ],

  // 高级别条款格式（用于条款后处理）
  HIGH_LEVEL_FORMATS: ['chapter', 'section', 'article'],
  LOW_LEVEL_FORMATS: ['bracket_num', 'chinese_num', 'arabic_num'],
} as const;
