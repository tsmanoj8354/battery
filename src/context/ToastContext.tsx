import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

export type ToastTone = 'success' | 'error' | 'warning' | 'info';

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone: ToastTone;
}

interface ToastContextValue {
  pushToast: (toast: Omit<ToastItem, 'id'>, durationMs?: number) => void;
  dismissToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const t = timersRef.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastItem, 'id'>, durationMs = 4200) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
      const timer = window.setTimeout(() => {
        dismissToast(id);
      }, durationMs);
      timersRef.current.set(id, timer);
    },
    [dismissToast]
  );

  const value = useMemo(() => ({ pushToast, dismissToast }), [dismissToast, pushToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-label="Notifications"
        className="no-print fixed bottom-4 right-4 z-[90] flex flex-col gap-2 w-[340px] max-w-[calc(100vw-2rem)] pointer-events-none"
      >
        {toasts.map((t) => {
          const palette =
            t.tone === 'success'
              ? {
                  box: 'bg-[#0B1520] border-emerald-500/40 text-emerald-100',
                  icon: <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />,
                }
              : t.tone === 'error'
                ? {
                    box: 'bg-[#170C14] border-red-500/45 text-red-100',
                    icon: <XCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />,
                  }
                : t.tone === 'warning'
                  ? {
                      box: 'bg-[#17120A] border-amber-500/45 text-amber-100',
                      icon: <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />,
                    }
                  : {
                      box: 'bg-[#0C1424] border-cyan-500/40 text-slate-100',
                      icon: <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />,
                    };

          return (
            <div
              key={t.id}
              className={`pointer-events-auto border rounded-md px-3.5 py-2.5 shadow-xl backdrop-blur-md flex items-start gap-2.5 text-xs ${palette.box}`}
            >
              {palette.icon}
              <div className="min-w-0 flex-1">
                <div className="font-semibold leading-snug">{t.title}</div>
                {t.description && (
                  <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">{t.description}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                aria-label="Dismiss notification"
                className="text-slate-400 hover:text-slate-100 p-0.5 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
