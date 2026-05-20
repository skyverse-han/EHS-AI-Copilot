import React, { useState, useEffect, useCallback, useMemo, useDeferredValue } from 'react';
import { RegulationFile } from '../types';
import { CompanyInfo } from '../store/companyStore';
import { useRegulationStore } from '../store/regulationStore';
import { useUIStore } from '../store/uiStore';
import { useSettingsStore } from '../store/settingsStore';
import { useCompanyStore } from '../store/companyStore';
import { useFileUpload } from '../hooks/useFileUpload';
import { LoadingSpinner, toast, ConfirmDialog } from './ui';
import CategoryBadge from './CategoryBadge';
import FileInfoEditDialog from './FileInfoEditDialog';

interface ReportItem {
  id: string;
  regulation_file_id: string | null;
  generated_time: number;
  type: 'single' | 'enterprise';
  title: string;
  content: string;
}

interface ConfirmState {
  open: boolean;
  title: string;
  message: string;
  variant: 'danger' | 'warning';
  onConfirm: () => void;
}

const LeftPanel: React.FC = () => {
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDeferredValue(searchTerm);
  const [activeGroup, setActiveGroup] = useState<'regulations' | 'reports'>('regulations');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; fileId: string } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [showCompanyMenu, setShowCompanyMenu] = useState(false);
  const [editingFile, setEditingFile] = useState<RegulationFile | null>(null);
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set());
  const [confirmState, setConfirmState] = useState<ConfirmState>({
    open: false, title: '', message: '', variant: 'danger', onConfirm: () => {},
  });

  const regulationFiles = useRegulationStore(s => s.regulationFiles);
  const currentFile = useRegulationStore(s => s.currentFile);
  const isLoading = useRegulationStore(s => s.isLoading);
  const modelStatus = useRegulationStore(s => s.modelStatus);
  const loadRegulationFiles = useRegulationStore(s => s.loadRegulationFiles);
  const setCurrentFile = useRegulationStore(s => s.setCurrentFile);
  const deleteRegulationFile = useRegulationStore(s => s.deleteRegulationFile);
  const batchDeleteFiles = useRegulationStore(s => s.batchDeleteFiles);
  const loadArticles = useRegulationStore(s => s.loadArticles);
  const categories = useRegulationStore(s => s.categories);
  const selectedCategoryId = useRegulationStore(s => s.selectedCategoryId);
  const setSelectedCategory = useRegulationStore(s => s.setSelectedCategory);
  const loadCategories = useRegulationStore(s => s.loadCategories);
  const openTab = useUIStore(s => s.openTab);
  const openReportTab = useUIStore(s => s.openReportTab);
  const setShowSettings = useUIStore(s => s.setShowSettings);
  const isTabOpen = useUIStore(s => s.isTabOpen);
  const settings = useSettingsStore(s => s.settings);
  const loadSettings = useSettingsStore(s => s.loadSettings);
  const activeCompany = useCompanyStore(s => s.activeCompany);
  const companies = useCompanyStore(s => s.companies);
  const switchCompany = useCompanyStore(s => s.switchCompany);
  const deleteCompany = useCompanyStore(s => s.deleteCompany);

  const { isUploading, uploadProgress, handleFileSelect, handleDrop, fileInputRef } = useFileUpload();

  const filteredFiles = useMemo(() => regulationFiles.filter(f => {
    const matchesSearch = (f.regulationName || '').toLowerCase().includes(debouncedSearchTerm.toLowerCase()) ||
      (f.publishOrg || '').toLowerCase().includes(debouncedSearchTerm.toLowerCase());
    const matchesCategory = !selectedCategoryId || f.categoryId === selectedCategoryId;
    return matchesSearch && matchesCategory;
  }), [regulationFiles, debouncedSearchTerm, selectedCategoryId]);

  const [exporting, setExporting] = useState<string | null>(null);

  const handleExportInventory = useCallback(async () => {
    if (regulationFiles.length === 0) return;
    if (!window.electronAPI) { toast('当前环境不支持导出功能', 'error'); return; }
    setExporting('inventory');
    try {
      const result = await window.electronAPI.exportInventoryExcel();
      if (result?.success) {
        toast(`导出成功: ${result.data}`, 'success');
      } else if (result?.error && result.error !== '用户取消') {
        toast(`导出失败: ${result.error}`, 'error');
      }
    } catch (e: any) {
      toast(`导出失败: ${e.message}`, 'error');
    } finally {
      setExporting(null);
    }
  }, [regulationFiles.length]);

  const handleExportFileClauses = useCallback(async () => {
    if (!window.electronAPI) { toast('当前环境不支持导出功能', 'error'); return; }
    setExporting('clauses');
    try {
      const result = await window.electronAPI.exportFileClausesExcel();
      if (result?.success) {
        toast(`导出成功: ${result.data}`, 'success');
      } else if (result?.error && result.error !== '用户取消') {
        toast(`导出失败: ${result.error}`, 'error');
      }
    } catch (e: any) {
      toast(`导出失败: ${e.message}`, 'error');
    } finally {
      setExporting(null);
    }
  }, []);

  const toggleSelect = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedFileIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedFileIds(prev => {
      if (prev.size === filteredFiles.length) return new Set();
      return new Set(filteredFiles.map(f => f.id));
    });
  }, [filteredFiles]);

  const handleBatchDelete = useCallback(async () => {
    if (selectedFileIds.size === 0) return;
    const count = selectedFileIds.size;
    setConfirmState({
      open: true,
      title: '批量删除',
      message: `确定删除选中的 ${count} 个法规文件？相关条款和评价记录将一并删除。`,
      variant: 'danger',
      onConfirm: async () => {
        setConfirmState(prev => ({ ...prev, open: false }));
        try {
          await batchDeleteFiles(Array.from(selectedFileIds));
          setSelectedFileIds(new Set());
        } catch (e: any) {
          const msg = e?.message?.includes('not a function')
            ? '批量删除功能暂不可用，请尝试逐个删除文件'
            : (e?.message || '未知错误');
          toast(`批量删除失败: ${msg}`, 'error');
        }
      },
    });
  }, [selectedFileIds, batchDeleteFiles]);

  const handleBatchReport = useCallback(async () => {
    if (selectedFileIds.size === 0) return;
    if (!window.electronAPI) { toast('当前环境不支持生成报告', 'error'); return; }
    try {
      const result = await window.electronAPI.generateReport('enterprise', undefined, Array.from(selectedFileIds));
      if (result?.success) {
        toast(`报告生成成功: ${result.data.title}`, 'success');
      } else {
        toast(`生成报告失败: ${result?.error || '未知错误'}`, 'error');
      }
    } catch (e: any) {
      toast(`生成报告失败: ${e.message}`, 'error');
    }
  }, [selectedFileIds]);

  const loadReports = useCallback(async () => {
    if (!window.electronAPI) return;
    try {
      const result = await window.electronAPI.getReports();
      if (result.success) setReports(result.data || []);
    } catch (e) { console.error('加载报告失败:', e); }
  }, []);

  useEffect(() => {
    loadRegulationFiles();
    loadSettings();
    loadCategories();
  }, [loadRegulationFiles, loadSettings, loadCategories]);

  useEffect(() => {
    if (activeGroup === 'reports') loadReports();
  }, [activeGroup, loadReports]);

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
    setContextMenu(null);
    setConfirmState({
      open: true,
      title: '删除法规',
      message: '确定要删除此法规文件吗？相关的条款和评价记录将一并删除。',
      variant: 'danger',
      onConfirm: async () => {
        setConfirmState(prev => ({ ...prev, open: false }));
        await deleteRegulationFile(fileId);
      },
    });
  }, [deleteRegulationFile]);

  const handleGenerateReport = useCallback(async (fileId: string) => {
    if (!window.electronAPI) { toast('当前环境不支持生成报告', 'error'); setContextMenu(null); return; }
    try {
      const result = await window.electronAPI.generateReport('single', fileId);
      if (result.success) {
        toast('报告已生成，可在"合规报告"标签中查看', 'success');
        loadReports();
      }
    } catch (error) {
      console.error('生成报告失败:', error);
    }
    setContextMenu(null);
  }, [loadReports]);

  const handleExportMarkdown = useCallback(async (fileId: string) => {
    if (!window.electronAPI) { toast('当前环境不支持导出功能', 'error'); setContextMenu(null); return; }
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
        toast('已导出到数据目录', 'success');
      }
    } catch (error) {
      console.error('导出失败:', error);
    }
    setContextMenu(null);
  }, [regulationFiles]);


  const parentCategories = categories.filter(c => c.level === 1);
  const childCategories = selectedCategoryId
    ? categories.filter(c => c.level === 2 && c.parentId === selectedCategoryId)
    : [];

  const categoryCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const f of regulationFiles) {
      if (f.categoryId) {
        map.set(f.categoryId, (map.get(f.categoryId) || 0) + 1);
      }
    }
    return map;
  }, [regulationFiles]);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => setIsDragging(false);

  const handleDropFiles = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files).filter(
      f => f.name.endsWith('.pdf') || f.name.endsWith('.docx')
    );
    if (files.length === 0) return;
    await handleDrop(files);
  }, [handleDrop]);

  const handleDeleteCompany = useCallback(async (company: CompanyInfo) => {
    if (!window.electronAPI) { toast('当前环境不支持此操作', 'error'); return; }
    const { response } = await window.electronAPI.showMessageBox({
      type: 'warning',
      title: '确认删除公司',
      message: `确认删除「${company.name}」吗？`,
      detail: '删除后该公司的所有相关文件将被永久删除，建议在删除前进行数据备份。',
      buttons: ['取消', '确认删除'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 1) {
      try {
        await deleteCompany(company.id);
        setShowCompanyMenu(false);
      } catch (err: any) {
        await window.electronAPI.showMessageBox({
          type: 'error',
          title: '删除失败',
          message: '删除公司时发生错误',
          detail: err.message || '未知错误',
          buttons: ['确定'],
        });
      }
    }
  }, [deleteCompany]);

  return (
    <div
      className="h-full bg-bg-darkest flex flex-col select-none"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDropFiles}
    >
      {/* Brand header */}
      <div className="px-4 pt-4 pb-3">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: 'var(--brand-gradient)' }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5">
                <path d="M9 12l2 2 4-4"/><rect x="3" y="3" width="18" height="18" rx="2"/>
              </svg>
            </div>
            <h1 className="text-sm font-semibold text-text-heading tracking-tight">ComplianceVault</h1>
          </div>
          <button
            onClick={() => setShowSettings(true)}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors"
            title="设置"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>
          </button>
        </div>

        {/* Tab switcher */}
        <div className="flex bg-bg-dark rounded-xl p-0.5 mb-3">
          <button
            onClick={() => setActiveGroup('regulations')}
            className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeGroup === 'regulations'
                ? 'bg-bg-card text-text-heading shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            }`}
          >
            法规文件
          </button>
          <button
            onClick={() => setActiveGroup('reports')}
            className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeGroup === 'reports'
                ? 'bg-bg-card text-text-heading shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            }`}
          >
            合规报告
          </button>
        </div>

        {/* Upload button + search / Report actions */}
        {activeGroup === 'regulations' ? (
          <div className="space-y-2">
            <label className={`flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-xl border text-sm font-medium cursor-pointer transition-all group ${
              isUploading
                ? 'border-accent-primary/40 bg-accent-primary/5 text-accent-primary'
                : 'border-border text-text-secondary hover:bg-bg-hover hover:text-text-primary hover:border-accent-primary/40'
            }`}>
              {isUploading ? (
                <LoadingSpinner size="sm" />
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="transition-colors group-hover:text-accent-primary">
                  <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
                </svg>
              )}
              {isUploading ? '上传中...' : '上传法规文件'}
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx"
                multiple
                onChange={(e) => handleFileSelect(e.target.files)}
                disabled={isUploading}
                className="hidden"
              />
            </label>

            {/* 上传进度显示 */}
            {uploadProgress.length > 0 && (
              <div className="space-y-1.5">
                {uploadProgress.map(p => (
                  <div key={p.fileName} className="bg-bg-dark rounded-lg p-2 border border-border">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-text-primary truncate flex-1">{p.fileName}</span>
                      <span className={`text-text-muted ml-2 ${p.status === 'error' ? 'text-danger' : ''}`}>
                        {p.status === 'parsing' && '解析中'}
                        {p.status === 'identifying' && '识别条款'}
                        {p.status === 'saving' && '保存中'}
                        {p.status === 'reasoning' && '推理中'}
                        {p.status === 'done' && '完成'}
                        {p.status === 'error' && '失败'}
                      </span>
                    </div>
                    <div className="h-1 bg-bg-darkest rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          p.status === 'error' ? 'bg-danger' : 'bg-accent-primary'
                        }`}
                        style={{ width: `${p.progress}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* 导出按钮 */}
            <div className="flex gap-1.5">
              <button
                onClick={handleExportInventory}
                disabled={regulationFiles.length === 0 || exporting !== null}
                className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-border text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary hover:border-accent-primary/40 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                title="导出法规清单 Excel"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/>
                </svg>
                {exporting === 'inventory' ? '导出中...' : '法规清单'}
              </button>
              <button
                onClick={handleExportFileClauses}
                disabled={regulationFiles.length === 0 || exporting !== null}
                className="flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-border text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary hover:border-accent-primary/40 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                title="导出所有法规及条款 Excel"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/><line x1="16" y1="9" x2="12" y2="9"/>
                </svg>
                {exporting === 'clauses' ? '导出中...' : '法规条款'}
              </button>
            </div>

            <div className="relative">
              <svg className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
              <input
                type="text"
                placeholder="搜索法规..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-bg-dark border border-border rounded-xl text-xs text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary/50 transition-colors"
              />
            </div>

            {/* 分类筛选 */}
            {parentCategories.length > 0 && (
              <div className="mt-2">
                <div className="flex flex-wrap gap-1.5">
                  <button
                    onClick={() => setSelectedCategory(null)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                      !selectedCategoryId
                        ? 'bg-accent-primary text-white'
                        : 'bg-bg-dark text-text-muted hover:text-text-secondary hover:bg-bg-hover'
                    }`}
                  >
                    全部
                  </button>
                  {parentCategories.map(cat => {
                    const count = categoryCountMap.get(cat.id) || 0;
                    return (
                      <button
                        key={cat.id}
                        onClick={() => setSelectedCategory(selectedCategoryId === cat.id ? null : cat.id)}
                        className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                          selectedCategoryId === cat.id
                            ? 'bg-accent-primary text-white'
                            : 'bg-bg-dark text-text-muted hover:text-text-secondary hover:bg-bg-hover'
                        }`}
                      >
                        {cat.name}
                        {count > 0 && <span className="ml-1 opacity-60">({count})</span>}
                      </button>
                    );
                  })}
                </div>

                {/* 二级分类 */}
                {childCategories.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-1.5">
                    {childCategories.map(cat => {
                      const count = categoryCountMap.get(cat.id) || 0;
                      return (
                        <button
                          key={cat.id}
                          onClick={() => setSelectedCategory(selectedCategoryId === cat.id ? selectedCategoryId : cat.id)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-medium transition-colors ${
                            selectedCategoryId === cat.id
                              ? 'bg-accent-primary/80 text-white'
                              : 'bg-bg-dark/50 text-text-muted hover:text-text-secondary hover:bg-bg-hover'
                          }`}
                        >
                          {cat.name}
                          {count > 0 && <span className="ml-1 opacity-60">({count})</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <button
            onClick={async () => {
              if (!window.electronAPI) { toast('当前环境不支持生成报告', 'error'); return; }
              try {
                const result = await window.electronAPI.generateReport('enterprise');
                if (result.success) {
                  toast('企业整体报告已生成', 'success');
                  loadReports();
                }
              } catch (e) { console.error('生成报告失败:', e); }
            }}
            className="w-full px-3 py-2 rounded-xl text-sm font-medium text-white transition-all hover:opacity-90 active:opacity-80"
            style={{ background: 'var(--brand-gradient)' }}
          >
            生成企业整体报告
          </button>
        )}
      </div>

      {/* File/Report list */}
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {isDragging && (
          <div className="mb-2 p-6 border-2 border-dashed border-accent-primary/60 rounded-2xl text-center text-accent-primary text-sm bg-accent-primary/5">
            拖拽 PDF/Word 文件到此处上传
          </div>
        )}

        {activeGroup === 'regulations' ? (
          isLoading ? (
            <div className="flex items-center justify-center py-12">
              <LoadingSpinner size="md" text="加载法规文件..." />
            </div>
          ) : filteredFiles.length === 0 ? (
            <div className="text-center text-text-muted py-12">
              <div className="mb-3 opacity-40">
                <svg className="w-12 h-12 mx-auto" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
                  <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/>
                </svg>
              </div>
              <p className="text-sm font-medium">暂无法规文件</p>
              <p className="text-xs mt-1.5 text-text-muted">上传 PDF/Word 开始合规体检</p>
            </div>
          ) : (
            <>
              {/* 批量操作栏 */}
              {filteredFiles.length > 0 && (
                <div className={`flex items-center gap-2 px-2 py-1.5 mb-1 rounded-lg text-xs transition-all ${
                  selectedFileIds.size > 0 ? 'bg-accent-primary/10 border border-accent-primary/20' : ''
                }`}>
                  <label className="flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={selectedFileIds.size > 0 && selectedFileIds.size === filteredFiles.length}
                      ref={el => { if (el) el.indeterminate = selectedFileIds.size > 0 && selectedFileIds.size < filteredFiles.length; }}
                      onChange={toggleSelectAll}
                      className="w-3.5 h-3.5 rounded border-border text-accent-primary focus:ring-accent-primary/50 cursor-pointer"
                    />
                    <span className="text-text-muted">
                      {selectedFileIds.size > 0 ? `已选 ${selectedFileIds.size} 项` : '全选'}
                    </span>
                  </label>
                  {selectedFileIds.size > 0 && (
                    <div className="flex items-center gap-1 ml-auto">
                      <button
                        onClick={handleBatchReport}
                        className="px-2 py-1 rounded-md bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/20 transition-colors"
                      >
                        生成报告
                      </button>
                      <button
                        onClick={handleBatchDelete}
                        className="px-2 py-1 rounded-md bg-danger/10 text-danger hover:bg-danger/20 transition-colors"
                      >
                        批量删除
                      </button>
                    </div>
                  )}
                </div>
              )}

              {filteredFiles.map(file => {
                const isSelected = selectedFileIds.has(file.id);
                return (
                  <div
                    key={file.id}
                    onClick={() => handleFileClick(file)}
                    onContextMenu={e => handleContextMenu(e, file.id)}
                    className={`mb-1 p-3 rounded-xl cursor-pointer transition-all group relative ${
                      currentFile?.id === file.id
                        ? 'bg-bg-active shadow-sm'
                        : isSelected
                          ? 'bg-accent-primary/5 border border-accent-primary/15'
                          : 'hover:bg-bg-hover'
                    }`}
                    style={currentFile?.id === file.id ? {
                      borderLeft: '2px solid',
                      borderImage: 'var(--brand-gradient) 1',
                    } : undefined}
                  >
                    {/* Checkbox */}
                    <div
                      className="absolute top-3 left-2 z-10"
                      onClick={(e) => toggleSelect(file.id, e)}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {}}
                        className="w-3.5 h-3.5 rounded border-border text-accent-primary focus:ring-accent-primary/50 cursor-pointer"
                      />
                    </div>
                    <div className="pl-5">
                      <div className="flex items-center justify-between">
                        <div className="font-medium text-text-primary text-[13px] truncate flex-1 leading-tight" title={file.regulationName}>
                          {file.regulationName}
                        </div>
                        {isTabOpen(file.id) && (
                          <div className="w-1.5 h-1.5 rounded-full flex-shrink-0 ml-1.5" style={{ background: 'var(--brand-gradient)' }} />
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 mt-1">
                        {file.categoryName && (
                          <CategoryBadge categoryName={file.categoryName} size="sm" />
                        )}
                        <span className="text-[11px] text-text-muted">
                          {file.articleCount} 条款 · {file.complianceRate.toFixed(1)}%
                        </span>
                      </div>
                      <div className="mt-2 h-1 bg-bg-dark rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(file.complianceRate, 2)}%`,
                            background: file.complianceRate >= 80
                              ? 'linear-gradient(90deg, #34d399, #22d3ee)'
                              : file.complianceRate >= 50
                                ? 'linear-gradient(90deg, #fbbf24, #d97706)'
                                : 'linear-gradient(90deg, #f87171, #db2777)',
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </>
          )
        ) : (
          reports.length === 0 ? (
            <div className="text-center text-text-muted py-12 text-sm">
              <p>暂无合规报告</p>
              <p className="text-xs mt-1.5">右键法规文件 → 生成合规报告</p>
            </div>
          ) : (
            reports.map(report => (
              <div
                key={report.id}
                onClick={() => openReportTab(report.id, report.title)}
                className="mb-1 p-3 rounded-xl cursor-pointer transition-all hover:bg-bg-hover"
              >
                <div className="flex items-center justify-between">
                  <div className="font-medium text-text-primary text-[13px] truncate flex-1 leading-tight" title={report.title}>{report.title}</div>
                  <div className="flex space-x-1 flex-shrink-0 ml-2">
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!window.electronAPI) { toast('当前环境不支持导出功能', 'error'); return; }
                        const r = await window.electronAPI.showSaveDialog({
                          title: '导出报告',
                          defaultPath: `${report.title}.md`,
                          filters: [{ name: 'Markdown', extensions: ['md'] }],
                        });
                        if (!r.canceled && r.filePath) {
                          await window.electronAPI.exportReport(report.id, r.filePath);
                          toast('报告已导出', 'success');
                        }
                      }}
                      className="px-1.5 py-0.5 rounded-md text-text-muted hover:text-accent-primary hover:bg-accent-primary/10 transition-colors"
                      title="导出"
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmState({
                          open: true,
                          title: '删除报告',
                          message: '确定删除此报告？',
                          variant: 'danger',
                          onConfirm: async () => {
                            setConfirmState(prev => ({ ...prev, open: false }));
                            if (!window.electronAPI) return;
                            await window.electronAPI.deleteReport(report.id);
                            loadReports();
                          },
                        });
                      }}
                      className="px-1.5 py-0.5 rounded-md text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
                      title="删除"
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
                    </button>
                  </div>
                </div>
                <div className="text-[11px] text-text-muted mt-1">
                  {report.type === 'single' ? '单法规报告' : '企业整体报告'} · {new Date(report.generated_time).toLocaleDateString()}
                </div>
              </div>
            ))
          )
        )}
      </div>

      {/* Bottom status bar */}
      <div className="px-4 py-3 border-t border-border">
        {/* Company switcher */}
        <div className="relative mb-2">
          <button onClick={() => setShowCompanyMenu(!showCompanyMenu)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-bg-dark border border-border hover:bg-bg-hover transition-colors">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-6 h-6 rounded-lg flex items-center justify-center text-white text-[10px] font-bold flex-shrink-0" style={{ background: 'var(--brand-gradient)' }}>
                {(activeCompany?.name || 'C')[0]}
              </div>
              <span className="text-xs font-medium text-text-primary truncate">{activeCompany?.name || '未选择公司'}</span>
            </div>
            <svg className={`w-3 h-3 text-text-muted transition-transform ${showCompanyMenu ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polyline points="6,9 12,15 18,9" />
            </svg>
          </button>

          {showCompanyMenu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => { setShowCompanyMenu(false); }} />
              <div className="absolute bottom-full left-0 right-0 mb-1 z-50 bg-bg-darkest border border-border rounded-xl shadow-lg py-1.5 max-h-48 overflow-y-auto">
                {companies.map(c => {
                  const isActive = c.id === activeCompany?.id;
                  return (
                    <div key={c.id} className="flex items-center">
                      <button
                        onClick={() => { if (!isActive) { switchCompany(c.id); } setShowCompanyMenu(false); }}
                        className={`flex-1 flex items-center gap-2 px-3 py-2 text-xs transition-colors ${
                          isActive ? 'bg-bg-active text-text-primary' : 'text-text-secondary hover:bg-bg-hover'
                        }`}>
                        <div className="w-5 h-5 rounded flex items-center justify-center text-white text-[9px] font-bold flex-shrink-0" style={{ background: 'var(--brand-gradient)' }}>
                          {c.name[0]}
                        </div>
                        <span className="truncate">{c.name}</span>
                        {isActive && <span className="ml-auto text-accent-primary">✓</span>}
                      </button>
                      {!isActive && (
                        <button
                          onClick={(e) => { e.stopPropagation(); handleDeleteCompany(c); }}
                          className="px-2 py-2 text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
                          title="删除公司"
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                          </svg>
                        </button>
                      )}
                    </div>
                  );
                })}
                <div className="border-t border-border my-1" />
                <button onClick={() => {
                  setShowCompanyMenu(false);
                  useCompanyStore.setState({ needsSetup: true });
                }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
                  </svg>
                  新增公司
                </button>
              </div>
            </>
          )}
        </div>

        <button
          onClick={() => setShowSettings(true)}
          className="flex items-center gap-2 mb-1 w-full text-left hover:opacity-80 transition-opacity"
          title="点击打开设置配置语义模型"
        >
          <div className={`w-2 h-2 rounded-full ${modelStatus.ready ? 'bg-success' : modelStatus.error ? 'bg-danger' : 'bg-text-muted'}`} />
          <span className="text-[11px] text-text-muted">
            本地模型: {modelStatus.ready ? '就绪' : modelStatus.error ? '加载失败' : '未配置'}
          </span>
        </button>
        <div className="text-[11px] text-text-muted truncate">数据存储: {activeCompany?.dataPath || '未设置'}</div>
      </div>

      {/* Context menu */}
      {contextMenu && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setContextMenu(null)} />
          <div
            className="fixed z-50 bg-bg-darkest border border-border rounded-xl shadow-claude-lg py-1.5 min-w-[170px]"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            <button
              onClick={() => {
                const file = regulationFiles.find(f => f.id === contextMenu.fileId);
                if (file) handleFileClick(file);
                setContextMenu(null);
              }}
              className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
            >
              打开
            </button>
            <button
              onClick={() => {
                const file = regulationFiles.find(f => f.id === contextMenu.fileId);
                if (file) setEditingFile(file);
                setContextMenu(null);
              }}
              className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
            >
              编辑信息
            </button>
            <button
              onClick={() => handleGenerateReport(contextMenu.fileId)}
              className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
            >
              生成合规报告
            </button>
            <button
              onClick={() => handleExportMarkdown(contextMenu.fileId)}
              className="w-full text-left px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover transition-colors"
            >
              导出 Markdown
            </button>
            <div className="border-t border-border my-1" />
            <button
              onClick={() => handleDeleteFile(contextMenu.fileId)}
              className="w-full text-left px-3 py-2 text-[13px] text-danger hover:bg-danger/10 transition-colors"
            >
              删除
            </button>
          </div>
        </>
      )}

      {/* ConfirmDialog */}
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        variant={confirmState.variant}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState(prev => ({ ...prev, open: false }))}
      />

      {/* 文件信息编辑对话框 */}
      {editingFile && (
        <FileInfoEditDialog
          file={editingFile}
          isOpen={!!editingFile}
          onClose={() => setEditingFile(null)}
          onSave={() => {
            loadRegulationFiles();
            setEditingFile(null);
          }}
        />
      )}
    </div>
  );
};

export default LeftPanel;
