import React, { useEffect, useState } from 'react';
import { AlertTriangle, CalendarDays, Clock3, Cpu, Database, Info, RotateCcw, Save, Sliders, Zap } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { Modal, PageHeader, StatusBadge } from '../components/UI';

type SettingsConfig = {
  watch_buffer_days: number;
  feed_stale_minutes: number;
  target_buffer_multiplier: number;
  feed_status: string;
  feed_minutes_since_update: number;
  last_feed_update: string;
  reference_date: string;
  llm_configured: boolean;
  llm_provider: string;
};

export const SettingsPage: React.FC = () => {
  const { identity, showToast, refreshHeaderStatus } = useApp();
  const [cfg, setCfg] = useState<SettingsConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const load = async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await api.get<SettingsConfig>('/config');
      setCfg(res);
    } catch (err: any) {
      setLoadFailed(true);
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cfg) return;
    try {
      setSaving(true);
      await api.put('/config', {
        watch_buffer_days: Number(cfg.watch_buffer_days),
        feed_stale_minutes: Number(cfg.feed_stale_minutes),
        target_buffer_multiplier: Number(cfg.target_buffer_multiplier),
        actor_name: identity.name,
        actor_role: identity.role,
      });
      showToast('Risk & replenishment settings saved and system recalculated.', 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleResetDemo = async () => {
    try {
      setSaving(true);
      await api.post('/system/reset-demo');
      showToast('Demo manufacturing dataset restored to initial state.', 'success');
      setConfirmReset(false);
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!cfg) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Settings & Data Management"
          subtitle="Adjust planning rules, check system health, and manage the demo dataset."
        />
        <div className="sw-card flex flex-col items-center gap-3 p-10 text-center">
          {loading ? (
            <>
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-teal-400 border-t-transparent" aria-hidden="true" />
              <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>Loading system settings...</p>
            </>
          ) : (
            <>
              <AlertTriangle className="h-6 w-6 text-amber-400" />
              <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Settings could not be loaded</p>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Check the API connection and try again.</p>
              {loadFailed && (
                <button type="button" onClick={() => void load()} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">
                  Retry
                </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings & Data Management"
        subtitle="Adjust planning rules, check system health, and manage the demo dataset."
      />

      <div className="sw-card flex items-start gap-3 border-teal-500/25 p-4">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-teal-400" />
        <div>
          <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>Settings affect shared planning results</p>
          <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Saving applies these thresholds and recalculates order risk. Restoring the demo dataset replaces current operational records with the original sample data.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <form onSubmit={handleSave} className="sw-card overflow-hidden">
            <div className="flex items-start gap-3 border-b px-5 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-500/10 text-teal-400">
                <Sliders className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Planning & alert rules</h2>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>Tune how risk is classified and when replenishment is recommended.</p>
              </div>
            </div>

            <div className="space-y-4 p-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_150px] sm:items-start">
                <div>
                  <label htmlFor="watch-buffer" className="block text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>Watch risk buffer</label>
                  <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    Flags an order as Watch when its projected ship-date slack is at or below this many days.
                  </p>
                  <p className="mt-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>Allowed range: 0–30 days</p>
                </div>
                <div className="relative">
                  <input
                    id="watch-buffer"
                    type="number"
                    min={0}
                    max={30}
                    step={1}
                    required
                    value={cfg.watch_buffer_days}
                    onChange={(e) => setCfg({ ...cfg, watch_buffer_days: Number(e.target.value) })}
                    className="sw-input w-full rounded-xl px-3 py-2 pr-12 text-sm tabular-nums"
                  />
                  <span className="pointer-events-none absolute right-3 top-2.5 text-xs" style={{ color: 'var(--text-muted)' }}>days</span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 border-t pt-4 sm:grid-cols-[minmax(0,1fr)_150px] sm:items-start" style={{ borderColor: 'var(--border-subtle)' }}>
                <div>
                  <label htmlFor="feed-threshold" className="block text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>Feed stale threshold</label>
                  <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    Marks an otherwise healthy feed as degraded after this long without a new event.
                  </p>
                  <p className="mt-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>Allowed range: 1–1,440 minutes</p>
                </div>
                <div className="relative">
                  <input
                    id="feed-threshold"
                    type="number"
                    min={1}
                    max={1440}
                    step={1}
                    required
                    value={cfg.feed_stale_minutes}
                    onChange={(e) => setCfg({ ...cfg, feed_stale_minutes: Number(e.target.value) })}
                    className="sw-input w-full rounded-xl px-3 py-2 pr-16 text-sm tabular-nums"
                  />
                  <span className="pointer-events-none absolute right-3 top-2.5 text-xs" style={{ color: 'var(--text-muted)' }}>minutes</span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 border-t pt-4 sm:grid-cols-[minmax(0,1fr)_150px] sm:items-start" style={{ borderColor: 'var(--border-subtle)' }}>
                <div>
                  <label htmlFor="po-buffer" className="block text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>Purchase order target buffer</label>
                  <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    Multiplies material safety stock to set the target quantity used by replenishment recommendations.
                  </p>
                  <p className="mt-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>Allowed range: 0.5–3.0×</p>
                </div>
                <div className="relative">
                  <input
                    id="po-buffer"
                    type="number"
                    min={0.5}
                    max={3}
                    step={0.1}
                    required
                    value={cfg.target_buffer_multiplier}
                    onChange={(e) => setCfg({ ...cfg, target_buffer_multiplier: Number(e.target.value) })}
                    className="sw-input w-full rounded-xl px-3 py-2 pr-9 text-sm tabular-nums"
                  />
                  <span className="pointer-events-none absolute right-3 top-2.5 text-xs" style={{ color: 'var(--text-muted)' }}>×</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
                <p className="max-w-sm text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  Saving writes an audit entry and recalculates risk for active orders.
                </p>
                <button
                  type="submit"
                  disabled={saving || loading}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-500 to-cyan-500 px-4 py-2.5 text-xs font-semibold text-slate-950 disabled:opacity-60"
                >
                  <Save className="h-4 w-4" /> {saving ? 'Saving...' : 'Save & recalculate'}
                </button>
              </div>
            </div>
          </form>

          <div className="sw-card overflow-hidden border-amber-500/25">
            <div className="flex items-start gap-3 border-b px-5 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
                <Database className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Demo data reset</h2>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>Restore the original seeded manufacturing scenario.</p>
              </div>
            </div>
            <div className="p-5">
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                Replaces current demo records with the initial sample data, including materials, warehouses, suppliers, products, customer orders, and sample events. This action cannot be undone.
              </p>
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                disabled={saving}
                className="mt-4 inline-flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-60"
              >
                <RotateCcw className="h-4 w-4" /> Restore demo dataset
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-6">
          <div className="sw-card overflow-hidden">
            <div className="flex items-start gap-3 border-b px-5 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-cyan-500/10 text-cyan-400">
                <Cpu className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Runtime health</h2>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>Current AI provider and incoming event-feed status.</p>
              </div>
            </div>
            <div className="divide-y px-5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>AI reasoning provider</p>
                  <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>{cfg.llm_provider}</p>
                </div>
                <StatusBadge value={cfg.llm_configured ? 'ACTIVE' : 'FALLBACK_ACTIVE'} />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>Event feed</p>
                  <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    Last event {cfg.feed_minutes_since_update.toLocaleString()} minutes ago
                  </p>
                </div>
                <StatusBadge value={cfg.feed_status} />
              </div>
              <div className="grid grid-cols-1 gap-3 py-3 sm:grid-cols-2">
                <div className="flex items-start gap-2">
                  <CalendarDays className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <div>
                    <p className="text-[10px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>Simulation date</p>
                    <p className="mt-1 text-xs font-medium tabular-nums" style={{ color: 'var(--text-primary)' }}>{cfg.reference_date}</p>
                  </div>
                </div>
                <div className="flex items-start gap-2">
                  <Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <div>
                    <p className="text-[10px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>Last feed update</p>
                    <p className="mt-1 text-xs font-medium tabular-nums" style={{ color: 'var(--text-primary)' }}>
                      {new Date(cfg.last_feed_update).toLocaleString()}
                    </p>
                  </div>
                </div>
              </div>
            </div>
            {!cfg.llm_configured && (
              <p role="status" className="mx-5 mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
                <Zap className="mr-1 inline h-3.5 w-3.5" />
                AI responses use grounded deterministic reasoning. An external provider can be enabled with a backend environment key; keep credentials server-side.
              </p>
            )}
            {cfg.feed_status !== 'HEALTHY' && (
              <p role="status" className="mx-5 mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
                Feed health reflects the age of ingested events. Connect a real event producer to the ingestion endpoint; demo recovery only simulates recovery.
              </p>
            )}
          </div>

          <div className="sw-card p-5">
            <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>What happens when you save</h2>
            <div className="mt-3 space-y-3">
              {[
                ['1', 'Rules are saved', 'Your thresholds become the active system settings.'],
                ['2', 'Order risk is recalculated', 'Current active orders are evaluated against the updated rules.'],
                ['3', 'Changes are recorded', 'The update is added to the Audit Trail for review.'],
              ].map(([step, title, description]) => (
                <div key={step} className="flex items-start gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-500/10 text-[10px] font-bold text-teal-400">{step}</span>
                  <div>
                    <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>{title}</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <Modal open={confirmReset} onClose={() => setConfirmReset(false)} title="Restore the demo dataset?" maxWidth="max-w-md">
        <div className="space-y-4">
          <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <p className="text-xs leading-relaxed text-amber-100">
              This replaces the current demo records with the original seeded data. Changes made to orders, inventory, suppliers, and settings will be lost. This cannot be undone.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmReset(false)}
              disabled={saving}
              className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleResetDemo}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-slate-950 disabled:opacity-60"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {saving ? 'Restoring...' : 'Confirm restore'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
