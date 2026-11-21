import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArticleEvidence, DocumentArticleSearchPage } from '../contracts/documents';
import type { GroundedReasoningApi } from './ReasoningService';
import { GroundedReasoningService } from './ReasoningService';
import { applyCompanySession, captureCompanySession } from '../renderer/api/companySession';
import type { RegulationArticle } from '../types';

const TARGET_ID = 'target-article';
const SOURCE_ID = 'source-article';
const EVIDENCE_ID = '49f71937-d728-4373-8ff1-c73773c8b9a5';
const LOG_ID = '29f71937-d728-4373-8ff1-c73773c8b9a5';

function hash(text: string): string { return crypto.createHash('sha256').update(text, 'utf8').digest('hex'); }

const targetArticle: RegulationArticle = {
  id: TARGET_ID, regulationFileId: 'target-file', articleNumber: '第三条', title: '消防设施检查',
  content: '企业应当定期检查消防设施并保存检查记录。', contentHash: 'legacy-target-hash',
  isCompliant: null, judgmentMethod: 'pending_review', judgmentTime: null, judgmentConfidence: null,
};
const sourceArticle: RegulationArticle = {
  id: SOURCE_ID, regulationFileId: 'other-file', articleNumber: '第八条', title: '消防设施维护',
  content: '消防设施应当定期检查，维护记录应当保存。', contentHash: 'legacy-source-hash',
  isCompliant: true, judgmentMethod: 'manual', judgmentTime: 10, judgmentConfidence: null,
};
const evidence: ArticleEvidence = {
  id: EVIDENCE_ID, articleId: TARGET_ID, fileName: '巡检记录.pdf',
  sha256: 'ab'.repeat(32), byteSize: 1234, mimeType: 'application/pdf',
  note: '2026年9月巡检发现一处灭火器压力不足，已登记维修。', createdAt: 50,
};

function api(overrides: Partial<GroundedReasoningApi> = {}) {
  const savedLogs: Array<Record<string, unknown>> = [];
  const searchCalls: Array<[string, any]> = [];
  const methods: GroundedReasoningApi = {
    getSettings: vi.fn(async () => ({ success: true as const, data: { apiEnabled: true, apiProvider: 'test', apiModel: 'mock-model', apiKey: 'test-secret' } })),
    searchArticles: vi.fn(async (query: string, options: any) => {
      searchCalls.push([query, options]);
      const page: DocumentArticleSearchPage = {
        items: [{ article: sourceArticle as any, regulationName: '消防安全管理规定', regulationFileId: sourceArticle.regulationFileId, articleNumber: sourceArticle.articleNumber, title: sourceArticle.title, content: sourceArticle.content }],
        total: 1, page: 1, limit: 200, offset: 0, hasMore: false,
      };
      return { success: true as const, data: page };
    }),
    listArticleEvidence: vi.fn(async () => ({ success: true as const, data: [evidence] })),
    callApiReasoning: vi.fn(async () => ({
      success: true as const,
      data: JSON.stringify({
        candidateConclusion: false,
        citationArticleIds: [SOURCE_ID],
        evidenceIds: [EVIDENCE_ID],
        logicChain: ['企业记录显示巡检发现缺陷，需核对整改闭环。'],
        missingInformation: ['需补充维修完成记录。'],
        recommendedActions: ['核实维修并留存验收记录。'],
      }),
    })),
    saveReasoningLog: vi.fn(async (log: Record<string, unknown>) => { savedLogs.push(log); return { success: true as const, data: undefined }; }),
    getReasoningLogs: vi.fn(async () => ({ success: true as const, data: [] })),
    updateReasoningLogAction: vi.fn(async () => ({ success: true as const, data: undefined })),
    adoptReasoningSuggestion: vi.fn(async () => ({ success: true as const, data: sourceArticle })),
    ...overrides,
  };
  return { methods, savedLogs, searchCalls };
}

async function serviceFor(methods: GroundedReasoningApi) {
  await applyCompanySession({ companyId: 'company-grounding-tests', revision: 42 });
  return new GroundedReasoningService({
    api: methods,
    hashText: async text => hash(text),
    now: () => 123456,
    createId: () => LOG_ID,
  });
}

afterEach(async () => {
  await applyCompanySession({ companyId: null, revision: 43 });
});

describe('grounded company-wide reasoning suggestions', () => {
  it('unwraps API IPC results, uses full-company search, and persists real source snapshots', async () => {
    const fake = api();
    const service = await serviceFor(fake.methods);
    const result = await service.performReasoning(targetArticle, captureCompanySession());

    expect(result).toMatchObject({ conclusion: false, requiresManualReview: true, modelUsed: 'api', modelId: 'mock-model' });
    expect(result.citations[0]).toMatchObject({ articleId: SOURCE_ID, regulationName: '消防安全管理规定', content: sourceArticle.content, contentHash: hash(sourceArticle.content) });
    expect(result.evidence[0]).toMatchObject({ id: EVIDENCE_ID, note: evidence.note, noteSource: 'manual-attachment-note' });
    expect(fake.searchCalls.length).toBeGreaterThan(0);
    expect(fake.searchCalls.every(([, options]) => !('regulationFileId' in options) && options.assessedOnly === true && options.limit === 200 && options.page === 1)).toBe(true);
    expect(fake.methods.callApiReasoning).toHaveBeenCalledOnce();
    const [settings, prompt] = (fake.methods.callApiReasoning as any).mock.calls[0];
    expect(settings.apiKey).toBe('test-secret');
    expect(prompt).not.toContain('test-secret');
    const saved = fake.savedLogs[0];
    expect(saved).toMatchObject({ id: LOG_ID, targetArticleId: TARGET_ID, targetArticleContent: targetArticle.content, userAction: null, requiresManualReview: true });
    expect((saved.provenance as any).citations[0].articleId).toBe(SOURCE_ID);
    expect((saved.provenance as any).companyId).toBe('company-grounding-tests');
  });

  it.each([
    ['invalid JSON false literal', 'false'],
    ['string false conclusion', JSON.stringify({ candidateConclusion: 'false', citationArticleIds: [SOURCE_ID], evidenceIds: [EVIDENCE_ID], logicChain: ['依据'], missingInformation: [], recommendedActions: [] })],
    ['cross-company article ID', JSON.stringify({ candidateConclusion: false, citationArticleIds: ['other-company-article'], evidenceIds: [EVIDENCE_ID], logicChain: ['依据'], missingInformation: [], recommendedActions: [] })],
    ['unknown evidence ID', JSON.stringify({ candidateConclusion: false, citationArticleIds: [SOURCE_ID], evidenceIds: ['59f71937-d728-4373-8ff1-c73773c8b9a5'], logicChain: ['依据'], missingInformation: [], recommendedActions: [] })],
  ])('persists a null manual-review record for %s', async (_label, response) => {
    const fake = api({ callApiReasoning: vi.fn(async () => ({ success: true as const, data: response })) });
    const service = await serviceFor(fake.methods);
    const result = await service.performReasoning(targetArticle, captureCompanySession());
    expect(result.conclusion).toBeNull();
    expect(result.requiresManualReview).toBe(true);
    expect(result.missingInformation.length).toBeGreaterThan(0);
    expect(fake.savedLogs).toHaveLength(1);
    expect((fake.savedLogs[0].provenance as any).suggestion.conclusion).toBeNull();
  });

  it('does not call the API or invent a conclusion when no evidence note contains enterprise facts', async () => {
    const blankEvidence = { ...evidence, note: '' };
    const fake = api({ listArticleEvidence: vi.fn(async () => ({ success: true as const, data: [blankEvidence] })) });
    const service = await serviceFor(fake.methods);
    const result = await service.performReasoning(targetArticle, captureCompanySession());
    expect(result.conclusion).toBeNull();
    expect(fake.methods.callApiReasoning).not.toHaveBeenCalled();
    expect(result.missingInformation.join(' ')).toContain('附件本身不能证明');
    expect(fake.savedLogs).toHaveLength(1);
  });

  it('follows the offline setting and saves null while exposing only keyword retrieval', async () => {
    const fake = api({ getSettings: vi.fn(async () => ({ success: true as const, data: { apiEnabled: false } })) });
    const service = await serviceFor(fake.methods);
    const result = await service.performReasoning(targetArticle, captureCompanySession());
    expect(result).toMatchObject({ conclusion: null, modelUsed: 'local', modelId: 'keyword-retrieval-v1' });
    expect(result.citations[0].articleId).toBe(SOURCE_ID);
    expect(fake.methods.callApiReasoning).not.toHaveBeenCalled();
    expect(fake.savedLogs).toHaveLength(1);
  });

  it('treats failed log persistence as a failed operation', async () => {
    const fake = api({ saveReasoningLog: vi.fn(async () => ({ success: false as const, error: 'forced save failure' })) });
    const service = await serviceFor(fake.methods);
    await expect(service.performReasoning(targetArticle, captureCompanySession())).rejects.toThrow('forced save failure');
  });

  it('only adopts through the atomic API and propagates adoption failures', async () => {
    const fake = api({ adoptReasoningSuggestion: vi.fn(async () => ({ success: false as const, error: 'stale citation' })) });
    const service = await serviceFor(fake.methods);
    await expect(service.adoptSuggestion(LOG_ID, captureCompanySession())).rejects.toThrow('stale citation');
    expect(fake.methods.updateReasoningLogAction).not.toHaveBeenCalled();
  });
});
