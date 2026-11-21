import path from 'node:path';
import fs from 'fs-extra';
import { app } from 'electron';
import log from 'electron-log';

const isPackaged = app.isPackaged;
const MODEL_DIR = isPackaged
  ? path.join((process as any).resourcesPath, 'models')
  : path.join(app.getAppPath(), 'models');
const MODEL_PATH = path.join(MODEL_DIR, 'all-MiniLM-L6-v2', 'model.onnx');

const EMBEDDING_UNAVAILABLE_REASON =
  '本地向量推理不可用：当前项目没有经过验证的配套 tokenizer、模型输入映射和 pooling 实现；已改用离线关键词检索。';

export interface EmbeddingCapability {
  available: false;
  reason: string;
}

let modelError = EMBEDDING_UNAVAILABLE_REASON;

/**
 * The former implementation assigned token ids from characters present in
 * each input. Those ids did not match the model vocabulary and could produce
 * arbitrary vectors. Until a real tokenizer/model/pooling path is supplied
 * and verified together, ONNX must remain unavailable.
 */
export async function initModel(): Promise<boolean> {
  try {
    if (!fs.existsSync(MODEL_PATH)) {
      modelError = `模型文件未找到: ${MODEL_PATH}。${EMBEDDING_UNAVAILABLE_REASON}`;
    } else {
      modelError = EMBEDDING_UNAVAILABLE_REASON;
    }
    log.warn(modelError);
  } catch (error: any) {
    modelError = `模型状态检查失败: ${error?.message || String(error)}。${EMBEDDING_UNAVAILABLE_REASON}`;
    log.warn(modelError);
  }
  return false;
}

export function getEmbeddingCapability(): EmbeddingCapability {
  return { available: false, reason: modelError || EMBEDDING_UNAVAILABLE_REASON };
}

export function getModelStatus(): {
  ready: false;
  error: string;
  path: string;
  embeddingAvailable: false;
  reason: string;
} {
  const reason = modelError || EMBEDDING_UNAVAILABLE_REASON;
  return {
    ready: false,
    error: reason,
    path: MODEL_PATH,
    embeddingAvailable: false,
    reason,
  };
}

function unavailable(): Error {
  const error = new Error(modelError || EMBEDDING_UNAVAILABLE_REASON) as Error & { code: string };
  error.code = 'MODEL_UNAVAILABLE';
  return error;
}

/** Kept for API compatibility; never returns synthetic embeddings. */
export async function getEmbedding(_text: string): Promise<number[]> {
  throw unavailable();
}

/** Kept for API compatibility; callers receive a typed IPC failure. */
export async function computeSimilarity(_text1: string, _text2: string): Promise<number> {
  throw unavailable();
}

/** Kept for API compatibility; callers receive a typed IPC failure. */
export async function computeBatchSimilarity(
  _targetText: string,
  _candidateTexts: string[],
): Promise<number[]> {
  throw unavailable();
}
