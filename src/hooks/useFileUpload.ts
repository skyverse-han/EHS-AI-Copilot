import { useState, useCallback, useRef } from 'react';
import { RegulationFile } from '../types';
import { useRegulationStore } from '../store/regulationStore';
import { useSettingsStore } from '../store/settingsStore';

interface UploadProgress {
  fileName: string;
  status: 'parsing' | 'ocr' | 'identifying' | 'classifying' | 'saving' | 'reasoning' | 'done' | 'error';
  progress: number;
}

interface UseFileUploadReturn {
  isUploading: boolean;
  uploadProgress: UploadProgress[];
  handleFileSelect: (files: FileList | null) => Promise<void>;
  handleDrop: (files: File[]) => Promise<void>;
  fileInputRef: React.RefObject<HTMLInputElement>;
}

export function useFileUpload(): UseFileUploadReturn {
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { addRegulationFile } = useRegulationStore();
  const { settings } = useSettingsStore();

  const updateProgress = useCallback((fileName: string, status: UploadProgress['status'], progress: number) => {
    setUploadProgress(prev => {
      const existing = prev.find(p => p.fileName === fileName);
      if (existing) {
        return prev.map(p => p.fileName === fileName ? { ...p, status, progress } : p);
      }
      return [...prev, { fileName, status, progress }];
    });
  }, []);

  const processFile = useCallback(async (file: File) => {
    const { parsePDF, parseWord, identifyArticles } = await import('../renderer/utils/fileParser');

    updateProgress(file.name, 'parsing', 10);
    let parsedResult;
    if (file.name.endsWith('.pdf')) {
      parsedResult = await parsePDF(file, (stage, progress) => {
        const isOCR = stage.includes('OCR') || stage.includes('扫描') || stage.includes('预处理');
        updateProgress(file.name, isOCR ? 'ocr' : 'parsing', Math.round(10 + progress * 30));
      });
    } else if (file.name.endsWith('.docx')) {
      parsedResult = await parseWord(file);
    } else {
      throw new Error('不支持的文件格式');
    }

    updateProgress(file.name, 'identifying', 40);
    const identified = identifyArticles(parsedResult.text);

    // 自动分类
    updateProgress(file.name, 'classifying', 55);
    let classification = {
      categoryId: null as string | null,
      categoryName: null as string | null,
      categoryConfidence: null as number | null,
      categoryManuallySet: false,
    };
    try {
      const { classifyRegulation } = await import('../services/classifier');
      const categories = useRegulationStore.getState().categories;
      if (categories.length > 0) {
        const result = classifyRegulation(parsedResult.text, file.name, parsedResult.metadata.regulationName, categories);
        classification = {
          categoryId: result.categoryId,
          categoryName: result.categoryName,
          categoryConfidence: result.confidence,
          categoryManuallySet: false,
        };
      }
    } catch (e) {
      console.warn('自动分类失败，跳过:', e);
    }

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
      categoryId: classification.categoryId,
      categoryName: classification.categoryName,
      categoryConfidence: classification.categoryConfidence,
      categoryManuallySet: classification.categoryManuallySet,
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

    updateProgress(file.name, 'saving', 70);
    await addRegulationFile(newFile, newArticles);

    if (settings.autoReasoning && newArticles.length > 0) {
      updateProgress(file.name, 'reasoning', 85);
      try {
        const { default: ReasoningEngine } = await import('../reasoning/ReasoningEngine');
        const engine = new ReasoningEngine();
        const store = useRegulationStore.getState();
        const historicalArticles = store.articles.filter(
          a => a.regulationFileId !== fileId && a.isCompliant !== null && a.isCompliant !== 'not_applicable'
        );

        for (const art of newArticles) {
          try {
            const result = await engine.performReasoning(art, historicalArticles);
            if (result.conclusion !== null) {
              const status: boolean | null = result.conclusion === true ? true : result.conclusion === false ? false : null;
              await store.updateArticleStatus(art.id, status);
              await store.updateArticleReasoning(art.id, {
                sourceArticleId: '',
                sourceRegulationName: result.sourceReference?.regulationName || '',
                sourceArticleNumber: result.sourceReference?.articleNumber || '',
                similarity: result.sourceReference?.similarity || 0,
                logicChain: Array.isArray(result.logicChain) ? result.logicChain.join('\n') : result.logicChain || '',
                confidence: result.confidence || 0,
                modelUsed: 'local',
              });
            }
          } catch (e) { /* 跳过单个条款错误 */ }
        }
      } catch (e) { console.warn('自动推理失败:', e); }
    }

    updateProgress(file.name, 'done', 100);
  }, [addRegulationFile, settings.autoReasoning, updateProgress]);

  const handleFiles = useCallback(async (files: File[]) => {
    setIsUploading(true);
    setUploadProgress([]);

    const validFiles = files.filter(f => f.name.endsWith('.pdf') || f.name.endsWith('.docx'));

    for (const file of validFiles) {
      try {
        await processFile(file);
      } catch (error) {
        console.error(`文件上传失败: ${file.name}`, error);
        updateProgress(file.name, 'error', 0);
      }
    }

    setIsUploading(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [processFile, updateProgress]);

  const handleFileSelect = useCallback(async (files: FileList | null) => {
    if (!files) return;
    await handleFiles(Array.from(files));
  }, [handleFiles]);

  const handleDrop = useCallback(async (files: File[]) => {
    await handleFiles(files);
  }, [handleFiles]);

  return {
    isUploading,
    uploadProgress,
    handleFileSelect,
    handleDrop,
    fileInputRef,
  };
}

export default useFileUpload;
