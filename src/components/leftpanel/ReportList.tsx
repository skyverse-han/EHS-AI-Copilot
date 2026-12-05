import { translate } from '@/i18n/translate';
import React from 'react';
import { ReportItem } from '@/types';
import ReportCard from './ReportCard';

interface ReportListProps {
  reports: ReportItem[];
  activeReportId?: string;
  onOpenReport: (report: ReportItem) => void;
  onExportReport: (report: ReportItem) => void;
  onDeleteReport: (report: ReportItem) => void;
}

const ReportList: React.FC<ReportListProps> = ({
  reports,
  activeReportId,
  onOpenReport,
  onExportReport,
  onDeleteReport,
}) => {
  if (reports.length === 0) {
    return (
      <div className="motion-feedback text-center text-text-muted py-12 text-sm">
        <p>{translate("暂无合规报告")}</p>
        <p className="text-xs mt-1.5">{translate("在法规操作菜单中选择生成合规报告。")}</p>
      </div>
    );
  }

  return (
    <>
      {reports.map(report => (
        <ReportCard
          key={report.id}
          report={report}
          active={report.id === activeReportId}
          onOpen={() => onOpenReport(report)}
          onExport={() => onExportReport(report)}
          onDelete={() => onDeleteReport(report)}
        />
      ))}
    </>
  );
};

export default ReportList;
