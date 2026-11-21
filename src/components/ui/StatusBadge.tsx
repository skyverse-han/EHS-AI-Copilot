import React from 'react';

export type StatusVariant = 'success' | 'danger' | 'warning' | 'info';

export interface StatusBadgeProps {
  label: string;
  count: number;
  variant: StatusVariant;
}

const STATUS_STYLES: Record<StatusVariant, { bg: string; text: string; border: string }> = {
  success: { bg: 'bg-success/10', text: 'text-success', border: 'border-success/20' },
  danger: { bg: 'bg-danger/10', text: 'text-danger', border: 'border-danger/20' },
  warning: { bg: 'bg-warning/10', text: 'text-warning', border: 'border-warning/20' },
  info: { bg: 'bg-info/10', text: 'text-info', border: 'border-info/20' },
};

const StatusBadge: React.FC<StatusBadgeProps> = ({ label, count, variant }) => {
  const styles = STATUS_STYLES[variant];

  return (
    <span className={`px-2.5 py-1 rounded-lg text-xs font-medium border ${styles.bg} ${styles.text} ${styles.border}`}>
      {count} {label}
    </span>
  );
};

export default StatusBadge;
