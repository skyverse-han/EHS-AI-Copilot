import { translate } from '@/i18n/translate';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';

export function RiskExportButton({ label, exportFile, className }: {
  label: string;
  exportFile: () => Promise<string | null>;
  className: string;
}) {
  const { busy, error, run } = useBusinessOperation();
  const handleExport = () => run(async isCurrent => {
    const path = await exportFile();
    if (path && isCurrent()) toast(translate(`已导出：${path}`), 'success');
  }, translate('导出失败'));

  return (
    <div>
      <button type="button" disabled={busy} onClick={handleExport} className={className}>{label}</button>
      {error && <p role="alert" className="motion-feedback mt-1 text-sm text-danger">{error}</p>}
    </div>
  );
}
