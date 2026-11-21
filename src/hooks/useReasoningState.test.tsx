import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GroundedReasoningResult } from '../contracts/grounding';
import { applyCompanySession } from '../renderer/api/companySession';
import type { GroundedReasoningService } from '../services/ReasoningService';
import type { RegulationArticle } from '../types';
import { useReasoningState } from './useReasoningState';

let revision = 100;

function article(id: string): RegulationArticle {
  return {
    id, regulationFileId: `${id}-file`, articleNumber: '第一条', title: '消防检查', content: '检查消防设施。',
    contentHash: '', isCompliant: null, judgmentMethod: 'pending_review', judgmentTime: null, judgmentConfidence: null,
  };
}

function suggestion(logId: string): GroundedReasoningResult {
  return {
    logId, conclusion: false, textRetrievalScore: 50, logicChain: ['需核对现场事实。'],
    missingInformation: [], recommendedActions: ['补充整改记录。'], citations: [], evidence: [],
    requiresManualReview: true, modelUsed: 'api', modelId: 'test-api', generatedAt: 123,
    userAction: null,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

afterEach(async () => {
  cleanup();
  await applyCompanySession({ companyId: null, revision: ++revision });
});

describe('useReasoningState operation identity', () => {
  it('ignores a delayed restoration after a new reasoning run starts', async () => {
    await applyCompanySession({ companyId: 'hook-company', revision: ++revision });
    const restoration = deferred<GroundedReasoningResult | null>();
    const service = { getLatestResult: vi.fn(() => restoration.promise) } as unknown as GroundedReasoningService;
    const { result } = renderHook(() => useReasoningState(article('target'), service));

    let runId: number | null = null;
    act(() => { runId = result.current.startReasoning(); });
    expect(runId).not.toBeNull();
    act(() => { result.current.completeReasoning(suggestion('new-log'), runId!); });
    await act(async () => {
      restoration.resolve(suggestion('stale-restored-log'));
      await restoration.promise;
    });

    expect(result.current.reasoningResult?.logId).toBe('new-log');
    expect(result.current.error).toBeNull();
  });

  it('does not let a late action for an old article mark a newer suggestion accepted or failed', async () => {
    await applyCompanySession({ companyId: 'hook-company', revision: ++revision });
    const service = {
      getLatestResult: vi.fn(async (articleId: string) => articleId === 'target-a' ? suggestion('old-log') : suggestion('new-log')),
    } as unknown as GroundedReasoningService;
    const { result, rerender } = renderHook(({ target }) => useReasoningState(target, service), {
      initialProps: { target: article('target-a') },
    });
    await waitFor(() => expect(result.current.reasoningResult?.logId).toBe('old-log'));

    let oldActionGeneration: number | null = null;
    act(() => { oldActionGeneration = result.current.beginResultAction('old-log'); });
    expect(oldActionGeneration).not.toBeNull();
    expect(result.current.actionBusy).toBe(true);
    expect(result.current.beginResultAction('old-log')).toBeNull();

    rerender({ target: article('target-b') });
    await waitFor(() => expect(result.current.reasoningResult?.logId).toBe('new-log'));
    act(() => {
      expect(result.current.adoptResult('old-log', oldActionGeneration!)).toBe(false);
      result.current.failReasoning('stale old-action failure', oldActionGeneration!);
      result.current.finishResultAction('old-log', oldActionGeneration!);
    });

    expect(result.current.reasoningResult).toMatchObject({ logId: 'new-log', userAction: null });
    expect(result.current.adopted).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.actionBusy).toBe(false);
  });
});
