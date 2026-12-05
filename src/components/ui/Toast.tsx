import { translate } from '@/i18n/translate';
import React, { useState, useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { subscribeCompanySession } from '../../renderer/api/companySession';
import { Presence } from './Presence';

type ToastType = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

let toastId = 0;
const listeners = new Set<(item: ToastItem) => void>();

const colors: Record<ToastType, { border: string; color: string; icon: string }> = {
  success: { border: 'border-success/40', color: 'text-success', icon: 'M5 13l4 4L19 7' },
  error: { border: 'border-danger/40', color: 'text-danger', icon: 'M6 18L18 6M6 6l12 12' },
  info: { border: 'border-info/40', color: 'text-info', icon: 'M13 16h-1v-4h-1m1-4h.01M12 2a10 10 0 100 20 10 10 0 000-20z' },
};

export function toast(message: string, type: ToastType = 'info') {
  const item: ToastItem = { id: ++toastId, message, type };
  listeners.forEach(listener => listener(item));
}

function ToastRow({ item, remove }: { item: ToastItem; remove: (id: number) => void }) {
  const [open, setOpen] = useState(true);
  const style = colors[item.type];

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => setOpen(false), 3000);
    return () => window.clearTimeout(timer);
  }, [open]);

  return (
    <Presence
      show={open}
      data-toast-id={item.id}
      onExitComplete={() => remove(item.id)}
      className={`motion-surface pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-xl border bg-bg-card ${style.border} shadow-lg`}
    >
      <svg aria-hidden="true" className={`mt-0.5 w-4 h-4 shrink-0 ${style.color}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d={style.icon} />
      </svg>
      <span className="min-w-0 flex-1 break-words text-sm text-text-primary">{item.message}</span>
      <button type="button" aria-label={translate("关闭通知")} onClick={() => setOpen(false)} className="motion-control -m-1 shrink-0 rounded-md p-1 text-text-muted hover:text-text-primary">
        <svg aria-hidden="true" className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12" /></svg>
      </button>
    </Presence>
  );
}

export const ToastContainer: React.FC = () => {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [announcement, setAnnouncement] = useState<ToastItem | null>(null);

  useEffect(() => {
    const handleToast = (item: ToastItem) => {
      setItems(previous => [...previous, item]);
      setAnnouncement(item);
    };
    listeners.add(handleToast);
    const unsubscribe = subscribeCompanySession(() => {
      setItems([]);
      setAnnouncement(null);
    });
    return () => {
      listeners.delete(handleToast);
      unsubscribe();
    };
  }, []);

  const remove = useCallback((id: number) => {
    setItems(previous => previous.filter(item => item.id !== id));
    setAnnouncement(previous => previous?.id === id ? null : previous);
  }, []);

  return createPortal(
    <div className="fixed top-3 right-3 z-[9999] w-[min(380px,calc(100vw-1.5rem))] flex flex-col gap-2 pointer-events-none">
      <div className="sr-only" role="status" aria-atomic="true">
        {announcement && <span key={announcement.id}>{announcement.message}</span>}
      </div>
      {items.map(item => <ToastRow key={item.id} item={item} remove={remove} />)}
    </div>,
    document.body
  );
};
