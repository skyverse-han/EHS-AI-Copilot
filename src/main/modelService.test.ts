import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ existsSync: vi.fn(), warn: vi.fn() }));
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => 'test-app' } }));
vi.mock('electron-log', () => ({ default: { warn: mocks.warn } }));
vi.mock('fs-extra', () => ({ default: { existsSync: mocks.existsSync } }));

import { computeBatchSimilarity, computeSimilarity, getEmbedding, getModelStatus, initModel } from './modelService';

describe('model capability fails closed without a verified tokenizer and pooling path', () => {
  beforeEach(() => {
    mocks.existsSync.mockReturnValue(true);
    mocks.warn.mockClear();
  });

  it('does not report the ONNX file alone as a ready embedding model', async () => {
    await expect(initModel()).resolves.toBe(false);
    expect(getModelStatus()).toMatchObject({ ready: false, embeddingAvailable: false });
    expect(getModelStatus().reason).toContain('tokenizer');
    expect(mocks.warn).toHaveBeenCalled();
  });

  it('never returns generated embeddings or similarity scores', async () => {
    await expect(getEmbedding('消防安全')).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    await expect(computeSimilarity('消防安全', '防火检查')).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    await expect(computeBatchSimilarity('消防安全', ['防火检查'])).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
  });
});
