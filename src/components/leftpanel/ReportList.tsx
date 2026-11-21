import React from 'react';
import { ReportItem } from '@/types';
import ReportCard from './ReportCard';

interface ReportListProps {
  reports: ReportItem[];
  onOpenReport: (report: ReportItem) => void;
  onExportReport: (report: ReportItem) => void;
  onDeleteReport: (report: ReportItem) => void;
}

const ReportList: React.FC<ReportListProps> = ({
  reports,
  onOpenReport,
  onExportReport,
  onDeleteReport,
}) => {
  if (reports.length === 0) {
    return (
      <div className="text-center text-text-muted py-12 text-sm">
        <p>暂无合规报告</p>
        <p className="text-xs mt-1.5">右键法规文件 → 生成合规报告</p>
      </div>
    );
  }

  return (
    <>
      {reports.map(report => (
        <ReportCard
          key={report.id}
          report={report}
          onOpen={() => onOpenReport(report)}
          onExport={() => onExportReport(report)}
          onDelete={() => onDeleteReport(report)}
        />
      ))}
    </>
  );
};

export default ReportList;
