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
      <LoginForm
        config={config}
        onSuccess={onSuccess}
        onCancel={onClose}
        compact
        headingId="add-account-title"
      />
    </Modal>
  );
}
