import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

interface StateCardProps {
  icon: IconName;
  tone?: 'neutral' | 'warn' | 'danger';
  eyebrow?: string;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}

/** Room full, not found, host offline: one card, one message, one way forward. */
export function StateCard({ icon, tone = 'neutral', eyebrow, title, children, actions }: StateCardProps) {
  return (
    <div className="card state-card" role="alert">
      <div className={`badge ${tone === 'neutral' ? '' : tone}`}>
        <Icon name={icon} size={26} />
      </div>
      <div className="body">
        {eyebrow && <span className="eyebrow">{eyebrow}</span>}
        <h1>{title}</h1>
        {children}
        {actions && <div className="actions">{actions}</div>}
      </div>
    </div>
  );
}

export function StateScreen(props: StateCardProps) {
  return (
    <main className="state-screen">
      <StateCard {...props} />
    </main>
  );
}
