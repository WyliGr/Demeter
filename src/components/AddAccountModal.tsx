import type { LoginResponse, ServerConfig } from '../types.ts';
import { LoginForm } from './LoginForm.tsx';
import { Modal } from './Modal.tsx';

interface AddAccountModalProps {
  config: ServerConfig;
  onClose: () => void;
  onSuccess: (result: LoginResponse) => void | Promise<void>;
}

export function AddAccountModal({ config, onClose, onSuccess }: AddAccountModalProps) {
  return (
    <Modal onClose={onClose} className="max-w-sm" labelledBy="add-account-title">
      <div className="mb-4">
        <h2 id="add-account-title" className="text-lg font-semibold tracking-[-0.02em]">
          Add an account
        </h2>
        <p className="mt-1 text-xs text-base-content/50">
          Its calendars will appear next to the ones already connected.
        </p>
      </div>
      <LoginForm config={config} onSuccess={onSuccess} onCancel={onClose} compact />
    </Modal>
  );
}
