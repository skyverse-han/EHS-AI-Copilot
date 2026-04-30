import React, { useCallback, useRef } from 'react';
import { RegulationFile } from '../types';
import { useRegulationStore } from '../store/regulationStore';

const EmptyState: React.FC = () => {
  const { addRegulationFile } = useRegulationStore();
  const [isDragging, setIsDragging] = React.useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const processFiles = useCallback(async (files: File[]) => {
    const { parsePDF, parseWord, identifyArticles } = await import('../renderer/utils/fileParser');

    for (const file of files) {
      try {
        let parsedResult;
        if (file.name.endsWith('.pdf')) {
          parsedResult = await parsePDF(file);
        } else if (file.name.endsWith('.docx')) {
          parsedResult = await parseWord(file);
        } else {
          continue;
        }

        const identified = identifyArticles(parsedResult.text);
        const fileId = `reg-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

        const newFile: RegulationFile = {
          id: fileId,
          fileName: file.name,
          fileType: file.name.endsWith('.pdf') ? 'pdf' : 'docx',
          uploadTime: Date.now(),
          vaultFilePath: `regulations/${file.name.replace(/\.(pdf|docx)$/i, '.md')}`,
          regulationName: parsedResult.metadata.regulationName,
          publishOrg: parsedResult.metadata.publishOrg,
          publishDate: parsedResult.metadata.publishDate,
          effectiveDate: parsedResult.metadata.effectiveDate,
          articleCount: identified.length,
          complianceRate: 0,
          compliantCount: 0,
          nonCompliantCount: 0,
          notApplicableCount: 0,
          unjudgedCount: identified.length,
          autoJudgedCount: 0,
          manualJudgedCount: 0,
        };

        const newArticles = identified.map((art, idx) => ({
          id: `${fileId}-art-${idx}`,
          regulationFileId: fileId,
          articleNumber: art.articleNumber,
          title: art.articleNumber,
          content: art.content,
          contentHash: '',
          isCompliant: null as boolean | null | 'not_applicable',
          judgmentMethod: 'pending_review' as const,
          judgmentTime: null,
          judgmentConfidence: null,
        }));

        await addRegulationFile(newFile, newArticles);
      } catch (error) {
        console.error('文件解析失败:', error);
      }
    }
  }, [addRegulationFile]);

  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    await processFiles(Array.from(files));
  }, [processFiles]);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files).filter(
      f => f.name.endsWith('.pdf') || f.name.endsWith('.docx')
    );
    if (files.length > 0) await processFiles(files);
  }, [processFiles]);

  return (
    <div
      className="h-full flex items-center justify-center"
      onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      <div className={`text-center max-w-md p-8 rounded-xl transition-all ${
        isDragging ? 'bg-accent-primary/10 border-2 border-dashed border-accent-primary' : ''
      }`}>
        <svg className="w-16 h-16 mx-auto text-text-muted mb-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
          <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/>
          <line x1="12" y1="18" x2="12" y2="12"/><polyline points="9,15 12,12 15,15"/>
        </svg>
        <h3 className="text-lg font-medium text-text-secondary mb-2">上传法规文件开始合规体检</h3>
        <p className="text-sm text-text-muted mb-6">
          支持 PDF 和 Word 格式的法律法规文件
        </p>
        <label className="inline-block px-6 py-2.5 bg-accent-primary text-white rounded-lg cursor-pointer hover:bg-accent-primary/80 transition-colors font-medium">
          选择文件上传
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx"
            multiple
            onChange={handleFileUpload}
            className="hidden"
          />
        </label>
        <p className="mt-4 text-xs text-text-muted">
          或将文件拖拽到此处
        </p>
      </div>
    </div>
  );
};

export default EmptyState;
