import React, { useState, useEffect, useCallback } from 'react';
import { RegulationFile, Category } from '../types';
import { useRegulationStore } from '../store/regulationStore';
import { toast } from './ui';
import { captureCompanySession, isCompanySessionCurrent, StaleCompanySessionError } from '@/renderer/api/companySession';

interface FileInfoEditDialogProps {
  file: RegulationFile;
  isOpen: boolean;
  onClose: () => void;
  onSave: (updatedFile: RegulationFile) => void;
}

const parseChineseDate = (dateStr: string): string => {
  if (!dateStr) return '';
  const match = dateStr.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (match) {
    const [, y, m, d] = match;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return dateStr;
};

const FileInfoEditDialog: React.FC<FileInfoEditDialogProps> = ({ file, isOpen, onClose, onSave }) => {
  const categories = useRegulationStore(s => s.categories);
  const updateRegulationFile = useRegulationStore(s => s.updateRegulationFile);
  const updateFileCategory = useRegulationStore(s => s.updateFileCategory);
  const [formData, setFormData] = useState({
    regulationName: file.regulationName,
    publishOrg: file.publishOrg || '',
    publishDate: parseChineseDate(file.publishDate || ''),
    effectiveDate: parseChineseDate(file.effectiveDate || ''),
    categoryId: file.categoryId || '',
  });
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setFormData({
        regulationName: file.regulationName,
        publishOrg: file.publishOrg || '',
        publishDate: parseChineseDate(file.publishDate || ''),
        effectiveDate: parseChineseDate(file.effectiveDate || ''),
        categoryId: file.categoryId || '',
      });
    }
  }, [isOpen, file]);

  if (!isOpen) return null;

  // 获取一级分类
  const parentCategories = categories.filter(c => c.level === 1);
  // 获取二级分类
  const childCategories = categories.filter(c => c.level === 2);

  const handleSave = useCallback(async () => {
    const token = captureCompanySession();
    if (!token.companyId) return;
    setIsSaving(true);
    try {
      const updatedFile: RegulationFile = {
        ...file,
        regulationName: formData.regulationName,
        publishOrg: formData.publishOrg,
        publishDate: formData.publishDate,
        effectiveDate: formData.effectiveDate,
      };
      await updateRegulationFile(updatedFile);
      if (!isCompanySessionCurrent(token)) return;

      if (formData.categoryId !== (file.categoryId || '')) {
        if (formData.categoryId) {
          await updateFileCategory(file.id, formData.categoryId);
          if (!isCompanySessionCurrent(token)) return;
        }
      }

      if (!isCompanySessionCurrent(token)) return;
      onSave(updatedFile);
      onClose();
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCompanySessionCurrent(token)) return;
      console.error('保存文件信息失败:', error);
      toast(`保存文件信息失败: ${error instanceof Error ? error.message : '未知错误'}`, 'error');
    } finally {
      if (isCompanySessionCurrent(token)) setIsSaving(false);
    }
  }, [file, formData, updateRegulationFile, updateFileCategory, onSave, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ backgroundColor: 'rgba(0,0,0,0.6)' }} onClick={onClose}>
      <div
        className="bg-bg-darkest border border-border rounded-2xl w-full max-w-md mx-4"
        style={{ boxShadow: '0 8px 32px rgba(0,0,0,0.3)' }}
        onClick={e => e.stopPropagation()}
      >
        <div className="p-5 border-b border-border flex items-center justify-between">
          <h3 className="text-base font-semibold text-text-heading">编辑文件信息</h3>
          <button onClick={onClose} className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label className="block text-sm text-text-secondary mb-2 font-medium">法规名称</label>
            <input
              type="text"
              value={formData.regulationName}
              onChange={e => setFormData(prev => ({ ...prev, regulationName: e.target.value }))}
              className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
            />
          </div>

          <div>
            <label className="block text-sm text-text-secondary mb-2 font-medium">发布机构</label>
            <input
              type="text"
              value={formData.publishOrg}
              onChange={e => setFormData(prev => ({ ...prev, publishOrg: e.target.value }))}
              className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="file-publish-date" className="block text-sm text-text-secondary mb-2 font-medium">发布日期</label>
              <input
                id="file-publish-date"
                type="date"
                value={formData.publishDate}
                onChange={e => setFormData(prev => ({ ...prev, publishDate: e.target.value }))}
                className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
              />
            </div>
            <div>
              <label htmlFor="file-effective-date" className="block text-sm text-text-secondary mb-2 font-medium">生效日期</label>
              <input
                id="file-effective-date"
                type="date"
                value={formData.effectiveDate}
                onChange={e => setFormData(prev => ({ ...prev, effectiveDate: e.target.value }))}
                className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm text-text-secondary mb-2 font-medium">分类</label>
            <select
              value={formData.categoryId}
              onChange={e => setFormData(prev => ({ ...prev, categoryId: e.target.value }))}
              className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
            >
              <option value="">未分类</option>
              {parentCategories.map(parent => (
                <optgroup key={parent.id} label={parent.name}>
                  <option value={parent.id}>{parent.name}</option>
                  {childCategories
                    .filter(child => child.parentId === parent.id)
                    .map(child => (
                      <option key={child.id} value={child.id}>{parent.name} / {child.name}</option>
                    ))
                  }
                </optgroup>
              ))}
            </select>
          </div>
        </div>

        <div className="p-5 border-t border-border flex justify-end gap-2">
          <button onClick={onClose} disabled={isSaving} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary transition-colors disabled:opacity-50">
            取消
          </button>
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="px-5 py-2 rounded-xl text-sm font-medium text-white transition-all hover:opacity-90 disabled:opacity-50"
            style={{ background: 'var(--brand-gradient)' }}
          >
            {isSaving ? '保存中...' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default FileInfoEditDialog;
