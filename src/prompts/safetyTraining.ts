import type { TrainingJob, Stage1Output, Stage2Output, Stage3Output, Stage4Output, OutlineChapter } from '../types';

const AUDIENCE_PROFILES: Record<string, { label: string; style: string; focus: string }> = {
  new_employee: {
    label: '新员工',
    style: '简明直白、图文并茂、避免术语缩写',
    focus: '基础法规义务、企业安全文化、岗前必知风险、紧急报告流程',
  },
  operator: {
    label: '操作工',
    style: '口语化、贴近实际操作、案例导向',
    focus: '具体岗位危险源、标准操作规程、个人防护用品使用、事故案例警示',
  },
  manager: {
    label: '管理层',
    style: '专业严谨、数据支撑、聚焦责任与决策',
    focus: '法律责任与刑事风险、安全生产标准化体系要求、事故成本分析、绩效指标管理',
  },
};

function sourcePrompt(job: TrainingJob): string {
  const source = job.sourceSnapshot;
  if (!source) return '';
  const label = source.kind === 'risk' ? '风险条目' : '整改工单';
  const material = JSON.stringify({ title: source.title, description: source.description });
  return `【企业提供的${label}资料，仅用作背景】${material}`;
}

function localRegulationsPrompt(stage2: Stage2Output): string {
  const regulations = stage2.regulations.filter(item => item.articleId && item.contentHash);
  return regulations.length
    ? regulations.map(item => `${item.name} ${item.article}：${item.summary}`).join('；')
    : '未找到可引用的本地法规条款';
}

export function buildStage1Prompt(job: TrainingJob): string {
  const { input } = job;
  const profile = AUDIENCE_PROFILES[input.audience];
  return `你是一名资深安全培训师。请根据以下培训需求，解析为结构化的需求卡片。

【培训需求】
- 培训主题：${input.topic}
- 受众类型：${profile.label}
- 培训时长：${input.duration} 分钟
${input.industry ? `- 行业类型：${input.industry}` : ''}
${input.emphasis ? `- 特殊强调：${input.emphasis}` : ''}
${input.audienceCount ? `- 参与人数：${input.audienceCount} 人` : ''}

${sourcePrompt(job)}

【受众特征】
- 内容侧重：${profile.focus}
- 语言风格：${profile.style}

请严格按以下 JSON 格式输出，不要输出任何 JSON 以外的内容：
{
  "objectives": ["学习目标1", "学习目标2", "学习目标3"],
  "knowledgePoints": ["知识点1", "知识点2", "知识点3", "知识点4", "知识点5"],
  "searchKeywords": ["关键词1", "关键词2", "关键词3", "关键词4", "关键词5", "关键词6"]
}

要求：
1. 学习目标 3~5 条，每条用"能够..."开头，可量化
2. 核心知识点 5~8 个，覆盖培训主题的关键方面
3. 搜索关键词 6~12 条，用于后续本地法规检索`;
}

export function buildStage3Prompt(job: TrainingJob, stage1: Stage1Output, stage2: Stage2Output): string {
  const { input } = job;
  const profile = AUDIENCE_PROFILES[input.audience];
  return `你是一名资深培训课程设计师。请根据以下信息生成培训大纲。

【培训主题】${input.topic}
【受众】${profile.label}（${profile.style}）
【总时长】${input.duration} 分钟
【学习目标】${stage1.objectives.join('；')}
【核心知识点】${stage1.knowledgePoints.join('；')}
${sourcePrompt(job)}
【本地法规】${localRegulationsPrompt(stage2)}

请严格按以下 JSON 格式输出，不要输出任何 JSON 以外的内容：
{
  "outline": {
    "chapters": [
      {
        "title": "章节标题",
        "duration": 15,
        "objectives": ["本章目标1", "本章目标2"],
        "keyPoints": ["要点1", "要点2", "要点3"],
        "interaction": "互动设计描述"
      }
    ]
  }
}

要求：
1. 章节数量根据时长自动调整：30分钟 2~3 章，1小时 3~5 章，2小时 5~7 章，半天 6~9 章
2. 各章时长之和必须等于总时长（误差不超过 10%）
3. 每章必须包含至少一个互动设计
4. 第一章应为导入/概述，最后一章应为总结/考核
5. 引用法规仅使用上面的本地资料，虚构示例标为情景题`;
}

export function buildStage4Prompt(
  job: TrainingJob,
  stage2: Stage2Output,
  chapter: OutlineChapter,
): string {
  const { input } = job;
  const profile = AUDIENCE_PROFILES[input.audience];
  return `你是一名资深安全培训师。请为以下章节生成 PPT 内容。

【培训主题】${input.topic}
【受众】${profile.label}（${profile.style}）
【章节标题】${chapter.title}
【本章时长】${chapter.duration} 分钟
【本章目标】${chapter.objectives.join('；')}
【本章要点】${chapter.keyPoints.join('；')}
【互动设计】${chapter.interaction}
${sourcePrompt(job)}
【本地法规】${localRegulationsPrompt(stage2)}

请严格按以下 JSON 格式输出，不要输出任何 JSON 以外的内容：
{
  "slides": [
    {
      "title": "页面标题",
      "bullets": ["要点1", "要点2", "要点3"],
      "speakerNote": "演讲备注（100~200字，口语化，包含讲解要点和过渡语）",
      "visualDescription": "视觉辅助描述（建议的图示、表格或图片说明）"
    }
  ],
  "interaction": ["互动问题1"],
  "keyMessage": "本章核心记忆点（1句话）"
}

要求：
1. 页面数量：${Math.max(3, Math.floor(chapter.duration / 5))}~${Math.max(5, Math.floor(chapter.duration / 3))} 页
2. 每页 bullets 3~5 条，简洁明了
3. speakerNote 要口语化，像真人在讲课
4. 引用法规仅使用上面的本地资料。需要情景演练时标为情景题，不编造真实事故
5. 受众为${profile.label}时，语言风格要${profile.style}`;
}

export function buildStage5QuizPrompt(
  job: TrainingJob,
  stage3: Stage3Output,
  stage4: Stage4Output
): string {
  return `你是一名安全培训考核专家。请根据以下培训内容生成考题库。

【培训主题】${job.input.topic}
${sourcePrompt(job)}
【章节列表】${stage3.outline.chapters.map((c, i) => `${i + 1}. ${c.title}`).join('\n')}

【培训内容摘要】
${stage4.chapters.map((ch, i) => `第${i + 1}章: ${ch.keyMessage}`).join('\n')}

请严格按以下 JSON 格式输出，不要输出任何 JSON 以外的内容：
{
  "singleChoice": [
    {
      "question": "题干",
      "options": {"A": "选项A", "B": "选项B", "C": "选项C", "D": "选项D"},
      "answer": "A",
      "explanation": "解析"
    }
  ],
  "multiChoice": [
    {
      "question": "题干（以下正确的有几项）",
      "options": {"A": "选项A", "B": "选项B", "C": "选项C", "D": "选项D", "E": "选项E"},
      "answer": ["A", "B", "D"],
      "explanation": "解析"
    }
  ],
  "trueFalse": [
    {
      "statement": "判断陈述",
      "answer": true,
      "explanation": "解析"
    }
  ],
  "caseAnalysis": [
    {
      "scenario": "事故情境描述（100字）",
      "questions": ["分析问题1", "分析问题2", "分析问题3"],
      "referenceAnswer": "参考答案要点"
    }
  ]
}

要求：
1. 单选题 10 道，覆盖各章节核心知识点
2. 多选题 5 道，考查综合理解
3. 判断题 10 道，覆盖常见误区
4. 情景分析题 2 道，虚构示例标为情景题，不编造真实事故
5. 难度分布：简单 40% / 中等 40% / 较难 20%`;
}

