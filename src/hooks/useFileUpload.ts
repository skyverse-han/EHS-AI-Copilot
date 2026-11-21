import { useMemo, useRef } from 'react';
import { useDocumentImportStore } from '../store/documentImportStore';

export interface UploadProgress {
  jobId: string;
  fileName: string;
  status: 'queued' | 'parsing' | 'needs_review' | 'done' | 'error' | 'cancelled';
  progress: number;
  stage?: string | null;
}

interface UseFileUploadReturn {
  isUploading: boolean;
  uploadProgress: UploadProgress[];
  handleFileSelect: (files: FileList | null) => Promise<void>;
  handleDrop: (files: File[]) => Promise<void>;
  fileInputRef: React.RefObject<HTMLInputElement>;
}

export function useFileUpload(): UseFileUploadReturn {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const jobs = useDocumentImportStore(state => state.jobs);
  const activeJobId = useDocumentImportStore(state => state.activeJobId);
  const queuedJobIds = useDocumentImportStore(state => state.queuedJobIds);
  const submitFiles = useDocumentImportStore(state => state.submitFiles);

  const uploadProgress = useMemo(() => jobs
    .filter(job => ['pending', 'parsing', 'needs_review', 'failed', 'cancelled', 'interrupted', 'completed'].includes(job.status))
    .slice(0, 6)
    .map(job => ({
      jobId: job.id,
      fileName: job.fileName,
      status: job.status === 'pending' || queuedJobIds.includes(job.id) ? 'queued' as const
        : job.status === 'parsing' ? 'parsing' as const
          : job.status === 'needs_review' ? 'needs_review' as const
            : job.status === 'completed' ? 'done' as const
              : job.status === 'cancelled' ? 'cancelled' as const : 'error' as const,
      progress: Math.round(job.progress * 100),
      stage: job.stage,
    })), [jobs, queuedJobIds]);

  const submit = async (files: File[]) => {
    await submitFiles(files);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return {
    isUploading: activeJobId !== null || queuedJobIds.length > 0,
    uploadProgress,
    handleFileSelect: async files => {
      if (files) await submit(Array.from(files));
    },
    handleDrop: submit,
    fileInputRef,
  };
}

export default useFileUpload;
