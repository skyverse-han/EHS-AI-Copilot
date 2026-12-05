import { translate } from '@/i18n/translate';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentOriginal, ParsedDocumentCheckpoint, ParsedDocumentTextBlock, SourceAnchor } from '../../contracts/documents';
import { LibLoader } from '../../renderer/utils/parsers/lib-loader';

interface DocumentSourcePreviewProps {
  original: DocumentOriginal | null;
  checkpoint: ParsedDocumentCheckpoint | null;
  anchor?: SourceAnchor;
  onChooseBlock?: (block: ParsedDocumentTextBlock) => void;
}

const blockText = (text: string, block: ParsedDocumentTextBlock) => text.slice(block.textStart, block.textEnd);

const DocumentSourcePreview: React.FC<DocumentSourcePreviewProps> = ({ original, checkpoint, anchor, onChooseBlock }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<any>(null);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(1);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const isPdf = original?.fileType === 'pdf';
  const anchorPage = anchor?.kind === 'pdf' ? anchor.pageStart : 1;

  const blocks = useMemo(() => checkpoint?.blocks || [], [checkpoint]);
  const excerpt = anchor && checkpoint
    ? checkpoint.normalizedText.slice(anchor.textStart, anchor.textEnd)
    : '';

  useEffect(() => {
    setPdf(null);
    setPageCount(0);
    setLoadError(null);
    setRendering(false);
    if (!original || !isPdf) return;
    let disposed = false;
    let loadingTask: any;
    (async () => {
      try {
        const pdfjs = await LibLoader.loadPdfJs();
        if (disposed) return;
        const bytes = new Uint8Array(original.bytes.byteLength);
        bytes.set(original.bytes);
        loadingTask = pdfjs.getDocument({ data: bytes });
        const loaded = await loadingTask.promise;
        if (disposed) {
          await loaded.destroy?.();
          return;
        }
        setPdf(loaded);
        setPageCount(loaded.numPages);
      } catch (error) {
        if (!disposed) setLoadError(error instanceof Error ? error.message : translate('无法预览 PDF'));
      }
    })();
    return () => {
      disposed = true;
      void loadingTask?.destroy?.();
    };
  }, [original, isPdf]);

  useEffect(() => {
    setPage(anchorPage);
  }, [original, anchorPage]);

  useEffect(() => {
    if (!pdf || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: any;
    setRendering(true);
    setLoadError(null);
    (async () => {
      try {
        const pageProxy = await pdf.getPage(Math.max(1, Math.min(page, pageCount)));
        if (cancelled) return;
        const viewport = pageProxy.getViewport({ scale: 1.15 });
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error(translate('浏览器无法创建 PDF 预览画布'));
        renderTask = pageProxy.render({ canvasContext: context, viewport });
        await renderTask.promise;
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : translate('渲染 PDF 页面失败'));
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => {
      cancelled = true;
      try { renderTask?.cancel(); } catch { /* rendering may already be complete */ }
    };
  }, [pdf, page, pageCount]);

  const downloadOriginal = () => {
    if (!original) return;
    const bytes = new Uint8Array(original.bytes.byteLength);
    bytes.set(original.bytes);
    const url = URL.createObjectURL(new Blob([bytes.buffer], { type: isPdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = original.fileName.replace(/[\\/:*?"<>|]/g, '_');
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="min-h-0 flex flex-col rounded-xl border border-border bg-bg-darkest/70">
      <header className="flex items-center justify-between gap-3 px-3 py-2 border-b border-border">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-text-primary">{translate("原文来源")}</div>
          <div className="text-[11px] text-text-muted truncate">{original?.fileName || '未加载原文'}</div>
        </div>
        <button onClick={downloadOriginal} disabled={!original} className="shrink-0 px-2.5 py-1 rounded-lg border border-border text-[11px] text-text-secondary disabled:opacity-40 hover:bg-bg-hover">{translate("下载原文件")}</button>
      </header>

      {anchor && excerpt ? (
        <div className="border-b border-border px-3 py-2 max-h-28 overflow-y-auto">
          <div className="text-[10px] uppercase tracking-wide text-accent-primary mb-1">{translate("当前条款提取范围")}</div>
          <pre key={anchor.textStart} className="motion-content whitespace-pre-wrap break-words text-xs leading-relaxed text-text-secondary font-sans">{excerpt}</pre>
        </div>
      ) : (
        <p className="px-3 py-2 text-[11px] text-warning border-b border-border">{translate("当前条款没有可验证的来源定位。可从下方页/段建立人工核对定位。")}</p>
      )}

      {!original ? (
        <div role="status" className="motion-feedback p-6 text-center text-xs text-text-muted">{translate("正在读取已留存的原始文件…")}</div>
      ) : isPdf ? (
        <div className="min-h-0 flex-1 flex flex-col">
          <div className="flex flex-wrap items-center justify-center gap-2 px-3 py-2 border-b border-border text-xs">
            <button onClick={() => setPage(current => Math.max(1, current - 1))} disabled={page <= 1} className="px-2 py-1 rounded border border-border disabled:opacity-40">{translate("上一页")}</button>
            <label className="min-w-0 text-text-secondary">{translate("页码")} <input type="number" min={1} max={pageCount || undefined} value={page} onChange={event => setPage(Math.max(1, Number(event.target.value) || 1))} className="w-14 ml-1 px-1.5 py-1 rounded bg-bg-dark border border-border text-center text-text-primary" /></label>
            <span className="motion-number text-text-muted">/ {pageCount || '—'}</span>
            <button onClick={() => setPage(current => Math.min(pageCount || current, current + 1))} disabled={!pageCount || page >= pageCount} className="px-2 py-1 rounded border border-border disabled:opacity-40">{translate("下一页")}</button>
            {rendering && <span role="status" className="motion-feedback text-text-muted">{translate("渲染中")}</span>}
          </div>
          {loadError && <p role="alert" className="motion-feedback px-3 py-2 text-xs text-danger">{translate("PDF 预览失败：")}{loadError}</p>}
          <div className="min-h-0 flex-1 overflow-auto p-3 flex justify-center">
            <canvas ref={canvasRef} className="h-fit max-w-full rounded shadow-lg bg-white" aria-label={`PDF 第 ${page} 页`} />
          </div>
          <div className="max-h-28 overflow-y-auto border-t border-border">
            {blocks.map((block, index) => block.kind === 'pdf' ? (
              <button key={`${block.page}-${block.textStart}-${index}`} onClick={() => { setPage(block.page); onChooseBlock?.(block); }} className={`w-full px-3 py-1.5 text-left text-[11px] border-b border-border/50 hover:bg-bg-hover ${page === block.page ? 'text-accent-primary' : 'text-text-muted'}`}>
                第 {block.page} {translate("页 ·")} {blockText(checkpoint?.normalizedText || '', block).slice(0, 90)}
              </button>
            ) : null)}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <p className="px-3 py-2 text-[11px] text-text-muted">{translate("DOCX 文本预览按提取段落显示，不代表 Word 页面分页。")}</p>
          {blocks.map((block, index) => block.kind === 'docx' ? (
            <button key={`${block.paragraph}-${block.textStart}-${index}`} onClick={() => onChooseBlock?.(block)} className={`w-full px-3 py-2 text-left border-t border-border/50 transition-colors hover:bg-bg-hover ${anchor?.kind === 'docx' && block.paragraph >= anchor.paragraphStart && block.paragraph <= anchor.paragraphEnd ? 'bg-accent-primary/5' : ''}`}>
              <span className="block text-[10px] text-accent-primary mb-1">{translate("提取段")} {block.paragraph}</span>
              <span className="block whitespace-pre-wrap text-xs leading-relaxed text-text-secondary">{blockText(checkpoint?.normalizedText || '', block)}</span>
            </button>
          ) : null)}
          {!blocks.length && <div className="p-6 text-center text-xs text-text-muted">{translate("此文档没有可复核的提取段索引。")}</div>}
        </div>
      )}
    </section>
  );
};

export default DocumentSourcePreview;
