import type { PDFPageProxy } from 'pdfjs-dist';
import { OCR_MAX_IMAGE_BYTES } from '../../../contracts/ocr';
import {
  captureCompanySession,
  getCompanyScopedAPI,
  IpcRequestError,
  isCompanySessionCurrent,
  StaleCompanySessionError,
} from '../../api/companySession';
import { PARSER_CONSTANTS } from './constants';
import { throwIfAborted } from './base-parser';

export class OCRProcessor {
  private readonly sessionToken = captureCompanySession();

  async processPage(page: PDFPageProxy, signal?: AbortSignal): Promise<string> {
    throwIfAborted(signal);
    const bridge = window.electronAPI;
    if (!bridge?.recognizeOcrPage || !bridge.cancelOcrPage) {
      throw new Error('离线 OCR 需要 Electron 桌面应用');
    }
    if (!isCompanySessionCurrent(this.sessionToken)) throw new StaleCompanySessionError();

    const image = await this.renderPageImage(page, signal);
    throwIfAborted(signal);

    const api = getCompanyScopedAPI(bridge, this.sessionToken);
    const id = crypto.randomUUID();
    let abortRecognition: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      abortRecognition = () => {
        // 取消同一个请求，即使企业切换已经使 scoped API 失效。
        void bridge.cancelOcrPage(id).catch(() => undefined);
        reject(new DOMException('解析已取消', 'AbortError'));
      };
    });
    signal?.addEventListener('abort', abortRecognition, { once: true });
    try {
      const result = await Promise.race([api.recognizeOcrPage({ id, image }), aborted]);
      throwIfAborted(signal);
      return result.data;
    } catch (error) {
      if (error instanceof IpcRequestError && error.code === 'SESSION_STALE') {
        throw new StaleCompanySessionError();
      }
      throw error;
    } finally {
      signal?.removeEventListener('abort', abortRecognition);
    }
  }

  private async renderPageImage(page: PDFPageProxy, signal?: AbortSignal): Promise<Uint8Array> {
    const { width, height } = page.getViewport({ scale: 1 });
    if (!Number.isFinite(width * height) || width <= 0 || height <= 0) {
      throw new Error('PDF 页面尺寸无效');
    }
    const scale = Math.min(
      PARSER_CONSTANTS.OCR_SCALE,
      PARSER_CONSTANTS.OCR_MAX_SIDE / Math.max(width, height),
      Math.sqrt(PARSER_CONSTANTS.OCR_MAX_PIXELS / (width * height)),
    );
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error('无法创建 PDF 页面画布');
      const renderTask = page.render({ canvasContext: context, viewport, background: 'white' });
      const abortRender = () => renderTask.cancel();
      signal?.addEventListener('abort', abortRender, { once: true });
      try {
        await renderTask.promise;
      } catch (error) {
        throwIfAborted(signal);
        throw error;
      } finally {
        signal?.removeEventListener('abort', abortRender);
      }
      throwIfAborted(signal);

      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
      throwIfAborted(signal);
      if (!blob?.size || blob.size > OCR_MAX_IMAGE_BYTES) {
        throw new Error('PDF 页面图像为空或超过 OCR 大小限制');
      }
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}
