import * as ort from 'onnxruntime-node';
import path from 'path';
import fs from 'fs-extra';
import { app } from 'electron';
import log from 'electron-log';

let session: ort.InferenceSession | null = null;
let modelReady = false;
let modelError: string | null = null;

const isPackaged = app.isPackaged;
const MODEL_DIR = isPackaged
  ? path.join((process as any).resourcesPath, 'models')
  : path.join(app.getAppPath(), 'models');
const MODEL_PATH = path.join(MODEL_DIR, 'all-MiniLM-L6-v2', 'model.onnx');

// Embedding LRU 缓存（上限 500 条）
const embeddingCache = new Map<string, number[]>();
const CACHE_MAX = 500;

function getCacheKey(text: string): string {
  // 简单哈希：取前 100 字符 + 长度
  return text.substring(0, 100) + '|' + text.length;
}

function cacheGet(key: string): number[] | undefined {
  const val = embeddingCache.get(key);
  if (val) {
    // LRU: 刷新位置
    embeddingCache.delete(key);
    embeddingCache.set(key, val);
  }
  return val;
}

function cacheSet(key: string, val: number[]) {
  if (embeddingCache.size >= CACHE_MAX) {
    // 淘汰最旧的
    const firstKey = embeddingCache.keys().next().value;
    embeddingCache.delete(firstKey);
  }
  embeddingCache.set(key, val);
}

export async function initModel(): Promise<boolean> {
  try {
    if (!fs.existsSync(MODEL_PATH)) {
      modelError = `模型文件未找到: ${MODEL_PATH}`;
      log.warn(modelError);
      return false;
    }
    session = await ort.InferenceSession.create(MODEL_PATH);
    modelReady = true;
    log.info('ONNX 模型加载成功');
    return true;
  } catch (error: any) {
    modelError = `模型加载失败: ${error.message}`;
    log.error(modelError);
    return false;
  }
}

export function getModelStatus(): { ready: boolean; error: string | null; path: string } {
  return { ready: modelReady, error: modelError, path: MODEL_PATH };
}

function tokenize(text: string): { inputIds: bigint[]; attentionMask: bigint[] } {
  const vocab: Record<string, number> = {};
  const chars = text.split('');
  const inputIds: bigint[] = [BigInt(101)]; // [CLS]
  const seen = new Set<string>();

  for (const char of chars) {
    if (!seen.has(char)) {
      const id = seen.size + 1000;
      vocab[char] = id;
      seen.add(char);
    }
    inputIds.push(BigInt(vocab[char] || 100));
    if (inputIds.length >= 127) break;
  }

  inputIds.push(BigInt(102)); // [SEP]
  const attentionMask = inputIds.map(() => BigInt(1));
  return { inputIds, attentionMask };
}

function meanPooling(data: Float32Array, seqLen: number, hiddenSize: number, attentionMask: bigint[]): number[] {
  const embedding = new Float32Array(hiddenSize);
  let maskSum = 0;

  for (let i = 0; i < seqLen; i++) {
    const mask = Number(attentionMask[i] || BigInt(0));
    maskSum += mask;
    for (let j = 0; j < hiddenSize; j++) {
      embedding[j] += data[i * hiddenSize + j] * mask;
    }
  }

  const invMaskSum = 1 / Math.max(maskSum, 1);
  let norm = 0;
  for (let j = 0; j < hiddenSize; j++) {
    embedding[j] *= invMaskSum;
    norm += embedding[j] * embedding[j];
  }

  const invNorm = 1 / Math.max(Math.sqrt(norm), 1e-10);
  const result = new Array(hiddenSize);
  for (let j = 0; j < hiddenSize; j++) {
    result[j] = embedding[j] * invNorm;
  }
  return result;
}

export async function getEmbedding(text: string): Promise<number[]> {
  if (!session) throw new Error('模型未加载');

  // 检查缓存
  const cacheKey = getCacheKey(text);
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const { inputIds, attentionMask } = tokenize(text);
  const feeds = {
    input_ids: new ort.Tensor('int64', BigInt64Array.from(inputIds), [1, inputIds.length]),
    attention_mask: new ort.Tensor('int64', BigInt64Array.from(attentionMask), [1, attentionMask.length]),
  };

  const output = await session.run(feeds);
  const lastHidden = output['last_hidden_state'] as ort.Tensor;
  const result = meanPooling(lastHidden.data as Float32Array, lastHidden.dims[1], lastHidden.dims[2], attentionMask);

  // 写入缓存
  cacheSet(cacheKey, result);
  return result;
}

export async function computeSimilarity(text1: string, text2: string): Promise<number> {
  const [emb1, emb2] = await Promise.all([getEmbedding(text1), getEmbedding(text2)]);
  let dot = 0;
  for (let i = 0; i < emb1.length; i++) dot += emb1[i] * emb2[i];
  return Math.max(-1, Math.min(1, dot));
}

// 优化：并行批量推理 + embedding 复用
const BATCH_SIZE = 10; // 每批并行推理数量

export async function computeBatchSimilarity(
  targetText: string,
  candidateTexts: string[]
): Promise<number[]> {
  if (candidateTexts.length === 0) return [];

  // 目标文本 embedding（有缓存直接命中）
  const targetEmb = await getEmbedding(targetText);

  // 分批并行计算候选文本 embedding
  const allEmbeddings: number[][] = new Array(candidateTexts.length);

  for (let i = 0; i < candidateTexts.length; i += BATCH_SIZE) {
    const batch = candidateTexts.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(batch.map(text => getEmbedding(text)));
    for (let j = 0; j < batchResults.length; j++) {
      allEmbeddings[i + j] = batchResults[j];
    }
  }

  // 批量计算余弦相似度
  const results = new Array(candidateTexts.length);
  for (let k = 0; k < allEmbeddings.length; k++) {
    let dot = 0;
    const emb = allEmbeddings[k];
    for (let i = 0; i < targetEmb.length; i++) dot += targetEmb[i] * emb[i];
    results[k] = Math.max(-1, Math.min(1, dot));
  }

  return results;
}
