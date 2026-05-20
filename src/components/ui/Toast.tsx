import React, { useState, useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

type ToastType = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

let toastId = 0;
let listeners: Array<(t: ToastItem) => void> = [];

export function toast(message: string, type: ToastType = 'info') {
  const item: ToastItem = { id: ++toastId, message, type };
  listeners.forEach(fn => fn(item));
}

export const ToastContainer: React.FC = () => {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const handler = (t: ToastItem) => {
      setItems(prev => [...prev, t]);
      const timer = setTimeout(() => {
        setItems(prev => prev.filter(i => i.id !== t.id));
        timersRef.current.delete(t.id);
      }, 3000);
      timersRef.current.set(t.id, timer);
    };
    listeners.push(handler);
    return () => {
      listeners = listeners.filter(l => l !== handler);
      timersRef.current.forEach(t => clearTimeout(t));
    };
  }, []);

  const handleClose = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer) { clearTimeout(timer); timersRef.current.delete(id); }
    setItems(prev => prev.filter(i => i.id !== id));
  }, []);

  if (items.length === 0) return null;

  const colors: Record<ToastType, { bg: string; border: string; icon: string }> = {
    success: { bg: 'bg-success/10', border: 'border-success/30', icon: 'M5 13l4 4L19 7' },
    error: { bg: 'bg-danger/10', border: 'border-danger/30', icon: 'M6 18L18 6M6 6l12 12' },
    info: { bg: 'bg-info/10', border: 'border-info/30', icon: 'M13 16h-1v-4h-1m1-4h.01M12 2a10 10 0 100 20 10 10 0 000-20z' },
  };

  return createPortal(
    <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-2 pointer-events-none" style={{ maxWidth: 380 }}>
      {items.map(item => {
        const c = colors[item.type];
        return (
          <div key={item.id} className={`pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-xl border ${c.bg} ${c.border} shadow-lg animate-in`}
            style={{ animationDuration: '150ms' }}>
            <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d={c.icon} />
            </svg>
            <span className="flex-1 text-sm text-text-primary">{item.message}</span>
            <button onClick={() => handleClose(item.id)} className="text-text-muted hover:text-text-primary transition-colors flex-shrink-0">
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6L6 18M6 6l12 12" /></svg>
            </button>
          </div>
        );
      })}
    </div>,
    document.body
  );
};
