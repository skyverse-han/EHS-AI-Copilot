import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { IPCResult } from '../../../contracts/electronApi';
import { OCRProcessor } from './ocr-processor';

const originalApi = window.electronAPI;
afterEach(() => {
  vi.restoreAllMocks();
  window.electronAPI = originalApi;
});

describe('OCRProcessor cancellation', () => {
  it('cancels the active IPC request once, discards its late result and can start the next page', async () => {
    let finishFirst!: (result: IPCResult<string>) => void;
    const first = new Promise<IPCResult<string>>(resolve => { finishFirst = resolve; });
    const recognizeOcrPage = vi.fn()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ success: true, data: '下一页已继续识别' });
    const cancelOcrPage = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI = { ...originalApi, recognizeOcrPage, cancelOcrPage };

    const processor = new OCRProcessor();
    const testableProcessor = processor as unknown as {
      renderPageImage(page: PDFPageProxy, signal?: AbortSignal): Promise<Uint8Array>;
    };
    const image = new Uint8Array([137, 80, 78, 71]);
    vi.spyOn(testableProcessor, 'renderPageImage').mockResolvedValue(image);
    const page = {} as PDFPageProxy;
    const controller = new AbortController();
    const cancelled = processor.processPage(page, controller.signal);
    await vi.waitFor(() => expect(recognizeOcrPage).toHaveBeenCalledOnce());

    const request = recognizeOcrPage.mock.calls[0][0];
    expect(request.image).toBe(image);
    const rejected = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await rejected;
    expect(cancelOcrPage).toHaveBeenCalledExactlyOnceWith(request.id);

    await expect(processor.processPage(page)).resolves.toBe('下一页已继续识别');
    expect(recognizeOcrPage.mock.calls[1][0].id).not.toBe(request.id);
    finishFirst({ success: true, data: '上一页的过期结果' });
    expect(cancelOcrPage).toHaveBeenCalledOnce();
  });
});
