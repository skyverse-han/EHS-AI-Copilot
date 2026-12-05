import React from 'react';
import { translate } from '@/i18n/translate';
import { WorkPermitStatus } from '../../types';

interface WorkPermitStatusBadgeProps {
  status: WorkPermitStatus;
}

const statusConfig: Record<WorkPermitStatus, { label: string; className: string }> = {
  executing: { label: '执行中', className: 'bg-green-500/10 text-green-400' },
  suspended: { label: '已暂停', className: 'bg-yellow-500/10 text-yellow-400' },
  closed: { label: '已关闭', className: 'bg-gray-500/10 text-gray-400' },
  draft: { label: '草稿', className: 'bg-gray-500/10 text-gray-400' },
  submitted: { label: '已提交', className: 'bg-blue-500/10 text-blue-400' },
  ai_analyzing: { label: 'AI 分析中', className: 'bg-purple-500/10 text-purple-400' },
  ai_completed: { label: '分析完成', className: 'bg-indigo-500/10 text-indigo-400' },
  approved: { label: '已批准', className: 'bg-green-500/10 text-green-400' },
  rejected: { label: '已驳回', className: 'bg-red-500/10 text-red-400' },
  cancelled: { label: '已取消', className: 'bg-gray-500/10 text-gray-500' },
};

const WorkPermitStatusBadge: React.FC<WorkPermitStatusBadgeProps> = ({ status }) => {
  const config = statusConfig[status] || statusConfig.draft;

  return (
    <span className={`inline-block max-w-full break-words px-2 py-0.5 rounded-full text-xs font-medium leading-tight ${config.className}`}>
      {translate(config.label)}
    </span>
  );
};

export default WorkPermitStatusBadge;
