import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  children: ReactNode;
  onClose: () => void;
  className?: string;
  labelledBy?: string;
}

export function Modal({ children, onClose, className = '', labelledBy }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const selfClosing = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    selfClosing.current = false;
    if (!dialog.open) dialog.showModal();
    return () => {
      selfClosing.current = true;
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby={labelledBy}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (!selfClosing.current) onClose();
      }}
    >
      <div className={`modal-box max-h-[90dvh] overflow-y-auto ${className}`}>
        <button
          type="button"
          className="btn btn-ghost btn-xs btn-square absolute right-3 top-3 z-10 text-base-content/40 hover:text-base-content"
          onClick={onClose}
          aria-label="Close"
        >
          <X size={15} />
        </button>
        {children}
      </div>
      <form method="dialog" className="modal-backdrop">
        <button aria-label="Close dialog" tabIndex={-1}>close</button>
      </form>
    </dialog>
  );
}
