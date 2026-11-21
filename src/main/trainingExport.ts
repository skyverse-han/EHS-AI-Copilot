import PptxGenJS from 'pptxgenjs';
import { z } from 'zod';
import type { TrainingJob } from '../types';
import { AppError, ErrorCode } from './ipcWrapper';

const archiver = require('archiver');

const questionText = z.string().trim().min(1).max(4000);
const options = z.object({
  A: questionText,
  B: questionText,
  C: questionText,
  D: questionText,
});
const quizSchema = z.strictObject({
  singleChoice: z.array(z.strictObject({
    question: questionText,
    options: options.strict(),
    answer: z.enum(['A', 'B', 'C', 'D']),
    explanation: questionText,
  })).max(40),
  multiChoice: z.array(z.strictObject({
    question: questionText,
    options: options.extend({ E: questionText }).strict(),
    answer: z.array(z.enum(['A', 'B', 'C', 'D', 'E'])).min(2).max(5)
      .refine(answer => new Set(answer).size === answer.length),
    explanation: questionText,
  })).max(40),
  trueFalse: z.array(z.strictObject({
    statement: questionText,
    answer: z.boolean(),
    explanation: questionText,
  })).max(40),
  caseAnalysis: z.array(z.strictObject({
    scenario: questionText,
    questions: z.array(questionText).min(1).max(10),
    referenceAnswer: questionText,
  })).max(40),
}).refine(quiz => Object.values(quiz).some(items => items.length > 0), '题库至少需要一道题');

const titleText = z.string().trim().min(1).max(1000);
const longText = z.string().trim().max(12_000);
const textList = z.array(longText.min(1)).max(60);
const outlineSchema = z.array(z.object({
  title: titleText,
  duration: z.number().positive().max(240),
  objectives: textList,
  keyPoints: textList,
  interaction: longText,
})).min(1).max(64);
const chaptersSchema = z.array(z.object({
  slides: z.array(z.object({
    title: titleText,
    bullets: textList.min(1),
    speakerNote: longText,
    visualDescription: longText,
  })).min(1).max(100),
  interaction: textList,
  keyMessage: longText,
})).min(1).max(64);

const audienceLabels = { new_employee: '新员工', operator: '操作工', manager: '管理层' };
const font = 'Microsoft YaHei';
const language = 'zh-CN';
const palette = {
  background: 'FAF7F2',
  ink: '252B27',
  muted: '4D5850',
  accent: 'A64227',
  divider: 'DED7CD',
  cover: 'EDE7DD',
};

function cleanText(value: string): string {
  // 移除 XML 1.0 不能接受的控制字符及未配对代理项。
  return value.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
}

function markdownText(value: string): string {
  return cleanText(value).trim().replace(/\s*\n\s*/g, ' ')
    .replace(/[\\`*_{}\[\]()<>#+\-.!|&~]/g, '\\$&');
}

function wrapLines(value: string, columns: number): string[] {
  const lines: string[] = [];
  for (const paragraph of cleanText(value).split('\n')) {
    let line = '';
    let width = 0;
    for (const character of paragraph.trim()) {
      const size = /[\u0020-\u007E]/.test(character) ? 0.72 : 1;
      if (width + size > columns) {
        lines.push(line.trimEnd());
        line = '';
        width = 0;
      }
      if (line || character !== ' ') {
        line += character;
        width += size;
      }
    }
    if (line) lines.push(line.trimEnd());
  }
  return lines;
}

interface Page {
  section: string;
  title: string;
  items: string[];
  notes: string;
  opener?: boolean;
}

function addPages(pptx: PptxGenJS, page: Page, pageNumber: number): number {
  const titleLines = wrapLines(page.title, 23);
  const title = titleLines.length > 2 ? `${titleLines[0]}\n${titleLines[1]}…` : titleLines.join('\n');
  const items = titleLines.length > 2 ? [page.title, ...page.items] : page.items;
  const groups = items.flatMap(item => {
    const lines = wrapLines(item, 31);
    const blocks: { lines: string[]; bullet: boolean }[] = [];
    for (let index = 0; index < lines.length; index += 3) {
      blocks.push({ lines: lines.slice(index, index + 3), bullet: index === 0 });
    }
    return blocks;
  });
  const parts: (typeof groups)[] = [[]];
  let space = 0;
  for (const group of groups) {
    const size = 0.43 * group.lines.length + 0.24;
    if (space + size > 3.8) {
      parts.push([]);
      space = 0;
    }
    parts[parts.length - 1].push(group);
    space += size;
  }

  parts.forEach((part, index) => {
    if (++pageNumber > 400) {
      throw new AppError(ErrorCode.INVALID_PARAMS, '课件拆页后超过 400 页，请精简培训内容');
    }
    const slide = pptx.addSlide();
    slide.background = { color: palette.background };
    if (page.opener) {
      slide.addShape(pptx.ShapeType.rect, {
        x: 0, y: 0, w: 13.333, h: 2.55, fill: { color: palette.cover },
      });
    }
    slide.addShape(pptx.ShapeType.rect, {
      x: 0.82, y: 0.56, w: 0.32, h: 0.06, fill: { color: palette.accent },
    });
    const section = parts.length > 1 ? `${page.section}  ·  ${index + 1}/${parts.length}` : page.section;
    slide.addText(section, {
      x: 1.27, y: 0.42, w: 10.9, h: 0.33, fontSize: 13, bold: true, color: palette.accent,
      fontFace: font, lang: language, margin: 0,
    });
    slide.addText(title, {
      x: 0.82, y: 0.95, w: 11.65, h: 1.38, fontSize: 32, lineSpacing: 40, bold: true,
      color: palette.ink, fontFace: font, lang: language, margin: 0, valign: 'top', wrap: false,
    });

    let y = page.opener ? 2.94 : 2.52;
    for (const group of part) {
      if (group.bullet) {
        slide.addShape(pptx.ShapeType.rect, {
          x: 0.87, y: y + 0.13, w: 0.075, h: 0.075, fill: { color: palette.accent },
        });
      }
      slide.addText(group.lines.join('\n'), {
        x: 1.13, y, w: 11.28, h: 0.43 * group.lines.length + 0.12, fontSize: 20,
        lineSpacing: 29, color: palette.ink, fontFace: font, lang: language, margin: 0, valign: 'top', wrap: false,
      });
      y += 0.43 * group.lines.length + 0.24;
    }
    slide.addShape(pptx.ShapeType.rect, {
      x: 0.82, y: 6.91, w: 11.65, h: 0.013, fill: { color: palette.divider },
    });
    slide.addText(String(pageNumber), {
      x: 11.61, y: 7.02, w: 0.86, h: 0.26, fontSize: 11, fontFace: font, lang: language,
      align: 'right', margin: 0, color: palette.muted,
    });
    slide.addNotes(cleanText(index === 0 ? page.notes : `接续上一页：${page.title}`));
  });
  return pageNumber;
}

function archiveFiles(files: { name: string; bytes: Buffer }[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const archive = archiver('zip', { zlib: { level: 6 } });
    const chunks: Buffer[] = [];
    archive.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.once('end', () => resolve(Buffer.concat(chunks)));
    archive.once('error', reject);
    archive.once('warning', reject);
    for (const { name, bytes } of files) archive.append(bytes, { name });
    archive.finalize().catch(reject);
  });
}

export async function generateTrainingPackage(job: TrainingJob, quiz: unknown): Promise<Buffer> {
  const parsedQuiz = quizSchema.safeParse(quiz);
  if (!parsedQuiz.success) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '题库缺少有效题目、选项或答案，请重新生成', {
      issues: parsedQuiz.error.issues.slice(0, 5).map(issue => issue.path.join('.')),
    });
  }
  const outline = outlineSchema.safeParse(job.stage3Output?.outline?.chapters);
  const chapters = chaptersSchema.safeParse(job.stage4Output?.chapters);
  if (!outline.success || !chapters.success || outline.data.length !== chapters.data.length) {
    throw new AppError(ErrorCode.INVALID_PARAMS, '培训大纲或章节内容不完整，请检查后重新导出');
  }
  const topic = titleText.safeParse(job.input.topic);
  if (!topic.success) throw new AppError(ErrorCode.INVALID_PARAMS, '培训主题超出导出支持的长度或为空');

  const audience = audienceLabels[job.input.audience] || '参训人员';
  const courseDetails = `培训对象：${audience}  ·  计划时长：${job.input.duration} 分钟`;
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = cleanText(topic.data);
  pptx.subject = '安全培训课件';
  pptx.theme = { headFontFace: font, bodyFontFace: font };
  let pageNumber = 0;
  const add = (page: Page) => { pageNumber = addPages(pptx, page, pageNumber); };
  const script = [
    `# ${markdownText(topic.data)}`,
    '',
    courseDetails,
    '',
    '## 授课准备清单',
    '',
    '- [ ] 核对现场流程、操作要求与本地法规摘录。',
    '- [ ] 准备章节互动和演示所需的物品。',
    '- [ ] 备好题库、参考答案和培训记录。',
  ];

  add({
    section: '安全培训',
    title: topic.data,
    items: [courseDetails],
    notes: '介绍培训对象、课程目标和时间安排。结合现场工作说明课程主题。',
    opener: true,
  });

  for (const [index, chapter] of chapters.data.entries()) {
    const guide = outline.data[index];
    const section = `第 ${index + 1} 章`;
    script.push('', `## ${section}　${markdownText(guide.title)}`, '', `建议时长：${guide.duration} 分钟`);
    const outlineNotes = [
      `本章建议时长：${guide.duration} 分钟`,
      ...guide.keyPoints.map(point => `讲授要点：${point}`),
      ...[guide.interaction].filter(Boolean).map(item => `互动设计：${item}`),
    ];
    add({
      section,
      title: guide.title,
      items: guide.objectives.length ? guide.objectives : guide.keyPoints,
      notes: outlineNotes.join('\n'),
      opener: true,
    });
    script.push('', ...guide.objectives.map(item => `- 学习目标：${markdownText(item)}`),
      ...outlineNotes.slice(1).map(item => `- ${markdownText(item)}`));

    for (const slide of chapter.slides) {
      const notes = [slide.speakerNote || '结合本页要点讲解，并联系现场操作。'];
      if (slide.visualDescription) notes.push(`视觉辅助建议：${slide.visualDescription}`);
      add({ section, title: slide.title, items: slide.bullets, notes: notes.join('\n') });
      script.push('', `### ${markdownText(slide.title)}`, '',
        ...slide.bullets.map(bullet => `- ${markdownText(bullet)}`), '',
        ...notes.map(note => markdownText(note)));
    }
    if (chapter.interaction.length || chapter.keyMessage) {
      const items = [
        ...chapter.interaction,
        ...[chapter.keyMessage].filter(Boolean).map(message => `核心记忆点：${message}`),
      ];
      add({ section, title: '回顾与互动', items, notes: '邀请参训人员联系现场操作作答，并回顾本章核心要点。' });
      script.push('', '### 回顾与互动', '', ...items.map(item => `- ${markdownText(item)}`));
    }
  }

  script.push('', '## 培训来源', '');
  if (job.sourceSnapshot) {
    const source = job.sourceSnapshot;
    const label = source.kind === 'risk' ? '风险条目' : '整改工单';
    const sourceId = `${label}编号：${source.id}`;
    add({
      section: '培训来源', title: source.title || label, items: [sourceId, source.description],
      notes: '企业内部培训来源快照。', opener: true,
    });
    script.push(`### ${markdownText(source.title || label)}`, '', markdownText(sourceId), '', markdownText(source.description), '');
  }

  const regulationScope = job.stage2Output?.regulationScope;
  if (regulationScope) {
    const asOf = `法规依据日期：${regulationScope.asOf}`;
    const note = regulationScope.reason ? `选用理由：${regulationScope.reason}` : undefined;
    const files = regulationScope.files.map(file => `${file.title} · ${file.label || '未关联版本'}（文件 ID：${file.fileId}）`);
    add({ section: '培训来源', title: '法规依据', items: [asOf, `选用法规 ${files.length} 份`, ...(note ? [note] : [])],
      notes: files.join('\n') });
    script.push('### 法规依据', '', markdownText(asOf), '', ...(note ? [markdownText(note), ''] : []),
      ...files.map(value => `- ${markdownText(value)}`), '');
  }

  const references = (job.stage2Output?.regulations ?? []).filter(ref => ref.articleId && ref.contentHash);
  if (references.length === 0) {
    const noReferences = '本次培训没有已核实的本地法规摘录。';
    add({ section: '培训来源', title: '本地法规资料', items: [noReferences], notes: noReferences });
    script.push(noReferences);
  }
  for (const ref of references) {
    const title = [ref.name, ref.article].filter(Boolean).join('　');
    const metadata = [`条款 ID：${ref.articleId}`, `内容哈希：${ref.contentHash}`];
    if (ref.regulationFileId) metadata.unshift(`文件 ID：${ref.regulationFileId}`);
    add({
      section: '本地法规摘录', title, items: [ref.summary],
      notes: metadata.join('\n'),
    });
    script.push(`### ${markdownText(title)}`, '', markdownText(ref.summary), '',
      ...metadata.map(value => `- ${markdownText(value)}`), '');
  }

  const deck = await pptx.write({ outputType: 'nodebuffer' });
  if (!Buffer.isBuffer(deck)) throw new Error('无法生成培训课件');
  return archiveFiles([
    { name: '课件.pptx', bytes: deck },
    { name: '讲稿.md', bytes: Buffer.from(`${script.join('\n')}\n`, 'utf8') },
    { name: '题库.json', bytes: Buffer.from(`${JSON.stringify(parsedQuiz.data, null, 2)}\n`, 'utf8') },
  ]);
}
