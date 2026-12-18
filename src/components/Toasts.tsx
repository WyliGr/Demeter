import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastMessage {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info';
}

interface ToastsProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

export function Toasts({ toasts, onDismiss }: ToastsProps) {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="status"
          className={`toast-item alert ${
            toast.type === 'error'
              ? 'alert-error'
              : toast.type === 'success'
                ? 'alert-success'
                : 'alert-info'
          } alert-soft py-2 pr-2 text-xs`}
        >
          {toast.type === 'error' ? (
            <AlertTriangle size={15} />
          ) : toast.type === 'success' ? (
            <CheckCircle2 size={15} />
          ) : (
            <Info size={15} />
          )}
          <span className="min-w-0 flex-1">{toast.message}</span>
          <button
            type="button"
            className="btn btn-ghost btn-xs btn-square"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss"
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
