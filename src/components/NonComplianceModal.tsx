import React, { useState } from 'react';

interface NonComplianceModalProps {
  articleId: string;
  onSubmit: (detail: { description: string; remediationPlan: string; responsiblePerson: string; deadline: string }) => void;
  onClose: () => void;
}

const NonComplianceModal: React.FC<NonComplianceModalProps> = ({ articleId, onSubmit, onClose }) => {
  const [description, setDescription] = useState('');
  const [remediationPlan, setRemediationPlan] = useState('');
  const [responsiblePerson, setResponsiblePerson] = useState('');
  const [deadline, setDeadline] = useState('');

  const handleSubmit = () => {
    onSubmit({ description, remediationPlan, responsiblePerson, deadline });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-bg-card border border-border rounded-lg w-full max-w-lg mx-4 shadow-xl">
        <div className="p-4 border-b border-border">
          <h3 className="text-lg font-medium text-text-heading">不合规详情</h3>
          <p className="text-xs text-text-muted mt-1">请填写不合规条款的详细信息和整改计划</p>
        </div>

        <div className="p-4 space-y-4">
          <div>
            <label className="block text-sm text-text-secondary mb-1">不合规情况描述 *</label>
            <textarea
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="请描述不合规的具体情况..."
              className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-md text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-primary resize-none"
              rows={3}
            />
          </div>

          <div>
            <label className="block text-sm text-text-secondary mb-1">整改措施</label>
            <textarea
              value={remediationPlan}
              onChange={e => setRemediationPlan(e.target.value)}
              placeholder="1. 措施一&#10;2. 措施二&#10;3. 措施三"
              className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-md text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-primary resize-none"
              rows={3}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm text-text-secondary mb-1">整改负责人</label>
              <input
                type="text"
                value={responsiblePerson}
                onChange={e => setResponsiblePerson(e.target.value)}
                placeholder="姓名"
                className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-md text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-primary"
              />
            </div>
            <div>
              <label className="block text-sm text-text-secondary mb-1">计划完成时间</label>
              <input
                type="date"
                value={deadline}
                onChange={e => setDeadline(e.target.value)}
                className="w-full px-3 py-2 bg-bg-darkest border border-border rounded-md text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-primary"
              />
            </div>
          </div>
        </div>

        <div className="p-4 border-t border-border flex justify-end space-x-2">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-border text-text-secondary rounded-md text-sm hover:bg-bg-hover transition-colors"
          >
            取消
          </button>
          <button
            onClick={handleSubmit}
            className="px-4 py-2 bg-danger text-white rounded-md text-sm hover:bg-danger/80 transition-colors"
          >
            确认标记不合规
          </button>
        </div>
      </div>
    </div>
  );
};

export default NonComplianceModal;
