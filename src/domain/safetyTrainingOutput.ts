import type { Stage1Output, Stage3Output } from '../types';

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0
    && value.every(item => typeof item === 'string' && item.trim());
}

export function validateOutline(output: Stage3Output, duration: number) {
  const chapters = output?.outline?.chapters;
  if (!Array.isArray(chapters) || !chapters.length || !chapters.every(chapter =>
    chapter && typeof chapter.title === 'string' && chapter.title.trim()
    && Number.isInteger(chapter.duration) && chapter.duration > 0
    && isTextList(chapter.objectives) && isTextList(chapter.keyPoints)
    && typeof chapter.interaction === 'string' && chapter.interaction.trim()
  )) {
    throw new Error('培训大纲需包含章节标题、时长、学习目标、要点和互动设计。');
  }
  const total = chapters.reduce((sum, chapter) => sum + chapter.duration, 0);
  if (Math.abs(total - duration) > duration * 0.1) {
    throw new Error(`各章合计 ${total} 分钟，与培训时长 ${duration} 分钟相差超过 10%。`);
  }
}

export function validateStage1Output(output: Stage1Output) {
  if (!isTextList(output?.objectives) || !isTextList(output?.knowledgePoints) || !isTextList(output?.searchKeywords)) {
    throw new Error('模型返回的学习目标、知识点或检索关键词不完整。');
  }
}

export function parseTrainingOutput<T>(data: unknown): T {
  if (typeof data !== 'string') throw new Error('模型未返回培训内容。');
  try {
    return JSON.parse(data.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    throw new Error('模型返回的内容无法解析为 JSON。');
  }
}
