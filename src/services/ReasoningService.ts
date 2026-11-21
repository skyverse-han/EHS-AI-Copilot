import type { SearchArticlesOptions } from '../contracts/documents';
import { groundedEvidenceSchema, groundedModelResponseSchema, groundedProvenanceSchema, groundedReasoningResultSchema, GROUNDED_PROMPT_VERSION } from '../contracts/grounding';
import { getAssessmentStatus } from '../domain/compliance';
import { extractTerms, rankByKeyword } from '../reasoning/keywordRanking';
import type { ArticleEvidence, DocumentArticleSearchPage } from '../contracts/documents';
import type { SessionToken } from '../renderer/api/companySession';
import { getCompanyScopedAPI } from '../renderer/api/companySession';
import type { RegulationArticle, ReasoningLog } from '../types';
import type { GroundedCitation, GroundedEvidence, GroundedProvenance, GroundedReasoningResult } from '../contracts/grounding';

const MAX_CANDIDATES = 10;
const SEARCH_PAGE_LIMIT = 200;
const MAX_SEARCH_TERMS = 8;
const MAX_EVIDENCE = 10;

type ApiResult<T> = { success: true; data: T } | { success: false; error?: string; code?: string } | T;

export interface GroundedReasoningApi {
  getSettings(): Promise<ApiResult<Record<string, any>>>;
  searchArticles(query: string, options?: SearchArticlesOptions): Promise<ApiResult<DocumentArticleSearchPage>>;
  listArticleEvidence(articleId: string): Promise<ApiResult<ArticleEvidence[]>>;
  callApiReasoning(settings: Record<string, any>, prompt: string): Promise<ApiResult<string>>;
  saveReasoningLog(log: Record<string, unknown>): Promise<ApiResult<void>>;
  getReasoningLogs(articleId?: string): Promise<ApiResult<ReasoningLog[]>>;
  updateReasoningLogAction(logId: string, action: 'skipped', overrideValue?: boolean, overrideReason?: string): Promise<ApiResult<void>>;
  adoptReasoningSuggestion(logId: string): Promise<ApiResult<RegulationArticle>>;
}

export interface GroundingServiceOptions {
  api?: GroundedReasoningApi;
  hashText?: (text: string) => Promise<string>;
  now?: () => number;
  createId?: () => string;
}

export class GroundedReasoningService {
  private readonly api: GroundedReasoningApi;
  private readonly hashText: (text: string) => Promise<string>;
  private readonly now: () => number;
  private readonly createId: () => string;

  constructor(options: GroundingServiceOptions = {}) {
    this.api = options.api || (window.electronAPI as unknown as GroundedReasoningApi);
    this.hashText = options.hashText || sha256Text;
    this.now = options.now || Date.now;
    this.createId = options.createId || (() => globalThis.crypto.randomUUID());
  }

  async performReasoning(article: RegulationArticle, token: SessionToken): Promise<GroundedReasoningResult> {
    const api = getCompanyScopedAPI(this.api, token);
    const missing: string[] = [];
    const logicChain: string[] = [];
    const targetHash = await this.hashText(article.content);
    const generatedAt = this.now();
    const logId = this.createId();
    let modelUsed: 'local' | 'api' = 'local';
    let modelId = 'keyword-retrieval-v1';
    let ranked: Array<{ article: RegulationArticle; regulationName: string; score: number }> = [];
    let candidatePool: Array<{ article: RegulationArticle; regulationName: string; score: number }> = [];
    let targetEvidence: GroundedEvidence[] = [];
    let citations: GroundedCitation[] = [];
    let evidence: GroundedEvidence[] = [];
    let conclusion: boolean | null = null;
    let recommendedActions: string[] = [];

    const settingsEnvelope = await api.getSettings();
    const settings = unwrap<Record<string, any>>(settingsEnvelope);
    modelUsed = settings.apiEnabled === true ? 'api' : 'local';
    modelId = modelUsed === 'api'
      ? safeModelId(settings.apiModel || settings.apiProvider || 'configured-api')
      : 'keyword-retrieval-v1';

    try {
      candidatePool = await this.findAssessedCandidates(api, article);
      ranked = rankByKeyword(article, candidatePool.map(item => item.article))
        .slice(0, MAX_CANDIDATES)
        .map(item => {
          const source = candidatePool.find(candidate => candidate.article.id === item.article.id)!;
          return { ...source, score: item.score };
        });
    } catch (error) {
      missing.push(`未能读取当前企业全库候选条款：${errorMessage(error)}`);
    }

    try {
      const rawEvidence = unwrap<ArticleEvidence[]>(await api.listArticleEvidence(article.id));
      targetEvidence = rawEvidence
        .slice(0, MAX_EVIDENCE)
        .map(toGroundedEvidence)
        .filter((item): item is GroundedEvidence => item !== null);
    } catch (error) {
      missing.push(`未能读取目标条款的证据附件元数据：${errorMessage(error)}`);
    }

    const factEvidence = targetEvidence.filter(item => item.note.trim().length > 0);
    if (ranked.length === 0) missing.push('当前企业法规库没有可引用的已判定候选条款。');
    if (factEvidence.length === 0) missing.push('没有带人工说明的目标条款证据；附件本身不能证明落实情况。');

    if (modelUsed === 'local') {
      citations = await Promise.all(ranked.slice(0, 3).map(async item =>
        citationFromDatabase(item, await this.hashText(item.article.content))));
      logicChain.push(...ranked.slice(0, 3).map(item =>
        `关键词检索候选：${item.regulationName} ${item.article.articleNumber}（文本相关度 ${item.score}%，仅用于检索）。`));
      logicChain.push('离线关键词检索不评价企业事实，也不会生成合规或不合规结论。');
      missing.push('当前选择离线模式，尚无可用于形成建议的本地语义模型；建议由人工核对。');
    } else if (ranked.length > 0 && factEvidence.length > 0) {
      const prompt = buildGroundedPrompt(article, ranked, targetEvidence);
      try {
        const responseText = unwrap<string>(await api.callApiReasoning(settings, prompt));
        const parsed = groundedModelResponseSchema.parse(parseModelJson(responseText));
        const allowedCitationIds = new Set(ranked.map(item => item.article.id));
        const allowedEvidenceIds = new Set(factEvidence.map(item => item.id));
        const citationIdsValid = parsed.citationArticleIds.length > 0
          && new Set(parsed.citationArticleIds).size === parsed.citationArticleIds.length
          && parsed.citationArticleIds.every(id => allowedCitationIds.has(id));
        const evidenceIdsValid = parsed.evidenceIds.length > 0
          && new Set(parsed.evidenceIds).size === parsed.evidenceIds.length
          && parsed.evidenceIds.every(id => allowedEvidenceIds.has(id));
        if (!citationIdsValid) {
          missing.push('模型引用了未提供的条款，或没有提供可核对的引用。');
        } else if (!evidenceIdsValid) {
          missing.push('模型引用了未提供的企业事实证据，或没有提供可核对的证据。');
        } else {
          const selectedCandidates = parsed.citationArticleIds.map(id => ranked.find(item => item.article.id === id)!);
          citations = await Promise.all(selectedCandidates.map(async item => citationFromDatabase(item, await this.hashText(item.article.content))));
          evidence = factEvidence.filter(item => parsed.evidenceIds.includes(item.id));
          logicChain.push(...parsed.logicChain);
          if (parsed.candidateConclusion === null) {
            missing.push(...parsed.missingInformation);
          } else {
            conclusion = parsed.candidateConclusion;
            missing.push(...parsed.missingInformation);
          }
          if (logicChain.length === 0) missing.push('模型没有说明建议依据，需人工复核。');
          if (evidence.length === 0) {
            conclusion = null;
            missing.push('模型没有引用带人工说明的目标证据。');
          }
          if (citations.length === 0) {
            conclusion = null;
            missing.push('模型没有引用当前企业可核验的已判定条款。');
          }
          recommendedActions = parsed.recommendedActions;
          if (logicChain.length === 0) conclusion = null;
        }
      } catch (error) {
        missing.push(`模型请求或结构校验失败：${errorMessage(error)}`);
        logicChain.push('模型输出未通过 JSON schema 和当前企业来源 ID 校验，未采纳其内容。');
      }
    }

    if (conclusion === null && missing.length === 0) missing.push('缺少足够的企业事实或可核对依据。');
    const provenance: GroundedProvenance = groundedProvenanceSchema.parse({
      version: 1,
      promptVersion: GROUNDED_PROMPT_VERSION,
      modelId,
      modelUsed,
      companyId: token.companyId || undefined,
      target: { articleId: article.id, contentHash: targetHash, content: article.content },
      citations,
      evidence,
      suggestion: { conclusion, missingInformation: boundedStrings(missing, 30), recommendedActions: boundedStrings(recommendedActions, 30) },
      generatedAt,
      inputScope: {
        candidateArticleIds: ranked.map(item => item.article.id),
        evidenceIds: targetEvidence.map(item => item.id),
        externalProvider: modelUsed === 'api',
      },
    });

    const matchedArticles = citations.map(citation => ({
      articleId: citation.articleId,
      regulationName: citation.regulationName,
      articleNumber: citation.articleNumber,
      content: citation.content,
      similarity: citation.textScore,
      isCompliant: citation.assessmentStatus === 'compliant',
    }));
    const log: ReasoningLog & { provenance: Record<string, unknown> } = {
      id: logId,
      timestamp: generatedAt,
      targetArticleId: article.id,
      targetArticleContent: article.content,
      modelUsed,
      matchedArticles,
      conclusion: conclusion === true ? 'AI建议：合规（待人工确认）'
        : conclusion === false ? 'AI建议：不合规（待人工确认）' : '待人工复核',
      confidence: 0,
      logicChain: boundedStrings(logicChain, 30),
      requiresManualReview: true,
      userAction: null,
      provenance: provenance as unknown as Record<string, unknown>,
    };
    unwrap(await api.saveReasoningLog(log as unknown as Record<string, unknown>));

    return groundedReasoningResultSchema.parse({
      logId,
      conclusion,
      textRetrievalScore: citations[0]?.textScore || ranked[0]?.score || 0,
      logicChain: boundedStrings(logicChain, 30),
      missingInformation: boundedStrings(missing, 30),
      recommendedActions,
      citations,
      evidence,
      requiresManualReview: true,
      modelUsed,
      modelId,
      generatedAt,
      userAction: null,
    });
  }

  async getLatestResult(articleId: string, token: SessionToken): Promise<GroundedReasoningResult | null> {
    const api = getCompanyScopedAPI(this.api, token);
    const logs = unwrap<ReasoningLog[]>(await api.getReasoningLogs(articleId));
    for (const log of logs) {
      const provenance = groundedProvenanceSchema.safeParse(log.provenance);
      if (!provenance.success || provenance.data.target.articleId !== articleId || log.targetArticleId !== articleId) continue;
      const source = provenance.data;
      return groundedReasoningResultSchema.parse({
        logId: log.id,
        conclusion: source.suggestion.conclusion,
        textRetrievalScore: source.citations[0]?.textScore || 0,
        logicChain: log.logicChain || [],
        missingInformation: source.suggestion.missingInformation,
        recommendedActions: source.suggestion.recommendedActions,
        citations: source.citations,
        evidence: source.evidence,
        requiresManualReview: true,
        modelUsed: source.modelUsed,
        modelId: source.modelId,
        generatedAt: source.generatedAt,
        userAction: log.userAction || null,
      });
    }
    return null;
  }

  async skipSuggestion(logId: string, token: SessionToken): Promise<void> {
    const api = getCompanyScopedAPI(this.api, token);
    unwrap(await api.updateReasoningLogAction(logId, 'skipped'));
  }

  async adoptSuggestion(logId: string, token: SessionToken): Promise<RegulationArticle> {
    const api = getCompanyScopedAPI(this.api, token);
    return unwrap<RegulationArticle>(await api.adoptReasoningSuggestion(logId));
  }

  private async findAssessedCandidates(
    api: GroundedReasoningApi,
    target: RegulationArticle,
  ): Promise<Array<{ article: RegulationArticle; regulationName: string; score: number }>> {
    const terms = extractTerms(`${target.title || ''} ${target.content || ''}`, 80)
      .sort((a, b) => b.length - a.length || a.localeCompare(b))
      .slice(0, MAX_SEARCH_TERMS);
    if (terms.length === 0) return [];
    const byId = new Map<string, { article: RegulationArticle; regulationName: string; score: number }>();
    for (const term of terms) {
      const page = unwrap<DocumentArticleSearchPage>(await api.searchArticles(term, { page: 1, limit: SEARCH_PAGE_LIMIT, assessedOnly: true }));
      for (const hit of page.items || []) {
        const article = hit.article as unknown as RegulationArticle;
        if (!article?.id || article.id === target.id) continue;
        const status = getAssessmentStatus(article);
        if (status !== 'compliant' && status !== 'non_compliant') continue;
        const previous = byId.get(article.id);
        byId.set(article.id, {
          article,
          regulationName: hit.regulationName || '未知法规',
          score: (previous?.score || 0) + 1,
        });
      }
    }
    return [...byId.values()];
  }
}

function buildGroundedPrompt(
  target: RegulationArticle,
  candidates: Array<{ article: RegulationArticle; regulationName: string; score: number }>,
  evidence: GroundedEvidence[],
): string {
  const candidateFacts = candidates.slice(0, MAX_CANDIDATES).map(item => ({
    articleId: item.article.id,
    regulationName: item.regulationName,
    articleNumber: item.article.articleNumber,
    title: item.article.title || '',
    content: item.article.content,
    previousAssessment: getAssessmentStatus(item.article),
  }));
  const targetEvidence = evidence.slice(0, MAX_EVIDENCE).map(item => ({
    id: item.id,
    fileName: item.fileName,
    sha256: item.sha256,
    note: item.note,
    noteSource: item.noteSource,
  }));
  return [
    '你是法规核对助手，只提出供人工审核的候选建议。不能把法规相似、历史条款结论或附件存在本身当成企业已落实的证明。',
    '只依据目标条款、列出的已判定候选条款和目标条款附件的人工备注。附件文件内容没有被读取；文件名和哈希仅用于识别附件。',
    '如果备注缺乏具体企业事实、来源不足或无法判断，candidateConclusion 必须为 null，并写明 missingInformation。不得补造企业事实或引用。',
    '仅返回一个 JSON 对象，不要代码围栏或额外文字。键必须为 candidateConclusion (true/false/null), citationArticleIds (当前候选 articleId 数组), evidenceIds (当前目标证据 id 数组), logicChain (字符串数组), missingInformation (字符串数组), recommendedActions (字符串数组)。',
    '目标条款：',
    JSON.stringify({ articleId: target.id, articleNumber: target.articleNumber, title: target.title || '', content: target.content }),
    '当前企业可引用的已判定法规候选：',
    JSON.stringify(candidateFacts),
    '目标条款附件元数据和人工备注：',
    JSON.stringify(targetEvidence),
  ].join('\n');
}

function citationFromDatabase(
  candidate: { article: RegulationArticle; regulationName: string; score: number },
  contentHash: string,
): GroundedCitation {
  const status = getAssessmentStatus(candidate.article);
  if (status !== 'compliant' && status !== 'non_compliant') throw new Error('引用条款状态不再是最终评价');
  return {
    articleId: candidate.article.id,
    contentHash,
    regulationName: candidate.regulationName,
    articleNumber: candidate.article.articleNumber,
    title: candidate.article.title || null,
    content: candidate.article.content,
    assessmentStatus: status,
    textScore: candidate.score,
    sourceAnchor: candidate.article.sourceAnchor,
  };
}

function toGroundedEvidence(item: ArticleEvidence): GroundedEvidence | null {
  const parsed = groundedEvidenceSchema.safeParse({
    id: item.id,
    articleId: item.articleId,
    fileName: item.fileName,
    sha256: item.sha256,
    byteSize: item.byteSize,
    mimeType: item.mimeType,
    note: item.note || '',
    noteSource: 'manual-attachment-note',
    createdAt: item.createdAt,
  });
  return parsed.success ? parsed.data : null;
}

function parseModelJson(value: unknown): unknown {
  if (typeof value !== 'string' || !value.trim()) throw new Error('模型没有返回 JSON 文本');
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('模型返回的内容不是有效 JSON');
  }
}

function unwrap<T>(value: unknown): T {
  if (value && typeof value === 'object' && 'success' in value) {
    const envelope = value as { success: boolean; data?: T; error?: string };
    if (!envelope.success) throw new Error(envelope.error || 'IPC 调用失败');
    return envelope.data as T;
  }
  return value as T;
}

async function sha256Text(value: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('当前环境不支持 WebCrypto SHA-256');
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function safeModelId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return 'configured-api';
  return value.trim().slice(0, 200);
}

function boundedStrings(values: string[], count: number): string[] {
  return values.slice(0, count).map(value => String(value).slice(0, 2000));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
}

export default GroundedReasoningService;
