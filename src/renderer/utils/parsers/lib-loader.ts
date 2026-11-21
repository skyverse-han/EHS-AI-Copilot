/**
 * 第三方库统一加载器
 * 提供带缓存的动态导入管理，消除重复的加载逻辑
 */

type LibCache = Map<string, any>;

export class LibLoader {
  private static cache: LibCache = new Map();

  /** 加载 pdfjs-dist 库（含 Worker 配置） */
  static async loadPdfJs(): Promise<any> {
    if (this.cache.has('pdfjs')) {
      return this.cache.get('pdfjs');
    }

    const pdfjsLib = await import('pdfjs-dist');

    let workerUrl: string | null = null;
    try {
      // @ts-ignore - Vite 特有的 ?url 导入
      workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
    } catch {
      workerUrl = new URL(
        '../../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs',
        import.meta.url,
      ).href;
    }

    pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
    this.cache.set('pdfjs', pdfjsLib);
    return pdfjsLib;
  }

  /** 加载 mammoth 库（DOCX 解析） */
  static async loadMammoth(): Promise<any> {
    if (this.cache.has('mammoth')) {
      return this.cache.get('mammoth');
    }

    const mammoth = await import('mammoth');
    this.cache.set('mammoth', mammoth);
    return mammoth;
  }

  /** 清除所有缓存的库实例 */
  static clearCache(): void {
    this.cache.clear();
  }
}
