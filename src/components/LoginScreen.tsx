import { CalendarDays } from 'lucide-react';
import type { LoginResponse, ServerConfig } from '../types.ts';
import { LoginForm } from './LoginForm.tsx';
import { Logo } from './Logo.tsx';

interface LoginScreenProps {
  config: ServerConfig;
  onSuccess: (result: LoginResponse) => void | Promise<void>;
}

export function LoginScreen({ config, onSuccess }: LoginScreenProps) {
  return (
    <div className="login-page">
      <section className="login-art">
        <div className="flex items-center gap-3">
          <span className="brand-mark" style={{ background: '#f6f3ea', color: '#2f6b4f' }}>
            <Logo size={19} />
          </span>
          <div>
            <div className="text-[17px] font-semibold">{config.appName}</div>
            <div className="text-[10.5px] text-[#f6f3ea]/60">CalDAV calendar</div>
          </div>
        </div>

        <div>
          <h1>
            Your calendar,
            <br />
            on your own ground.
          </h1>
          <p className="login-art-copy">
            A CalDAV server and calendar app that live where you do. Sync every device, keep
            several accounts and calendars in view, and pull any ICS feed straight into the server.
          </p>
          <p className="login-art-copy" style={{ marginTop: '12px' }}>
            Private by default · Multiple accounts · Read-only ICS feeds
          </p>
        </div>

        <div className="login-art-foot">
          {config.appName} {config.version} · CalDAV server, self-hosted
        </div>
      </section>

      <section className="login-panel">
        <div className="login-card">
          <LoginForm config={config} onSuccess={onSuccess} headingId="login-form-title" />
          <div className="mt-6 flex items-center gap-2 text-[10px] text-base-content/35">
            <CalendarDays size={11} />
            <span>Your events stay in the database on this server.</span>
          </div>
        </div>
      </section>
    </div>
  );
}
