import { useLocaleStore } from '../store/localeStore';
import part1 from './parts/en-1.json';
import part2 from './parts/en-2.json';
import part3 from './parts/en-3.json';
import part4 from './parts/en-4.json';
import part5 from './parts/en-5.json';
import part6 from './parts/en-6.json';

const EXTRA: Record<string, string> = {
  '外观模式': 'Appearance',
  '深色': 'Dark',
  '浅色': 'Light',
  '法规合规智能体检系统': 'Regulatory compliance assessment',
  '风险分级管控': 'Risk classification and control',
  '危险作业许可管理': 'Hazardous work permits',
  '安全培训管理': 'Safety training',
  '界面语言': 'Display language',
  '页': 'pages',
  '条': 'items',
  '共': 'Total',
  '新员工入职安全培训': 'New-hire safety orientation',
  '消防安全与应急疏散': 'Fire safety and emergency evacuation',
  '高处作业安全': 'Work-at-height safety',
  '受限空间作业': 'Confined space entry',
  '有限空间作业安全': 'Confined space safety',
  '危险化学品管理': 'Hazardous chemical management',
  '电气安全与触电急救': 'Electrical safety and electric-shock response',
  '个人防护用品使用': 'PPE use',
  '事故报告与应急处置': 'Incident reporting and emergency response',
  '起重作业安全': 'Lifting operations safety',
  '焊接与切割安全': 'Welding and cutting safety',
  '临时用电安全': 'Temporary electrical safety',
  '噪声危害与防护': 'Noise exposure and hearing protection',
  '粉尘危害与防控': 'Dust hazard control',
  '职业健康检查制度': 'Occupational health surveillance',
  '安全生产法律法规': 'Occupational safety legislation',
  '化学品泄漏应急处置': 'Chemical spill response',
  'GHS标签与SDS解读': 'GHS labels and SDS',
  '防爆安全知识': 'Explosion-protection safety',
  '心理健康与压力管理': 'Mental health and stress',
  '新员工': 'New hire',
  '操作工': 'Operator',
  '管理层': 'Management',
  '基础法规、安全文化、岗前风险': 'Regulations, safety culture, and pre-job hazards',
  '岗位危险源、操作规程、防护用品': 'Job hazards, procedures, and PPE',
  '法律责任、标准化体系、绩效管理': 'Legal duties, management systems, and safety performance',
  '30 分钟': '30 minutes',
  '1 小时': '1 hour',
  '2 小时': '2 hours',
  '半天（4小时）': 'Half day (4 hours)',
  '动火作业': 'Hot work',
  '高处作业': 'Work at height',
  '临时用电': 'Temporary power',
  '吊装作业': 'Lifting operations',
  '盲板抽堵': 'Blanking and unblanking',
  '动土作业': 'Excavation',
  '断路作业': 'Road closure',
  '生产车间': 'Production shop',
  '企业信息录入': 'Company profile',
  '作业活动梳理': 'Work activity review',
  '危险源辨识与风险评价': 'Hazard identification and risk assessment',
  '管控措施生成': 'Control measures',
  '隐患排查表生成': 'Inspection checklists',
  '压力容器': 'Pressure vessels',
  '起重机械': 'Lifting appliances',
  '叉车': 'Industrial trucks',
  '电梯': 'Elevators',
  '锅炉': 'Boilers',
  '压力管道': 'Pressure piping',
  '客运索道': 'Passenger ropeways',
  '大型游乐设施': 'Amusement devices',
  '易燃液体': 'Flammable liquids',
  '易燃气体': 'Flammable gases',
  '有毒物质': 'Toxic substances',
  '腐蚀性物质': 'Corrosive substances',
  '氧化性物质': 'Oxidizing substances',
  '爆炸品': 'Explosives',
  '放射性物质': 'Radioactive materials',
  '制造业': 'Manufacturing',
  '化工': 'Chemicals',
  '建筑业': 'Construction',
  '电力': 'Electric power',
  '矿山': 'Mining',
  '半导体': 'Semiconductors',
  '食品': 'Food processing',
  '医药': 'Pharmaceuticals',
  '纺织': 'Textiles',
  '信息技术': 'Information technology',
  '基本信息': 'General',
  '作业人员': 'Workers',
  '审核信息': 'Review',
  '作业类型': 'Work type',
  '开始时间': 'Start',
  '结束时间': 'End',
  '作业地点': 'Location',
  '作业内容': 'Scope of work',
  '申请人': 'Applicant',
  '部门': 'Department',
  '联系电话': 'Phone',
  '取消申请': 'Cancel application',
  '提交审核': 'Submit for review',
  '草稿': 'Draft',
  '执行中': 'In progress',
  '已暂停': 'Suspended',
  '已关闭': 'Closed',
  '已提交': 'Submitted',
  'AI 分析中': 'AI review',
  '分析完成': 'Analysis complete',
  '已批准': 'Approved',
  '已驳回': 'Rejected',
  '已取消': 'Cancelled',
  '批准': 'Approve',
  '驳回': 'Reject',
  '开始作业': 'Start work',
  '暂停': 'Suspend',
  '恢复': 'Resume',
  '完成关闭': 'Close out',
  '企业名称': 'Company name',
  '行业分类': 'Industry',
  '企业规模': 'Company size',
  '主要工艺描述': 'Main processes',
  '特种设备类型': 'Special equipment',
  '涉及危险化学品': 'Hazardous chemicals',
  '请填写企业基本信息，AI将根据这些信息生成针对性的风险评估建议。': 'Enter the company profile. It is used to suggest risk assessments for this site.',
  '请填写企业名称、行业分类和企业规模': 'Enter the company name, industry, and size.',
  '<50人': 'Fewer than 50 employees',
  '50-200人': '50–200 employees',
  '200-500人': '200–500 employees',
  '>500人': 'More than 500 employees',
  '测试': 'Test',
  '低于此置信度的推理结果将标记为「建议人工复核」': 'Results below this confidence level are marked “Manual review suggested”.',
  '点击上方「新建」开始': 'Use New above to start',
  '本地模型': 'Local model',
  '本地模型:': 'Local model:',
  '安全类': 'Safety',
  '环保类': 'Environment',
  '职业健康类': 'Occupational health',
  '特种设备类': 'Special equipment',
  '消防类': 'Fire protection',
  '未分类': 'Uncategorized',
  '本地向量推理不可用：当前项目没有经过验证的配套 tokenizer、模型输入映射和 pooling 实现；已改用离线关键词检索。': 'Local vector search is unavailable: this build has no verified tokenizer, model input mapping, or pooling. Keyword search is used instead.',
  '此路径在创建公司时设定，可通过"浏览"按钮修改': 'This path is set when the company is created. Use Browse to change it.',
  '添加': 'Add',
  '下一步：作业活动梳理': 'Next: Work activity review',
  'AI分析中...': 'Analyzing…',
  '负责人': 'Person in charge',
  '监护人': 'Attendant',
  '有效期至': 'Valid through',
  '有效期至:': 'Valid through:',
  '作业人员 ({n})': 'Workers ({n})',
  '+ 添加人员': 'Add worker',
  '+ 添加证书': 'Add certificate',
  '风险等级': 'Risk level',
  '在禁火区进行焊接、切割等可能产生火焰、火花或高温的作业': 'Welding, cutting, or other work that can create flame, sparks, or high temperature in a restricted area',
  '进入塔、罐、槽、管道、地下室等受限空间进行的作业': 'Entry into tanks, vessels, pits, pipes, basements, or other confined spaces',
  '在设备管道上抽堵盲板的作业': 'Installing or removing blanks on equipment and piping',
  '在坠落高度基准面2米及以上有可能坠落的高处进行的作业': 'Work at a height of 2 m or more above the fall reference level',
  '利用各种吊装机具将设备、工件、器具等吊起的作业': 'Lifting equipment, parts, or tools with cranes or other lifting gear',
  '在正式运行的电源上接拆临时电源的作业': 'Connecting or disconnecting temporary power from an energized supply',
  '在厂区地面进行挖掘、打桩等作业': 'Excavation, piling, or other ground disturbance on site',
  '在厂区交通道路上进行施工影响正常交通的作业': 'Work on plant roads that affects normal traffic',
  '盲板抽堵作业': 'Blanking and unblanking',
  '临时用电作业': 'Temporary electrical work',
  '排队中': 'Queued',
  '解析中': 'Parsing',
  '待核对': 'Needs review',
  '入库中': 'Committing',
  '已入库': 'Committed',
  '失败': 'Failed',
  '已中断': 'Interrupted',
  '新增': 'Added',
  '删除': 'Removed',
  '修改': 'Changed',
  '待人工辨认': 'Needs manual match',
  '待复核': 'Pending review',
  '已复核': 'Reviewed',
  '条款评价': 'Article assessment',
  '推理记录': 'Reasoning record',
  '风险记录': 'Risk record',
  '管控措施': 'Control measure',
  '排查记录': 'Inspection record',
  '培训任务': 'Training task',
  '不适用': 'Not applicable',
  '未评价': 'Not assessed',
  '待整改': 'Open',
  '整改中': 'In progress',
  '待复查': 'Pending verification',
  '创建工单': 'Create order',
  '开始整改': 'Start action',
  '添加证据': 'Add evidence',
  '提交复查': 'Submit for verification',
  '退回整改': 'Return for rework',
  '通过并关闭': 'Accept and close',
  '移除证据': 'Remove evidence',
  '即将到期': 'Due soon',
  '已逾期': 'Overdue',
  '全部': 'All',
  '常规作业': 'Routine work',
  '非常规作业': 'Non-routine work',
  '紧急作业': 'Emergency work',
  '低风险': 'Low risk',
  '较低风险': 'Lower risk',
  '中等风险': 'Moderate risk',
  '较高风险': 'Higher risk',
  '高风险': 'High risk',
  '中风险': 'Medium risk',
  '极高风险': 'Critical risk',
  '未知': 'Unknown',
  '操作人姓名（本机记录）': 'Operator name (recorded on this device)',
  '选择应用界面使用的语言。更改会立即生效，并保存在这台电脑上。': 'Choose the language for the whole app. The change applies immediately and is saved on this computer.',
  '简体中文': '简体中文',
  English: 'English',
};

export const englishMessages: Record<string, string> = {
  ...part1,
  ...part2,
  ...part3,
  ...part4,
  ...part5,
  ...part6,
  ...EXTRA,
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
