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
  ? path.join(process.resourcesPath, 'models')
  : path.join(app.getAppPath(), 'models');
const MODEL_PATH = path.join(MODEL_DIR, 'all-MiniLM-L6-v2', 'model.onnx');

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

async function meanPooling(output: ort.Tensor, attentionMask: bigint[]): Promise<number[]> {
  const data = output.data as Float32Array;
  const dims = output.dims;
  const seqLen = dims[1];
  const hiddenSize = dims[2];

  const embedding = new Array(hiddenSize).fill(0);
  let maskSum = 0;

  for (let i = 0; i < seqLen; i++) {
    const mask = Number(attentionMask[i] || BigInt(0));
    maskSum += mask;
    for (let j = 0; j < hiddenSize; j++) {
      embedding[j] += data[i * hiddenSize + j] * mask;
    }
  }

  for (let j = 0; j < hiddenSize; j++) {
    embedding[j] /= Math.max(maskSum, 1);
  }

  let norm = 0;
  for (let j = 0; j < hiddenSize; j++) {
    norm += embedding[j] * embedding[j];
  }
  norm = Math.sqrt(norm);
  for (let j = 0; j < hiddenSize; j++) {
    embedding[j] /= Math.max(norm, 1e-10);
  }

  return embedding;
}

export async function getEmbedding(text: string): Promise<number[]> {
  if (!session) {
    throw new Error('模型未加载');
  }

  const { inputIds, attentionMask } = tokenize(text);

  const feeds = {
    input_ids: new ort.Tensor('int64', BigInt64Array.from(inputIds), [1, inputIds.length]),
    attention_mask: new ort.Tensor('int64', BigInt64Array.from(attentionMask), [1, attentionMask.length]),
  };

  const output = await session.run(feeds);
  const lastHidden = output['last_hidden_state'] as ort.Tensor;
  return meanPooling(lastHidden, attentionMask);
}

export async function computeSimilarity(text1: string, text2: string): Promise<number> {
  const [emb1, emb2] = await Promise.all([getEmbedding(text1), getEmbedding(text2)]);

  let dot = 0;
  for (let i = 0; i < emb1.length; i++) {
    dot += emb1[i] * emb2[i];
  }

  return Math.max(-1, Math.min(1, dot));
}

export async function computeBatchSimilarity(
  targetText: string,
  candidateTexts: string[]
): Promise<number[]> {
  const targetEmb = await getEmbedding(targetText);
  const results: number[] = [];

  for (const text of candidateTexts) {
    const emb = await getEmbedding(text);
    let dot = 0;
    for (let i = 0; i < targetEmb.length; i++) {
      dot += targetEmb[i] * emb[i];
    }
    results.push(Math.max(-1, Math.min(1, dot)));
  }

  return results;
}
