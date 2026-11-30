import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Presence, usePresenceVisible } from './Presence';

interface ModalSurfaceProps {
  show: boolean;
  onCancel: () => void;
  labelledBy: string;
  describedBy?: string;
  backdropClassName?: string;
  dismissOnBackdrop?: boolean;
  className: string;
  role?: 'dialog' | 'alertdialog';
  children: ReactNode;
}

const focusSelector = [
  'button:not(:disabled)', 'input:not(:disabled):not([type="hidden"])',
  'textarea:not(:disabled)', 'select:not(:disabled)', 'a[href]', '[tabindex]'
].join(', ');

export function ModalSurface({
  show, onCancel, labelledBy, describedBy, className, backdropClassName = 'z-50 p-3 sm:p-4',
  dismissOnBackdrop = true, role = 'dialog', children,
}: ModalSurfaceProps) {
  const dialog = useRef<HTMLDivElement>(null);
  const ancestorVisible = usePresenceVisible();

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!show || !ancestorVisible || !element) return;
    const previous = document.activeElement;
    const initial = element.querySelector<HTMLElement>('[data-dialog-autofocus]') ?? element;
    initial.focus({ preventScroll: true });
    return () => {
      // 另一个浮层接管焦点时保留其焦点。
      if ((element.contains(document.activeElement) || document.activeElement === document.body)
        && previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [show, ancestorVisible]);

  return createPortal(
    <Presence
      show={show}
      className={`fixed inset-0 flex items-center justify-center bg-black/60 ${backdropClassName}`}
      onClick={event => {
        if (dismissOnBackdrop && event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialog}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={-1}
        className={`motion-surface ${className}`}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
            return;
          }
          if (event.key !== 'Tab') return;
          const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>(focusSelector)].filter(element =>
            element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest('[inert]')
          );
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (!first) {
            event.preventDefault();
            return;
          }
          if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        {children}
      </div>
    </Presence>,
    document.body
  );
}
