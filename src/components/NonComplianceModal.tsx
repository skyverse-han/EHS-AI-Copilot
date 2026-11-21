import React, { useState, useEffect, useCallback } from 'react';

interface NonComplianceModalProps {
  articleId: string;
  initialDetail?: {
    description: string;
    remediationPlan: string;
    responsiblePerson: string;
    deadline: string;
  };
  onSubmit: (detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }) => void | Promise<void>;
  onClose: () => void;
}

const NonComplianceModal: React.FC<NonComplianceModalProps> = ({ articleId, initialDetail, onSubmit, onClose }) => {
  const [description, setDescription] = useState('');
  const [remediationPlan, setRemediationPlan] = useState('');
  const [responsiblePerson, setResponsiblePerson] = useState('');
  const [deadline, setDeadline] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (initialDetail) {
      setDescription(initialDetail.description || '');
      setRemediationPlan(initialDetail.remediationPlan || '');
      setResponsiblePerson(initialDetail.responsiblePerson || '');
      setDeadline(initialDetail.deadline || '');
    }
  }, [initialDetail]);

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-bg-darkest border border-border rounded-2xl w-full max-w-lg mx-4 shadow-claude-lg" onClick={e => e.stopPropagation()}>
        <div className="p-5 border-b border-border">
          <h3 className="text-base font-semibold text-text-heading">不合规详情</h3>
          <p className="text-xs text-text-muted mt-1">请填写不合规条款的详细信息和整改计划</p>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label className="block text-sm text-text-secondary mb-2 font-medium">不合规情况描述 *</label>
            <textarea
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="请描述不合规的具体情况..."
              className="w-full px-4 py-3 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary/50 resize-none transition-colors"
              rows={3}
            />
          </div>

          <div>
            <label className="block text-sm text-text-secondary mb-2 font-medium">整改措施</label>
            <textarea
              value={remediationPlan}
              onChange={e => setRemediationPlan(e.target.value)}
              placeholder={"1. 措施一\n2. 措施二\n3. 措施三"}
              className="w-full px-4 py-3 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary/50 resize-none transition-colors"
              rows={3}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm text-text-secondary mb-2 font-medium">整改负责人</label>
              <input
                type="text"
                value={responsiblePerson}
                onChange={e => setResponsiblePerson(e.target.value)}
                placeholder="姓名"
                className="w-full px-4 py-2.5 bg-bg-dark border border-border rounded-xl text-sm text-text-primary focus:outline-none focus:border-accent-primary/50 transition-colors"
              />
            </div>
            <div>
              <label className="block text-sm text-text-secondary mb-2 font-medium">计划完成时间</label>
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
            取消
          </button>
          <button onClick={() => { void handleSubmit(); }} disabled={!canSubmit || isSubmitting} className="px-5 py-2 bg-danger text-white rounded-xl text-sm font-medium hover:bg-danger/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            {isSubmitting ? '保存中…' : '确认'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default NonComplianceModal;
