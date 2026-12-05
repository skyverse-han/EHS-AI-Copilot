import { translate } from '@/i18n/translate';
import React from 'react';
import { ReportItem } from '@/types';

interface ReportCardProps {
  report: ReportItem;
  active: boolean;
  onOpen: () => void;
  onExport: () => void;
  onDelete: () => void;
}

const ReportCard: React.FC<ReportCardProps> = ({ report, active, onOpen, onExport, onDelete }) => {
  return (
    <div
      className={`mb-1 p-3 rounded-xl border transition-colors ${active ? 'border-accent-primary/30 bg-bg-active' : 'border-transparent hover:bg-bg-hover'}`}
    >
      <div className="flex items-center justify-between">
        <button aria-current={active || undefined} onClick={onOpen} className="min-w-0 rounded text-left font-medium text-text-primary text-[13px] truncate flex-1 leading-tight" title={report.title}>{report.title}</button>
        <div className="flex space-x-1 flex-shrink-0 ml-2">
          <button
            onClick={(e) => { e.stopPropagation(); onExport(); }}
            className="px-1.5 py-0.5 rounded-md text-text-muted hover:text-accent-primary hover:bg-accent-primary/10 transition-colors"
            title={translate("导出")}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7,10 12,15 17,10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); onDelete(); }}
            className="px-1.5 py-0.5 rounded-md text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
            title={translate("删除")}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
          </button>
        </div>
      </div>
      <div className="text-[11px] text-text-muted mt-1">
        {report.type === 'single' ? translate('单法规报告') : translate('企业整体报告')} · {new Date(report.generated_time).toLocaleDateString()}
      </div>
    </div>
  );
};

export default ReportCard;
