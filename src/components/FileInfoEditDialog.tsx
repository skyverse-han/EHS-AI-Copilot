import { translate } from '@/i18n/translate';
import React, { useState, useLayoutEffect, useRef } from 'react';
import type { RegulationFile, RegulationFileMetadataUpdate } from '../types';
import { useRegulationStore } from '../store/regulationStore';
import { toast } from './ui';
import { ModalSurface } from './ui/ModalSurface';
import { captureCompanySession, isCompanySessionCurrent, StaleCompanySessionError } from '@/renderer/api/companySession';

interface FileInfoEditDialogProps {
  file: RegulationFile | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: () => void;
}

const parseChineseDate = (dateStr: string): string => {
  if (!dateStr) return '';
  const match = dateStr.match(/(\d{4}{translate(")年(\\d")}{1,2}{translate(")月(\\d")}{1,2})日/);
  if (match) {
    const [, y, m, d] = match;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  return dateStr;
};

const fieldsFor = (file: RegulationFile | null) => ({
  regulationName: file?.regulationName ?? '',
  publishOrg: file?.publishOrg ?? '',
  publishDate: parseChineseDate(file?.publishDate ?? ''),
  effectiveDate: parseChineseDate(file?.effectiveDate ?? ''),
  categoryId: file?.categoryId ?? '',
});

const metadataKeys = ['regulationName', 'publishOrg', 'publishDate', 'effectiveDate'] as const;

const FileInfoEditDialog: React.FC<FileInfoEditDialogProps> = ({ file, isOpen, onClose, onSave }) => {
  const categories = useRegulationStore(s => s.categories);
  const updateRegulationFile = useRegulationStore(s => s.updateRegulationFile);
  const updateFileCategory = useRegulationStore(s => s.updateFileCategory);
  const [formData, setFormData] = useState(() => fieldsFor(file));
  const [isSaving, setIsSaving] = useState(false);
  const editSnapshot = useRef<{ id: string; fields: ReturnType<typeof fieldsFor>; session: ReturnType<typeof captureCompanySession> } | null>(null);
  const request = useRef(0);

  useLayoutEffect(() => {
    if (!isOpen || !file) return;
    const fields = fieldsFor(file);
    editSnapshot.current = { id: file.id, fields, session: captureCompanySession() };
    setFormData(fields);
    setIsSaving(false);
    return () => { request.current += 1; };
  }, [isOpen, file?.id]);

  // 获取一级分类
  const parentCategories = categories.filter(c => c.level === 1);
  // 获取二级分类
  const childCategories = categories.filter(c => c.level === 2);

  const handleSave = async () => {
    const edit = editSnapshot.current;
    if (!edit?.session.companyId || !isCompanySessionCurrent(edit.session) || isSaving) return;
    const id = ++request.current;
    const isCurrent = () => id === request.current && isCompanySessionCurrent(edit.session);
    setIsSaving(true);
    try {
      const update: RegulationFileMetadataUpdate = { id: edit.id };
      for (const key of metadataKeys) {
        if (formData[key] !== edit.fields[key]) update[key] = formData[key];
      }
      if (metadataKeys.some(key => update[key] !== undefined)) {
        await updateRegulationFile(update);
        if (!isCurrent()) return;
      }

      if (formData.categoryId && formData.categoryId !== edit.fields.categoryId) {
        await updateFileCategory(edit.id, formData.categoryId);
        if (!isCurrent()) return;
      }

      onSave();
    } catch (error) {
      if (error instanceof StaleCompanySessionError || !isCurrent()) return;
      console.error(translate('保存文件信息失败:'), error);
      toast(translate(`保存文件信息失败: ${error instanceof Error ? error.message : '未知错误'}`), 'error');
    } finally {
      if (isCurrent()) setIsSaving(false);
    }
  };

  return (
    <ModalSurface
      show={isOpen && Boolean(file)}
      onCancel={() => { if (!isSaving) onClose(); }}
      labelledBy="file-info-edit-title"
      className="max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-border bg-bg-darkest shadow-claude-lg"
    >
        <div className="p-5 border-b border-border flex items-center justify-between">
          <h3 id="file-info-edit-title" className="text-base font-semibold text-text-heading">{translate("编辑文件信息")}</h3>
          <button onClick={onClose} aria-label={translate("关闭文件信息")} disabled={isSaving} className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label htmlFor="file-regulation-name" className="block text-sm text-text-secondary mb-2 font-medium">{translate("法规名称")}</label>
            <input
              id="file-regulation-name"
              data-dialog-autofocus
              type="text"
              value={formData.regulationName}
              onChange={e => setFormData(prev => ({ ...prev, regulationName: e.target.value }))}
              className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
            />
          </div>

          <div>
            <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("发布机构")}</label>
            <input
              type="text"
              value={formData.publishOrg}
              onChange={e => setFormData(prev => ({ ...prev, publishOrg: e.target.value }))}
              className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <div>
              <label htmlFor="file-publish-date" className="block text-sm text-text-secondary mb-2 font-medium">{translate("发布日期")}</label>
              <input
                id="file-publish-date"
                type="date"
                value={formData.publishDate}
                onChange={e => setFormData(prev => ({ ...prev, publishDate: e.target.value }))}
                className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
              />
            </div>
            <div>
              <label htmlFor="file-effective-date" className="block text-sm text-text-secondary mb-2 font-medium">{translate("生效日期")}</label>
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
            <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("分类")}</label>
            <select
              value={formData.categoryId}
              onChange={e => setFormData(prev => ({ ...prev, categoryId: e.target.value }))}
              className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary transition-colors"
            >
              <option value="">{translate("未分类")}</option>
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
            {translate("取消")}
          </button>
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="px-5 py-2 rounded-xl text-sm font-medium text-white transition-all hover:opacity-90 disabled:opacity-50"
            style={{ background: 'var(--brand-gradient)' }}
          >
            {isSaving ? translate('保存中...') : translate('保存')}
          </button>
        </div>
    </ModalSurface>
  );
};

export default FileInfoEditDialog;
