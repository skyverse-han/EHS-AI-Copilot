import { translate } from '@/i18n/translate';
import React, { useId } from 'react';
import { ModalSurface } from './ModalSurface';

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
  open, title, message, confirmText = translate('确认'), cancelText = translate('取消'), variant = 'danger', onConfirm, onCancel,
}) => {
  const titleId = useId();
  const messageId = useId();

  return (
    <ModalSurface
      show={open}
      onCancel={onCancel}
      labelledBy={titleId}
      describedBy={messageId}
      role="alertdialog"
      className="bg-bg-darkest border border-border rounded-2xl w-full max-w-sm max-h-full overflow-y-auto shadow-claude-lg"
    >
      <div className="p-5 border-b border-border">
        <h3 id={titleId} className="text-base font-semibold text-text-heading">{title}</h3>
      </div>
      <div className="p-5">
        <p id={messageId} className="whitespace-pre-line break-words text-sm text-text-secondary leading-relaxed">{message}</p>
      </div>
      <div className="p-5 border-t border-border flex justify-end gap-2">
        <button type="button" data-dialog-autofocus onClick={onCancel} className="px-4 py-2 bg-bg-card border border-border text-text-secondary rounded-xl text-sm hover:bg-bg-hover hover:text-text-primary motion-control">
          {cancelText}
        </button>
        <button type="button" onClick={onConfirm} className={`px-5 py-2 rounded-xl text-sm font-medium text-white motion-control hover:opacity-90 ${variant === 'danger' ? 'bg-danger' : 'bg-warning'}`}>
          {confirmText}
        </button>
      </div>
    </ModalSurface>
  );
};
