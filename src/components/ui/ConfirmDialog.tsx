import React, { useEffect, useCallback } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: 'danger' | 'warning';
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open, title, message, confirmText = '确认', cancelText = '取消', variant = 'danger', onConfirm, onCancel,
}) => {
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') onCancel();
    if (e.key === 'Enter') onConfirm();
  }, [onCancel, onConfirm]);

  useEffect(() => {
    if (open) {
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }
  }, [open, handleKeyDown]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onCancel}>
      <div className="bg-bg-darkest border border-border rounded-2xl w-full max-w-sm mx-4 shadow-claude-lg" onClick={e => e.stopPropagation()}>
        <div className="p-5 border-b border-border">
          <h3 className="text-base font-semibold text-text-heading">{title}</h3>
        </div>
        <div className="p-5">
          <p className="text-sm text-text-secondary leading-relaxed">{message}</p>
        </div>
        <div className="p-5 border-t border-border flex justify-end gap-2">
          <button onClick={onCancel} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary transition-colors">
            {cancelText}
          </button>
          <button onClick={onConfirm} className={`px-5 py-2 rounded-xl text-sm font-medium text-white transition-all hover:opacity-90 ${variant === 'danger' ? 'bg-danger' : 'bg-warning'}`}>
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
};
