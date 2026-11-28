import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock3,
  PackageSearch,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Truck,
} from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { HumanGuardNotice, KpiCard, PageHeader, StatusBadge } from '../components/UI';

type ControlCenterData = {
  orders: any[];
  materials: any[];
  suppliers: any[];
  purchaseOrders: any[];
  events: any;
  auditLogs: any[];
  evaluation: any;
};

const formatTimestamp = (value: string | null | undefined) => {
  if (!value) return 'Time unavailable';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime())
    ? 'Time unavailable'
    : timestamp.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const humanize = (value: string) =>
  value.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

export const AIAgentPage: React.FC = () => {
  const { showToast } = useApp();
  const navigate = useNavigate();
  const [data, setData] = useState<ControlCenterData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [orderResponse, materialResponse, supplierResponse, poResponse, eventResponse, auditResponse, evaluation] =
        await Promise.all([
          api.get<{ orders: any[] }>('/orders'),
          api.get<{ materials: any[] }>('/materials'),
          api.get<{ suppliers: any[] }>('/suppliers'),
          api.get<{ purchase_orders: any[] }>('/purchase-orders'),
          api.get<any>('/events'),
          api.get<{ logs: any[] }>('/audit-logs'),
          api.get<any>('/agent/evaluation'),
        ]);
      setData({
        orders: orderResponse.orders,
        materials: materialResponse.materials,
        suppliers: supplierResponse.suppliers,
        purchaseOrders: poResponse.purchase_orders,
        events: eventResponse,
        auditLogs: auditResponse.logs,
        evaluation,
      });
      setLoadError('');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to refresh agent observations.';
      setLoadError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadData();
    const timer = window.setInterval(() => void loadData(), 30000);
    return () => window.clearInterval(timer);
  }, [loadData]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await loadData();
    } finally {
      setRefreshing(false);
    }
  };

  const activeOrders = data?.orders.filter((order) => !['CANCELLED', 'COMPLETED'].includes(order.status)) ?? [];
  const criticalOrders = activeOrders.filter((order) => order.risk_level === 'HIGH_RISK');
  const watchOrders = activeOrders.filter((order) => order.risk_level === 'WATCH');
  const supplierRisks = data?.suppliers.filter(
    (supplier) =>
      supplier.status !== 'ACTIVE'
      || (supplier.reliability_pct != null && supplier.reliability_pct < 82)
      || supplier.delayed_deliveries > 0,
  ) ?? [];
  const inventoryAnomalies = data?.materials.filter(
    (material) => material.health === 'CRITICAL' || material.has_discrepancy,
  ) ?? [];
  const pendingPOs = data?.purchaseOrders.filter((po) => po.status === 'PENDING_APPROVAL') ?? [];
  const feed = data?.events.feed_health;
  const feedHealthy = feed?.status === 'HEALTHY';

  const activity = useMemo(() => {
    if (!data) return [];
    const eventItems = (data.events.events ?? []).map((event: any) => ({
      id: `event-${event.id}`,
      timestamp: event.processed_at ?? event.timestamp,
      title: humanize(event.event_type),
      description: [
        event.order_id,
        event.material_id,
        event.supplier_id,
        event.status !== 'PROCESSED' ? event.status : null,
      ].filter(Boolean).join(' · ') || 'Operational event processed',
      source: 'Event stream',
    }));
    const auditItems = data.auditLogs.map((entry: any) => ({
      id: `audit-${entry.id}`,
      timestamp: entry.timestamp,
      title: humanize(entry.action),
      description: entry.description,
      source: 'Audit trail',
    }));
    return [...eventItems, ...auditItems]
      .sort((left, right) => {
        const leftTime = new Date(left.timestamp ?? '').getTime();
        const rightTime = new Date(right.timestamp ?? '').getTime();
        return (Number.isNaN(rightTime) ? 0 : rightTime) - (Number.isNaN(leftTime) ? 0 : leftTime);
      })
      .slice(0, 8);
  }, [data]);

  const openCoPlanning = (orderId: string) => {
    navigate(`/orders?coplan=${encodeURIComponent(orderId)}`);
  };

  if (loading && !data) {
    return (
      <div role="status" className="flex min-h-[50vh] items-center justify-center text-sm" style={{ color: 'var(--text-secondary)' }}>
        Connecting to live operations data...
      </div>
    );
  }

  if (!data && loadError) {
    return (
      <div role="alert" className="sw-card mx-auto mt-10 max-w-xl p-6 text-center">
        <AlertTriangle className="mx-auto h-8 w-8 text-rose-600 dark:text-rose-300" />
        <h1 className="mt-3 text-base font-bold" style={{ color: 'var(--text-primary)' }}>Live operations data is unavailable</h1>
        <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>{loadError}</p>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-cyan-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Retry connection
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="AI Agent Control Center"
        subtitle="AI Co-Planning Mode monitors operational risk, explains evidence, and waits for your decision."
        actions={
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="sw-elevated inline-flex min-h-10 items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-60"
            style={{ color: 'var(--text-secondary)' }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Refreshing' : 'Refresh'}
          </button>
        }
      />

      <HumanGuardNotice text="The agent may analyze and simulate proposals, but never changes inventory or places a supplier order. You remain in control." />

      {loadError && (
        <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-800 dark:text-rose-200">
          Refresh failed; showing the last successfully loaded data. {loadError}
        </div>
      )}

      {!feedHealthy && (
        <div role="status" className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
          <div className="flex gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-300" />
            <div>
              <p className="text-sm font-bold text-amber-800 dark:text-amber-200">AI recommendations paused — data feed {feed?.status ?? 'unknown'}</p>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {feed?.last_successful_update
                  ? `Last successful event ${formatTimestamp(feed.last_successful_update)} · ${feed.minutes_since_update ?? 'unknown'} minute(s) ago.`
                  : 'No successful event timestamp is available.'}
                {' '}Review risks with caution; proposal submission requires a healthy feed.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/alerts-events')}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-500/10 dark:text-amber-200"
          >
            Review feed health <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <section aria-label="Agent monitoring status" className="sw-card flex flex-wrap items-center justify-between gap-4 p-4">
        <div className="flex items-center gap-3">
          <div className={`flex h-11 w-11 items-center justify-center rounded-xl ${feedHealthy ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'}`}>
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Agent status</p>
            <p className="mt-0.5 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              {feedHealthy ? 'MONITORING LIVE OPERATIONS' : 'MONITORING · RECOMMENDATIONS PAUSED'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
          <span><strong style={{ color: 'var(--text-primary)' }}>{activeOrders.length}</strong> orders monitored</span>
          <span><strong style={{ color: 'var(--text-primary)' }}>{data?.materials.length ?? 0}</strong> materials monitored</span>
          <span><strong style={{ color: 'var(--text-primary)' }}>{data?.suppliers.length ?? 0}</strong> suppliers monitored</span>
          <span className="inline-flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${feedHealthy ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            Feed {feed?.status ?? 'unknown'}
          </span>
        </div>
      </section>

      <section aria-label="Active agent observations" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="CRD risks"
          value={criticalOrders.length}
          sublabel={`${watchOrders.length} additional orders on watch`}
          icon={<AlertTriangle className="h-5 w-5" />}
          tone={criticalOrders.length ? 'red' : 'green'}
          onClick={() => navigate('/orders')}
        />
        <KpiCard
          label="Supplier risks"
          value={supplierRisks.length}
          sublabel="Late, at-risk, or low-reliability suppliers"
          icon={<Truck className="h-5 w-5" />}
          tone={supplierRisks.length ? 'amber' : 'green'}
          onClick={() => navigate('/suppliers')}
        />
        <KpiCard
          label="Inventory anomalies"
          value={inventoryAnomalies.length}
          sublabel="Critical stock or count discrepancies"
          icon={<PackageSearch className="h-5 w-5" />}
          tone={inventoryAnomalies.length ? 'amber' : 'green'}
          onClick={() => navigate('/inventory')}
        />
        <KpiCard
          label="Proposals awaiting decision"
          value={pendingPOs.length}
          sublabel="Purchase orders in the human approval queue"
          icon={<ShieldCheck className="h-5 w-5" />}
          tone={pendingPOs.length ? 'amber' : 'slate'}
          onClick={() => navigate('/purchase-orders')}
        />
      </section>

      <section className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.9fr)]">
        <div className="space-y-5">
          {criticalOrders.length > 0 ? (
            <article className="sw-card overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-cyan-600 dark:text-cyan-300" />
                  <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>AI intervention · review required</h2>
                </div>
                <span className="rounded-full bg-rose-500/10 px-2.5 py-1 text-[10px] font-bold text-rose-700 dark:text-rose-300">
                  {criticalOrders.length} HIGH-RISK ORDERS
                </span>
              </div>
              <div className="p-5">
                {criticalOrders.slice(0, 3).map((order) => (
                  <div key={order.id} className="flex flex-wrap items-center justify-between gap-3 border-b py-3 last:border-0 last:pb-0 first:pt-0" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold" style={{ color: 'var(--text-primary)' }}>{order.id}</span>
                        <StatusBadge value={order.risk_level} />
                        <StatusBadge value={order.priority_label} tone="neutral" size="sm" />
                      </div>
                      <p className="mt-1 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{order.customer_name} · {order.product_name}</p>
                      <p className="mt-1 line-clamp-2 text-xs" style={{ color: 'var(--text-secondary)' }}>{order.risk_reason}</p>
                      <p className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        CRD {formatTimestamp(order.crd)} · Projected ship {order.projected_ship_date ? formatTimestamp(order.projected_ship_date) : 'uncertain'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openCoPlanning(order.id)}
                      className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg bg-cyan-700 px-3.5 py-2 text-xs font-bold text-white transition-colors hover:bg-cyan-800"
                    >
                      Review impact <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {criticalOrders.length > 3 && (
                  <button type="button" onClick={() => navigate('/orders?risk=HIGH_RISK')} className="mt-3 text-xs font-semibold text-cyan-700 hover:underline dark:text-cyan-300">
                    View all {criticalOrders.length} high-risk orders
                  </button>
                )}
              </div>
            </article>
          ) : (
            <article className="sw-card flex items-center gap-3 p-5">
              <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-300" />
              <div>
                <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>No critical CRD risks detected</h2>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>The agent will surface an intervention here when an active order requires review.</p>
              </div>
            </article>
          )}

          <article className="sw-card overflow-hidden">
            <div className="flex items-center justify-between border-b px-5 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <div>
                <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Active proposals</h2>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>Human-reviewed purchase orders. Nothing is sent to suppliers automatically.</p>
              </div>
              <button type="button" onClick={() => navigate('/purchase-orders')} className="text-xs font-semibold text-cyan-700 hover:underline dark:text-cyan-300">
                Approval queue <ArrowRight className="inline h-3.5 w-3.5" />
              </button>
            </div>
            {pendingPOs.length ? (
              <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {pendingPOs.slice(0, 4).map((po) => (
                  <div key={po.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <div>
                      <p className="text-xs font-bold" style={{ color: 'var(--text-primary)' }}>{po.id} · {po.material_id} {po.material_name}</p>
                      <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                        {po.ordered_qty} {po.unit} · {po.supplier_name} · ETA {formatTimestamp(po.expected_arrival)}
                      </p>
                    </div>
                    <StatusBadge value={po.status} />
                  </div>
                ))}
              </div>
            ) : (
              <p className="px-5 py-6 text-center text-xs" style={{ color: 'var(--text-secondary)' }}>No purchase proposals are awaiting a human decision.</p>
            )}
          </article>
        </div>

        <div className="sw-card">
          <div className="flex items-center gap-2 border-b px-5 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
            <Clock3 className="h-4 w-4 text-cyan-600 dark:text-cyan-300" />
            <div>
              <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Recent agent activity</h2>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>System events and human decisions · latest first</p>
            </div>
          </div>
          {activity.length ? (
            <ol className="divide-y px-5" style={{ borderColor: 'var(--border-subtle)' }}>
              {activity.map((item) => (
                <li key={item.id} className="relative grid grid-cols-[14px_minmax(0,1fr)] gap-3 py-3">
                  <span className="mt-1.5 h-2.5 w-2.5 rounded-full border-2 border-cyan-500 bg-cyan-500/15" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>{item.title}</p>
                      <time className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{formatTimestamp(item.timestamp)}</time>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px]" style={{ color: 'var(--text-secondary)' }}>{item.description}</p>
                    <span className="mt-1 inline-block text-[9px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>{item.source}</span>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="px-5 py-8 text-center text-xs" style={{ color: 'var(--text-secondary)' }}>No recent events or audit decisions.</p>
          )}
        </div>
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <div className="sw-card p-5">
          <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Recommendation evidence</h2>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>Every intervention links to live order, allocation, supplier, and material records.</p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button type="button" onClick={() => navigate('/orders')} className="sw-elevated flex items-center justify-between rounded-lg p-3 text-left text-xs font-semibold">
              Orders & CRD risk <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => navigate('/inventory')} className="sw-elevated flex items-center justify-between rounded-lg p-3 text-left text-xs font-semibold">
              Inventory evidence <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <div className="sw-card p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-300" />
            <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Human-agent outcomes</h2>
          </div>
          {data?.evaluation?.hai?.feedback_count ? (
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <span>{data.evaluation.hai.feedback_count} feedback responses</span>
              <span>Task success {data.evaluation.hai.task_success_rate_pct ?? '—'}%</span>
              <span>Trust {data.evaluation.hai.avg_trust_rating ?? '—'} / 5</span>
              <span>Control {data.evaluation.hai.avg_control_rating ?? '—'} / 5</span>
            </div>
          ) : (
            <p className="mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>No planner feedback has been recorded yet. Decisions and proposals are still captured in the audit trail.</p>
          )}
        </div>
      </section>
    </div>
  );
};
