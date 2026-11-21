import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import type { OcrPageInput } from '../contracts/ocr';

const port = process.parentPort;
const modelDir = process.argv[2];
let worker: Worker | undefined;

async function loadWorker(): Promise<Worker> {
  // 5.1.1 初始化接受语言代码。通过只读缓存加载随应用打包的语言数据，
  // 同时显式指定本地语言目录，避免回退到默认 CDN。
  const initialized = await new Promise<Worker>((resolve, reject) => {
    void createWorker('chi_sim+eng', OEM.LSTM_ONLY, {
      gzip: false, cacheMethod: 'readOnly', cachePath: modelDir, langPath: modelDir, errorHandler: reject,
    })
      .then(resolve, reject);
  });
  await initialized.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
  return initialized;
}

port.on('message', async ({ data: { id, image } }: { data: OcrPageInput }) => {
  if (!worker) {
    try {
      worker = await loadWorker();
    } catch (error) {
      port.postMessage({ id, error: '无法加载离线 OCR 模型，请检查安装文件', detail: String(error).slice(0, 1000) });
      return;
    }
  }

  try {
    const png = Buffer.from(image.buffer, image.byteOffset, image.byteLength);
    const { data } = await worker.recognize(png, {}, { text: true, blocks: false, hocr: false, tsv: false });
    port.postMessage({ id, text: data.text });
  } catch (error) {
    port.postMessage({ id, error: '离线 OCR 无法识别此图像，请重试', detail: String(error).slice(0, 1000) });
  }
});
