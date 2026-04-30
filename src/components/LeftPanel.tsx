import React, { useEffect, useState, useRef, useCallback } from 'react';
import { RegulationFile } from '../types';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { useSettingsStore } from '../store/settingsStore';

const LeftPanel: React.FC = () => {
  const [searchTerm, setSearchTerm] = useState('');
  const [activeGroup, setActiveGroup] = useState<'regulations' | 'reports'>('regulations');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; fileId: string } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const {
    regulationFiles, currentFile, isLoading,
    loadRegulationFiles, setCurrentFile, addRegulationFile, deleteRegulationFile,
    loadArticles,
  } = useRegulationStore();
  const { openTab, setShowSettings, isTabOpen } = useUIStore();
  const { settings, loadSettings } = useSettingsStore();

  useEffect(() => {
    loadRegulationFiles();
    loadSettings();
  }, []);

  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;

    for (const file of Array.from(files)) {
      try {
        const { parsePDF, parseWord, identifyArticles } = await import('../renderer/utils/fileParser');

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
        console.error('文件上传失败:', error);
      }
    }

    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [addRegulationFile]);

  const handleFileClick = useCallback((file: RegulationFile) => {
    setCurrentFile(file);
    openTab(file.id, file.regulationName);
    loadArticles(file.id);
  }, [setCurrentFile, openTab, loadArticles]);

  const handleContextMenu = useCallback((e: React.MouseEvent, fileId: string) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, fileId });
  }, []);

  const handleDeleteFile = useCallback(async (fileId: string) => {
    if (confirm('确定要删除此法规文件吗？相关的条款和评价记录将一并删除。')) {
      await deleteRegulationFile(fileId);
    }
    setContextMenu(null);
  }, [deleteRegulationFile]);

  const handleGenerateReport = useCallback(async (fileId: string) => {
    try {
      const result = await window.electronAPI.generateReport('single', fileId);
      if (result.success) {
        alert('报告已生成');
      }
    } catch (error) {
      console.error('生成报告失败:', error);
    }
    setContextMenu(null);
  }, []);

  const handleExportMarkdown = useCallback(async (fileId: string) => {
    try {
      const file = regulationFiles.find(f => f.id === fileId);
      if (!file) return;
      const result = await window.electronAPI.showSaveDialog({
        title: '导出 Markdown',
        defaultPath: `${file.regulationName}.md`,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (!result.canceled && result.filePath) {
        await window.electronAPI.syncToVault(fileId);
        alert('已导出到 Vault 目录');
      }
    } catch (error) {
      console.error('导出失败:', error);
    }
    setContextMenu(null);
  }, [regulationFiles]);

  const filteredFiles = regulationFiles.filter(f =>
    f.regulationName.toLowerCase().includes(searchTerm.toLowerCase()) ||
    f.publishOrg?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => setIsDragging(false);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files).filter(
      f => f.name.endsWith('.pdf') || f.name.endsWith('.docx')
    );
    if (files.length === 0) return;

    for (const file of files) {
      try {
        const { parsePDF, parseWord, identifyArticles } = await import('../renderer/utils/fileParser');
        let parsedResult;
        if (file.name.endsWith('.pdf')) {
          parsedResult = await parsePDF(file);
        } else {
          parsedResult = await parseWord(file);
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
        console.error('拖拽上传失败:', error);
      }
    }
  }, [addRegulationFile]);

  return (
    <div
      className="h-full bg-bg-darkest flex flex-col select-none"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 顶部品牌和工具栏 */}
      <div className="p-3 border-b border-border">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-bold text-text-heading tracking-wide">ComplianceVault</h2>
          <div className="flex space-x-1">
            <button
              onClick={() => setShowSettings(true)}
              className="w-6 h-6 flex items-center justify-center rounded text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors"
              title="设置"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>
            </button>
          </div>
        </div>

        {/* 分组切换 */}
        <div className="flex space-x-1 mb-2">
          <button
            onClick={() => setActiveGroup('regulations')}
            className={`px-2 py-1 rounded text-xs font-medium transition-colors ${
              activeGroup === 'regulations' ? 'bg-accent-primary text-white' : 'text-text-secondary hover:bg-bg-hover'
            }`}
          >
            法规文件
          </button>
          <button
            onClick={() => setActiveGroup('reports')}
            className={`px-2 py-1 rounded text-xs font-medium transition-colors ${
              activeGroup === 'reports' ? 'bg-accent-primary text-white' : 'text-text-secondary hover:bg-bg-hover'
            }`}
          >
            合规报告
          </button>
        </div>

        {/* 上传和搜索 */}
        <div className="flex space-x-1">
          <label className="flex-shrink-0 px-2 py-1 bg-accent-primary text-white rounded text-xs cursor-pointer hover:bg-accent-primary/80 transition-colors">
            + 上传
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx"
              multiple
              onChange={handleFileUpload}
              className="hidden"
            />
          </label>
          <input
            type="text"
            placeholder="搜索..."
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            className="flex-1 px-2 py-1 bg-bg-card border border-border rounded text-xs text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-primary"
          />
        </div>
      </div>

      {/* 文件列表 */}
      <div className="flex-1 overflow-y-auto p-2">
        {isDragging && (
          <div className="mb-2 p-4 border-2 border-dashed border-accent-primary rounded-lg text-center text-accent-primary text-sm">
            拖拽 PDF/Word 文件到此处上传
          </div>
        )}

        {activeGroup === 'regulations' ? (
          isLoading ? (
            <div className="text-center text-text-muted py-8 text-sm">加载中...</div>
          ) : filteredFiles.length === 0 ? (
            <div className="text-center text-text-muted py-8">
              <div className="text-3xl mb-2 opacity-50">
                <svg className="w-10 h-10 mx-auto" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/></svg>
              </div>
              <p className="text-sm">暂无法规文件</p>
              <p className="text-xs mt-1 text-text-muted">上传 PDF/Word 开始合规体检</p>
            </div>
          ) : (
            filteredFiles.map(file => (
              <div
                key={file.id}
                onClick={() => handleFileClick(file)}
                onContextMenu={e => handleContextMenu(e, file.id)}
                className={`mb-1.5 p-2.5 rounded-md cursor-pointer transition-all group ${
                  currentFile?.id === file.id
                    ? 'bg-bg-active border-l-2 border-accent-primary'
                    : 'bg-bg-card hover:bg-bg-hover'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="font-medium text-text-primary text-sm truncate flex-1">
                    {file.regulationName}
                  </div>
                  {isTabOpen(file.id) && (
                    <div className="w-1.5 h-1.5 rounded-full bg-accent-primary flex-shrink-0 ml-1" />
                  )}
                </div>
                <div className="text-xs text-text-secondary mt-0.5">
                  {file.articleCount} 条 | {file.complianceRate.toFixed(1)}%
                </div>
                <div className="mt-1.5 h-1 bg-border rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      file.complianceRate >= 80 ? 'bg-success' : file.complianceRate >= 50 ? 'bg-warning' : 'bg-danger'
                    }`}
                    style={{ width: `${Math.max(file.complianceRate, 2)}%` }}
                  />
                </div>
              </div>
            ))
          )
        ) : (
          <div className="text-center text-text-muted py-8 text-sm">
            <p>报告将在生成后显示在此</p>
            <p className="text-xs mt-1">右键法规文件 → 生成合规报告</p>
          </div>
        )}
      </div>

      {/* 底部状态栏 */}
      <div className="p-2 border-t border-border text-xs text-text-muted space-y-0.5">
        <div className="flex items-center space-x-1">
          <div className={`w-1.5 h-1.5 rounded-full ${settings.modelPath ? 'bg-success' : 'bg-text-muted'}`} />
          <span>本地模型: {settings.modelPath ? '就绪' : '未配置'}</span>
        </div>
        <div className="truncate">Vault: {settings.vaultPath || '未设置'}</div>
      </div>

      {/* 右键菜单 */}
      {contextMenu && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setContextMenu(null)} />
          <div
            className="fixed z-50 bg-bg-darkest border border-border rounded-md shadow-lg py-1 min-w-[160px]"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            <button
              onClick={() => {
                const file = regulationFiles.find(f => f.id === contextMenu.fileId);
                if (file) handleFileClick(file);
                setContextMenu(null);
              }}
              className="w-full text-left px-3 py-1.5 text-sm text-text-primary hover:bg-bg-hover"
            >
              打开
            </button>
            <button
              onClick={() => handleGenerateReport(contextMenu.fileId)}
              className="w-full text-left px-3 py-1.5 text-sm text-text-primary hover:bg-bg-hover"
            >
              生成合规报告
            </button>
            <button
              onClick={() => handleExportMarkdown(contextMenu.fileId)}
              className="w-full text-left px-3 py-1.5 text-sm text-text-primary hover:bg-bg-hover"
            >
              导出 Markdown
            </button>
            <div className="border-t border-border my-1" />
            <button
              onClick={() => handleDeleteFile(contextMenu.fileId)}
              className="w-full text-left px-3 py-1.5 text-sm text-danger hover:bg-danger/10"
            >
              删除
            </button>
          </div>
        </>
      )}
    </div>
  );
};

export default LeftPanel;
