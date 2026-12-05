import { translate } from '@/i18n/translate';
import React, { useState, useLayoutEffect, useCallback } from 'react';
import { ModalSurface } from './ui/ModalSurface';

interface NonComplianceModalProps {
  articleId: string | null;
  isOpen: boolean;
  initialDetail?: {
    description: string;
    remediationPlan: string;
    responsiblePerson: string;
    deadline: string;
  };
  onSubmit: (detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }) => void | Promise<void>;
  onClose: () => void;
}

const NonComplianceModal: React.FC<NonComplianceModalProps> = ({ articleId, isOpen, initialDetail, onSubmit, onClose }) => {
  const [description, setDescription] = useState('');
  const [remediationPlan, setRemediationPlan] = useState('');
  const [responsiblePerson, setResponsiblePerson] = useState('');
  const [deadline, setDeadline] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useLayoutEffect(() => {
    if (!isOpen) return;
    setDescription(initialDetail?.description || '');
    setRemediationPlan(initialDetail?.remediationPlan || '');
    setResponsiblePerson(initialDetail?.responsiblePerson || '');
    setDeadline(initialDetail?.deadline || '');
  }, [articleId, isOpen]);

  const canSubmit = description.trim().length > 0;

  const handleSubmit = useCallback(async () => {
    if (!canSubmit || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onSubmit({ description, remediationPlan, responsiblePerson, deadline });
    } finally {
      setIsSubmitting(false);
    }
  }, [canSubmit, isSubmitting, description, remediationPlan, responsiblePerson, deadline, onSubmit]);

  return (
    <ModalSurface
      show={isOpen && Boolean(articleId)}
      onCancel={() => { if (!isSubmitting) onClose(); }}
      labelledBy="non-compliance-title"
      className="max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto rounded-2xl border border-border bg-bg-darkest shadow-claude-lg"
    >
        <div className="p-5 border-b border-border">
          <h3 id="non-compliance-title" className="text-base font-semibold text-text-heading">{translate("不合规详情")}</h3>
          <p className="text-xs text-text-muted mt-1">{translate("请填写不合规条款的详细信息和整改计划")}</p>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label htmlFor="non-compliance-description" className="block text-sm text-text-secondary mb-2 font-medium">{translate("不合规情况描述 *")}</label>
            <textarea
              id="non-compliance-description"
              data-dialog-autofocus
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder={translate("请描述不合规的具体情况...")}
              className="w-full px-4 py-3 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary/50 resize-none transition-colors"
              rows={3}
            />
          </div>

          <div>
            <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("整改措施")}</label>
            <textarea
              value={remediationPlan}
              onChange={e => setRemediationPlan(e.target.value)}
              placeholder={translate('1. 措施一\\n2. 措施二\\n3. 措施三')}
              className="w-full px-4 py-3 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary/50 resize-none transition-colors"
              rows={3}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <div>
              <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("整改负责人")}</label>
              <input
                type="text"
                value={responsiblePerson}
                onChange={e => setResponsiblePerson(e.target.value)}
                placeholder={translate("姓名")}
                className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary/50 transition-colors"
              />
            </div>
            <div>
              <label className="block text-sm text-text-secondary mb-2 font-medium">{translate("计划完成时间")}</label>
              <input
                type="date"
                value={deadline}
                onChange={e => setDeadline(e.target.value)}
                className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary/50 transition-colors"
              />
            </div>
          </div>
        </div>

        <div className="p-5 border-t border-border flex justify-end gap-2">
          <button onClick={onClose} disabled={isSubmitting} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover transition-colors disabled:opacity-50">
            {translate("取消")}
          </button>
          <button onClick={() => { void handleSubmit(); }} disabled={!canSubmit || isSubmitting} className="px-5 py-2 bg-danger text-white rounded-xl text-sm font-medium hover:bg-danger/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            {isSubmitting ? translate('保存中…') : translate('确认')}
          </button>
        </div>
    </ModalSurface>
  );
};

export default NonComplianceModal;
