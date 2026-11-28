import React, { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, X, XCircle } from 'lucide-react';

export const StatusBadge: React.FC<{ value: string; size?: 'sm' | 'md'; tone?: 'semantic' | 'neutral' }> = ({
  value,
  size = 'sm',
  tone = 'semantic',
}) => {
  const v = (value || '').toUpperCase();
  const toneMap: Record<string, string> = {
    ON_TRACK: 'success',
    HEALTHY: 'success',
    APPROVED: 'success',
    ALLOCATED: 'success',
    PROCESSED: 'success',
    ACTIVE: 'success',
    RESOLVED: 'success',
    ON_TIME: 'success',
    WATCH: 'warning',
    LOW_STOCK: 'warning',
    PARTIAL: 'warning',
    PENDING_APPROVAL: 'warning',
    DRAFT: 'warning',
    DELAYED: 'warning',
    DEGRADED: 'warning',
    ACKNOWLEDGED: 'warning',
    MEDIUM: 'warning',
    AT_RISK: 'warning',
    DUPLICATE: 'warning',
    HIGH_RISK: 'danger',
    CRITICAL: 'danger',
    SHORTAGE: 'danger',
    REJECTED: 'danger',
    MALFORMED: 'danger',
    FAILED: 'danger',
    UNAVAILABLE: 'danger',
    HIGH: 'danger',
    LATE: 'danger',
    NEGATIVE_STOCK: 'danger',
    CRITICAL_SHORTAGE: 'danger',
    OVERSTOCKED: 'info',
    RECOMMENDATION: 'info',
    LOW: 'info',
    IN_TRANSIT: 'info',
    IN_PRODUCTION: 'info',
    OPEN: 'info',
  };
  const badgeTone = tone === 'neutral' ? 'neutral' : (toneMap[v] ?? 'neutral');
  const label = v.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

  return (
    <span
      className={`sw-status-badge ${size === 'md' ? 'px-3 py-1 text-xs' : ''}`}
      data-tone={badgeTone}
    >
      <span aria-hidden="true" className="sw-status-dot" />
      {label || 'Unknown'}
    </span>
  );
};

export const PageHeader: React.FC<{
  title: string;
  subtitle: string;
  actions?: React.ReactNode;
  eyebrow?: string;
}> = ({ title, subtitle, actions, eyebrow }) => (
  <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
    <div className="min-w-0">
      {eyebrow && (
        <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>
          {eyebrow}
        </p>
      )}
      <h1 className="text-[1.65rem] font-semibold leading-tight tracking-tight sm:text-3xl" style={{ color: 'var(--text-primary)' }}>
        {title}
      </h1>
      <p className="mt-1.5 max-w-3xl text-sm leading-6" style={{ color: 'var(--text-secondary)' }}>
        {subtitle}
      </p>
    </div>
    {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
  </div>
);

export const KpiCard: React.FC<{
  label: string;
  value: string | number;
  sublabel?: string;
  icon: React.ReactNode;
  tone?: 'teal' | 'green' | 'amber' | 'red' | 'slate';
  onClick?: () => void;
}> = ({ label, value, sublabel, icon, tone = 'teal', onClick }) => {
  const toneMap = {
    teal: { icon: 'bg-blue-50 text-blue-700 dark:bg-blue-400/10 dark:text-blue-300', value: 'var(--text-primary)' },
    green: { icon: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-300', value: 'var(--text-success)' },
    amber: { icon: 'bg-amber-50 text-amber-800 dark:bg-amber-400/10 dark:text-amber-300', value: 'var(--text-warning)' },
    red: { icon: 'bg-rose-50 text-rose-700 dark:bg-rose-400/10 dark:text-rose-300', value: 'var(--text-danger)' },
    slate: { icon: 'bg-slate-100 text-slate-700 dark:bg-slate-400/10 dark:text-slate-300', value: 'var(--text-primary)' },
  };
  const content = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--text-secondary)' }}>
            {label}
          </p>
          <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums" style={{ color: toneMap[tone].value }}>
            {value}
          </p>
          {sublabel && (
            <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
              {sublabel}
            </p>
          )}
        </div>
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${toneMap[tone].icon}`}>
          {icon}
        </div>
      </div>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="sw-card relative w-full p-4 text-left transition hover:border-blue-300 hover:shadow-md focus-visible:outline-2 focus-visible:outline-blue-600"
      >
        {content}
      </button>
    );
  }

  return (
    <div className="sw-card relative overflow-hidden p-4">
      {content}
    </div>
  );
};

export const Modal: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  maxWidth?: string;
}> = ({ open, onClose, title, children, maxWidth = 'max-w-2xl' }) => {
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-[2px]" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sw-dialog-title"
        className={`sw-card w-full ${maxWidth} max-h-[90vh] overflow-y-auto p-5 sm:p-6`}
      >
        <div className="mb-4 flex items-center justify-between border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <h3 id="sw-dialog-title" className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {title}
          </h3>
          <button
            onClick={onClose}
            type="button"
            aria-label="Close dialog"
            title="Close"
            className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-slate-500/15"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
};

export const ToastBanner: React.FC<{
  toast: { message: string; type: 'success' | 'error' | 'info' } | null;
}> = ({ toast }) => {
  if (!toast) return null;
  const styles = {
    success: 'border-emerald-200 bg-white text-emerald-900 dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-200',
    error: 'border-rose-200 bg-white text-rose-900 dark:border-rose-700 dark:bg-slate-900 dark:text-rose-200',
    info: 'border-blue-200 bg-white text-blue-900 dark:border-blue-700 dark:bg-slate-900 dark:text-blue-200',
  };
  const icons = {
    success: <CheckCircle2 className="h-4 w-4 text-emerald-400" />,
    error: <XCircle className="h-4 w-4 text-rose-400" />,
    info: <Info className="h-4 w-4 text-cyan-400" />,
  };
  return (
    <div role={toast.type === 'error' ? 'alert' : 'status'} aria-live={toast.type === 'error' ? 'assertive' : 'polite'} className={`fixed bottom-4 right-4 z-50 flex max-w-[min(28rem,calc(100vw-2rem))] items-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${styles[toast.type]}`}>
      {icons[toast.type]}
      <span className="min-w-0">{toast.message}</span>
    </div>
  );
};

export const PageLoading: React.FC<{ label?: string }> = ({ label = 'Loading data' }) => (
  <div role="status" aria-live="polite" className="space-y-4">
    <span className="sr-only">{label}</span>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="sw-card h-28 animate-pulse bg-slate-100/70 dark:bg-slate-800/40" />
      ))}
    </div>
    <div className="sw-card h-72 animate-pulse bg-slate-100/70 dark:bg-slate-800/40" />
  </div>
);

export const ErrorState: React.FC<{ title: string; message: string; onRetry?: () => void }> = ({
  title,
  message,
  onRetry,
}) => (
  <div role="alert" className="sw-card flex flex-col items-start gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
    <div className="flex items-start gap-3">
      <span className="mt-0.5 rounded-lg bg-rose-50 p-2 text-rose-700 dark:bg-rose-400/10 dark:text-rose-300">
        <XCircle className="h-4 w-4" />
      </span>
      <div>
        <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{title}</p>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>{message}</p>
      </div>
    </div>
    {onRetry && (
      <button type="button" onClick={onRetry} className="sw-elevated rounded-lg px-3 py-2 text-sm font-medium">
        Try again
      </button>
    )}
  </div>
);

export const HumanGuardNotice: React.FC<{ text?: string }> = ({ text }) => (
  <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
    <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
    <span>
      {text ||
        'Human-in-the-Loop Guardrail: StockWise AI never executes purchase orders or sends external supplier emails without explicit human approval.'}
    </span>
  </div>
);

export const EmptyState: React.FC<{ title: string; subtitle?: string }> = ({ title, subtitle }) => (
  <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
    <span className="mb-3 rounded-full bg-slate-100 p-3 text-slate-500 dark:bg-slate-800">
      <AlertTriangle className="h-5 w-5" />
    </span>
    <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{title}</p>
    {subtitle && <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{subtitle}</p>}
  </div>
);
