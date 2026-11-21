import path from 'node:path';
import { app, utilityProcess, type UtilityProcess } from 'electron';
import log from 'electron-log';
import { OCR_MAX_IMAGE_BYTES } from '../contracts/ocr';
import { AppError, ErrorCode } from './ipcWrapper';

const PAGE_TIMEOUT_MS = 120_000;
const WORKER_IDLE_MS = 30_000;
const MAX_IMAGE_SIDE = 8_192;
const MAX_IMAGE_PIXELS = 20_000_000;
const PNG_IHDR = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

interface OcrJob {
  id: string;
  finish: (result: string | AppError) => void;
}

let worker: UtilityProcess | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let activeJob: OcrJob | undefined;

function validateImage(image: Uint8Array): void {
  if (!(image instanceof Uint8Array) || image.byteLength < 33 || image.byteLength > OCR_MAX_IMAGE_BYTES) {
    throw new AppError(ErrorCode.INVALID_PARAMS, 'OCR 图像大小超出限制');
  }
  const header = Buffer.from(image.buffer, image.byteOffset, 24);
  if (!header.subarray(0, PNG_IHDR.length).equals(PNG_IHDR)) {
    throw new AppError(ErrorCode.INVALID_PARAMS, 'OCR 仅支持 PNG 图像');
  }
  const width = header.readUInt32BE(16);
  const height = header.readUInt32BE(20);
  if (!width || !height || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS) {
    throw new AppError(ErrorCode.INVALID_PARAMS, 'OCR 图像像素数超出限制');
  }
}

function stopWorker(): void {
  clearTimeout(idleTimer);
  const child = worker;
  worker = undefined;
  if (child && !child.kill() && !child.pid) {
    child.once('spawn', () => child.kill());
  }
}

function startWorker(): UtilityProcess {
  const modelDir = app.isPackaged
    ? path.join(process.resourcesPath, 'ocr')
    : path.join(__dirname, '..', 'src', 'assets', 'ocr');
  const child = utilityProcess.fork(path.join(__dirname, 'ocrWorker.js'), [modelDir], {
    serviceName: 'ComplianceVault OCR',
  });
  worker = child;
  child.on('error', () => {
    if (worker !== child) return;
    if (activeJob) {
      activeJob.finish(new AppError(ErrorCode.FEATURE_UNAVAILABLE, '离线 OCR 进程发生错误，请重试'));
    } else {
      stopWorker();
    }
  });
  child.once('exit', () => {
    if (worker !== child) return;
    clearTimeout(idleTimer);
    worker = undefined;
    activeJob?.finish(new AppError(ErrorCode.FEATURE_UNAVAILABLE, '离线 OCR 进程已退出，请重试'));
  });
  return child;
}

export async function recognizeOcrPage(id: string, image: Uint8Array, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) {
    throw new AppError(ErrorCode.COMPANY_SWITCH_IN_PROGRESS, '公司会话已变更，请重试');
  }
  if (activeJob) {
    throw new AppError('OCR_BUSY', '离线 OCR 正在识别其他页面，请稍后重试');
  }
  validateImage(image);
  clearTimeout(idleTimer);

  let child: UtilityProcess;
  try {
    child = worker ?? startWorker();
  } catch {
    throw new AppError(ErrorCode.FEATURE_UNAVAILABLE, '无法启动离线 OCR 进程，请重试');
  }

  return new Promise<string>((resolve, reject) => {
    const finish = (result: string | AppError) => {
      if (activeJob !== job) return;
      activeJob = undefined;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      child.off('message', receive);
      child.off('spawn', send);
      if (typeof result === 'string') {
        idleTimer = setTimeout(stopWorker, WORKER_IDLE_MS);
        idleTimer.unref();
        resolve(result);
      } else {
        stopWorker();
        reject(result);
      }
    };
    const job: OcrJob = { id, finish };
    const abort = () => finish(new AppError(ErrorCode.COMPANY_SWITCH_IN_PROGRESS, '公司会话已变更，请重试'));
    const receive = (result: { id: string; text?: string; error?: string; detail?: string } | undefined) => {
      if (result?.id !== id) return;
      if (result.detail) log.warn('离线 OCR 进程返回错误', result.detail);
      finish(typeof result.text === 'string'
        ? result.text
        : new AppError(ErrorCode.FEATURE_UNAVAILABLE, result.error ?? '离线 OCR 识别失败，请重试'));
    };
    const send = () => {
      try {
        child.postMessage({ id, image });
      } catch {
        finish(new AppError(ErrorCode.FEATURE_UNAVAILABLE, '无法向离线 OCR 进程发送图像，请重试'));
      }
    };
    const timeout = setTimeout(() => finish(new AppError('OCR_TIMEOUT', '离线 OCR 单页识别超时，请重试')), PAGE_TIMEOUT_MS);
    activeJob = job;
    signal?.addEventListener('abort', abort, { once: true });
    child.on('message', receive);
    if (child.pid) send();
    else child.once('spawn', send);
  });
}

export function cancelOcrPage(id: string): void {
  if (activeJob?.id === id) {
    activeJob.finish(new AppError(ErrorCode.USER_CANCELED, '已取消 OCR 识别'));
  }
}

export function disposeOcrWorker(): void {
  if (activeJob) cancelOcrPage(activeJob.id);
  else stopWorker();
}
