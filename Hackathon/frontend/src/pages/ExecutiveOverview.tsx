import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  Boxes,
  ClipboardList,
  DollarSign,
  FlaskConical,
  Play,
  RefreshCw,
  ShieldAlert,
  ShoppingCart,
  Truck,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { EmptyState, ErrorState, KpiCard, PageHeader, PageLoading, StatusBadge } from '../components/UI';

interface DashboardKpis {
  total_active_orders: number;
  orders_high_risk: number;
  orders_watch: number;
  orders_on_track: number;
  critical_raw_materials: number;
  low_stock_materials: number;
  total_stock_value: number;
  materials_with_available_stock?: number;
  materials_with_uncovered_shortages?: number;
  supplier_on_time_pct?: number | null;
  open_purchase_orders?: number;
  pending_po_approvals: number;
  supplier_delays: number;
  feed_health: string;
  feed_last_update_mins: number;
}

interface MaterialPosition {
  material_id: string;
  name: string;
  unit: string;
  on_hand: number;
  incoming: number;
  allocated: number;
  net_availability: number;
  safety_stock: number;
  demand: number;
  shortage: number;
  coverage_pct: number | null;
  health: string;
}

interface SupplierPerformance {
  supplier_id: string;
  name: string;
  full_name: string;
  reliability_pct: number | null;
  on_time: number;
  late: number;
}

interface BacklogPoint {
  date: string;
  total_orders: number;
  at_risk_orders: number;
  watch_orders: number;
  on_track_orders: number;
}

interface DashboardResponse {
  kpis: DashboardKpis;
  inventory_health_summary: {
    healthy: number;
    low_stock: number;
    critical: number;
    overstocked: number;
    total: number;
  };
  charts: {
    orders_by_risk: Array<{ name: string; value: number; color: string }>;
    inventory_levels: MaterialPosition[];
    demand_vs_availability: MaterialPosition[];
    backlog_trend: BacklogPoint[];
    supplier_reliability: SupplierPerformance[];
    critical_shortages: MaterialPosition[];
  };
  briefing: {
    role: string;
    headline: string;
    bullets: string[];
    top_priorities: string[];
  };
  critical_alerts: Array<{
    id: string;
    severity: string;
    title: string;
    description: string;
    material_id: string | null;
    order_id: string | null;
    recommended_action: string;
    created_at: string;
  }>;
  recent_events: Array<{
    id: number;
    event_id: string;
    event_type: string;
    material_id: string | null;
    order_id: string | null;
    status: string;
    error_message: string | null;
    processed_at: string;
  }>;
}

const tooltipStyle = {
  backgroundColor: 'var(--bg-card)',
  borderColor: 'var(--border-subtle)',
  borderRadius: 10,
  color: 'var(--text-primary)',
  boxShadow: 'var(--card-shadow)',
};

const chartGridColor = 'var(--border-subtle)';
const axisStyle = { fill: 'var(--text-muted)', fontSize: 11 };

function formatCurrency(value: number) {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(value);
}

function formatAge(minutes: number) {
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m ago`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h ago`;
}

function formatTimestamp(value: string) {
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return value || 'Time unavailable';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(timestamp);
}

export const ExecutiveOverview: React.FC = () => {
  const { role, showToast, refreshHeaderStatus } = useApp();
  const navigate = useNavigate();
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await api.get<DashboardResponse>(`/dashboard?role=${encodeURIComponent(role)}`);
      setData(response);
      setError(null);
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : 'Failed to load the dashboard.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  }, [role, showToast]);

  useEffect(() => {
    let active = true;
    const fetchInitialDashboard = async () => {
      try {
        const response = await api.get<DashboardResponse>(`/dashboard?role=${encodeURIComponent(role)}`);
        if (active) {
          setData(response);
          setError(null);
        }
      } catch (requestError) {
        if (active) {
          const message = requestError instanceof Error ? requestError.message : 'Failed to load the dashboard.';
          setError(message);
          showToast(message, 'error');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void fetchInitialDashboard();
    return () => {
      active = false;
    };
  }, [role, showToast]);

  const handleRunAnalysis = async () => {
    try {
      setAnalyzing(true);
      await api.post('/allocations/run');
      setLoading(true);
      await load();
      await refreshHeaderStatus();
      showToast('Allocation and delivery-risk analysis completed.', 'success');
    } catch (requestError) {
      showToast(requestError instanceof Error ? requestError.message : 'Analysis could not be completed.', 'error');
    } finally {
      setAnalyzing(false);
    }
  };

  const health = data?.inventory_health_summary;
  const kpis = data?.kpis;
  const charts = data?.charts;
  const briefing = data?.briefing;

  const attentionItems = useMemo(() => {
    if (!kpis) return [];
    const items: Array<{ title: string; detail: string; route: string; tone: 'danger' | 'warning' }> = [];
    if (kpis.feed_health !== 'HEALTHY') {
      items.push({
        title: `Inventory feed ${kpis.feed_health.toLowerCase()}`,
        detail: `Last update ${formatAge(kpis.feed_last_update_mins)}`,
        route: '/alerts-events',
        tone: kpis.feed_health === 'FAILED' ? 'danger' : 'warning',
      });
    }
    if (kpis.orders_high_risk > 0) {
      items.push({
        title: `${kpis.orders_high_risk} production orders at high risk`,
        detail: 'Review customer delivery commitments',
        route: '/orders?risk=HIGH_RISK',
        tone: 'danger',
      });
    }
    if ((kpis.materials_with_uncovered_shortages ?? 0) > 0) {
      items.push({
        title: `${kpis.materials_with_uncovered_shortages} materials have uncovered shortages`,
        detail: `${kpis.critical_raw_materials} currently critical by stock health`,
        route: '/inventory?health=CRITICAL',
        tone: 'danger',
      });
    }
    if (kpis.supplier_delays > 0) {
      items.push({
        title: `${kpis.supplier_delays} inbound shipments are delayed`,
        detail: 'Review delivery dates and supplier exposure',
        route: '/suppliers',
        tone: 'warning',
      });
    }
    if ((kpis.open_purchase_orders ?? kpis.pending_po_approvals) > 0) {
      items.push({
        title: `${kpis.open_purchase_orders ?? kpis.pending_po_approvals} purchase orders need review`,
        detail: 'Includes draft and pending-approval orders',
        route: '/purchase-orders',
        tone: 'warning',
      });
    }
    return items;
  }, [kpis]);

  if (loading && !data) return <PageLoading label="Loading the executive overview" />;
  if (error && !data) {
    return <ErrorState title="Dashboard unavailable" message={error} onRetry={() => void load()} />;
  }
  if (!data || !kpis || !health || !charts || !briefing) {
    return <EmptyState title="No dashboard data is available" subtitle="Refresh to try loading the latest operational snapshot." />;
  }

  const roleFocus = {
    'Production Planner': {
      title: 'Protect delivery commitments',
      description: 'Prioritize order sequencing, material coverage, and customer required dates.',
      action: 'Review at-risk orders',
      route: '/orders?risk=HIGH_RISK',
      icon: ClipboardList,
      metrics: [
        { label: 'High risk', value: kpis.orders_high_risk },
        { label: 'Watch', value: kpis.orders_watch },
        { label: 'On track', value: kpis.orders_on_track },
      ],
    },
    'Procurement Manager': {
      title: 'Secure material supply',
      description: 'Review uncovered shortages, supplier reliability, and open purchase orders.',
      action: 'Review purchase orders',
      route: '/purchase-orders',
      icon: ShoppingCart,
      metrics: [
        { label: 'Open purchase orders', value: kpis.open_purchase_orders ?? kpis.pending_po_approvals },
        { label: 'Materials short', value: kpis.materials_with_uncovered_shortages ?? '—' },
        { label: 'Supplier delays', value: kpis.supplier_delays },
      ],
    },
    'Factory Manager': {
      title: 'Monitor plant performance',
      description: 'Review inventory value, delivery exposure, and the current plant stock position.',
      action: 'Review inventory health',
      route: '/inventory',
      icon: Activity,
      metrics: [
        { label: 'Active orders', value: kpis.total_active_orders },
        { label: 'High risk', value: kpis.orders_high_risk },
        { label: 'Inventory value', value: formatCurrency(kpis.total_stock_value) },
      ],
    },
  }[role];
  const RoleFocusIcon = roleFocus.icon;

  const availablePurchaseOrders = kpis.open_purchase_orders ?? kpis.pending_po_approvals;
  const riskData = charts.orders_by_risk ?? [];
  const coverageData = charts.demand_vs_availability ?? [];
  const backlogData = charts.backlog_trend ?? [];
  const supplierData = charts.supplier_reliability ?? [];
  const alertData = data.critical_alerts ?? [];
  const eventData = data.recent_events ?? [];
  const dashboardMetricsAvailable =
    typeof kpis.materials_with_available_stock === 'number' &&
    typeof kpis.materials_with_uncovered_shortages === 'number' &&
    typeof kpis.open_purchase_orders === 'number' &&
    Object.prototype.hasOwnProperty.call(kpis, 'supplier_on_time_pct');
  const supplierRateSublabel = !dashboardMetricsAvailable
    ? 'Restart the backend to load the latest metrics'
    : supplierData.some((supplier) => supplier.on_time + supplier.late > 0)
      ? 'Weighted from recorded deliveries'
      : 'No delivery history available';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Executive Overview"
        subtitle="A current operational snapshot of inventory, supplier delivery, purchase orders, and production risk."
        actions={
          <>
            <button
              type="button"
              onClick={handleRunAnalysis}
              disabled={analyzing}
              className="sw-primary-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold shadow-sm disabled:opacity-60"
            >
              <Play className="h-4 w-4" />
              {analyzing ? 'Analyzing…' : 'Run analysis'}
            </button>
            <button
              type="button"
              onClick={() => navigate('/simulator')}
              className="sw-elevated inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium hover:border-blue-300"
              style={{ color: 'var(--text-primary)' }}
            >
              <FlaskConical className="h-4 w-4 text-blue-600 dark:text-blue-300" />
              What-if simulator
            </button>
            <button
              type="button"
              onClick={() => {
                setLoading(true);
                void load();
              }}
              disabled={loading}
              aria-label="Refresh dashboard"
              className="sw-elevated inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-60"
              style={{ color: 'var(--text-primary)' }}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </>
        }
      />

      {!dashboardMetricsAvailable && (
        <div role="status" className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Some dashboard metrics are unavailable because the backend is serving an older response schema. Restart or update the backend to load the latest metrics.
          </p>
        </div>
      )}

      {error && (
        <ErrorState
          title="Dashboard refresh failed"
          message={error}
          onRetry={() => {
            setLoading(true);
            void load();
          }}
        />
      )}

      <section className="sw-card p-5 sm:p-6" aria-labelledby="role-focus-title">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700 dark:bg-blue-400/10 dark:text-blue-300">
            <RoleFocusIcon className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-blue-700 dark:text-blue-300">
              For {role}
            </p>
            <h2 id="role-focus-title" className="mt-1 text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
              {roleFocus.title}
            </h2>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>{roleFocus.description}</p>
            <p className="mt-3 text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{briefing.headline}</p>
          </div>
          <button
            type="button"
            onClick={() => navigate(roleFocus.route)}
            className="sw-primary-button inline-flex shrink-0 items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold"
          >
            {roleFocus.action} <ArrowRight className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 grid grid-cols-1 gap-3 border-t pt-4 sm:grid-cols-3" style={{ borderColor: 'var(--border-subtle)' }}>
          {roleFocus.metrics.map((metric) => (
            <div key={metric.label} className="rounded-lg bg-slate-50 px-3.5 py-3 dark:bg-slate-900/50">
              <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{metric.label}</p>
              <p className="mt-1 text-lg font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>{metric.value}</p>
            </div>
          ))}
        </div>
        {briefing.top_priorities?.[0] && (
          <p className="mt-4 flex items-start gap-2 rounded-lg border border-blue-100 bg-blue-50/70 px-3.5 py-3 text-sm text-blue-950 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-100">
            <ArrowRight className="mt-0.5 h-4 w-4 shrink-0" />
            <span><strong>Recommended next step:</strong> {briefing.top_priorities[0]}</span>
          </p>
        )}
      </section>

      <section aria-labelledby="overview-kpis">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="overview-kpis" className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Operations at a glance
          </h2>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>Current backend snapshot</span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
          <KpiCard
            label="Total inventory value"
            value={formatCurrency(kpis.total_stock_value)}
            sublabel="On-hand stock at unit cost"
            icon={<DollarSign className="h-4 w-4" />}
            tone="teal"
            onClick={() => navigate('/inventory')}
          />
          <KpiCard
            label="SKUs with available stock"
            value={`${kpis.materials_with_available_stock ?? '—'} / ${health.total}`}
            sublabel="Positive net availability"
            icon={<Boxes className="h-4 w-4" />}
            tone="green"
            onClick={() => navigate('/inventory')}
          />
          <KpiCard
            label="Materials with shortages"
            value={kpis.materials_with_uncovered_shortages ?? '—'}
            sublabel={`${kpis.critical_raw_materials} critical · ${kpis.low_stock_materials} low stock`}
            icon={<AlertTriangle className="h-4 w-4" />}
            tone={(kpis.materials_with_uncovered_shortages ?? 0) > 0 ? 'red' : 'green'}
            onClick={() => navigate('/inventory?health=CRITICAL')}
          />
          <KpiCard
            label="Open purchase orders"
            value={availablePurchaseOrders}
            sublabel="Draft or pending approval"
            icon={<ShoppingCart className="h-4 w-4" />}
            tone={availablePurchaseOrders > 0 ? 'amber' : 'green'}
            onClick={() => navigate('/purchase-orders')}
          />
          <KpiCard
            label="Production orders at risk"
            value={kpis.orders_high_risk}
            sublabel={`${kpis.orders_watch} additional orders on watch`}
            icon={<ClipboardList className="h-4 w-4" />}
            tone={kpis.orders_high_risk > 0 ? 'red' : 'green'}
            onClick={() => navigate('/orders?risk=HIGH_RISK')}
          />
          <KpiCard
            label="Supplier on-time delivery"
            value={kpis.supplier_on_time_pct == null ? '—' : `${kpis.supplier_on_time_pct}%`}
            sublabel={supplierRateSublabel}
            icon={<Truck className="h-4 w-4" />}
            tone={kpis.supplier_on_time_pct == null ? 'slate' : kpis.supplier_on_time_pct >= 85 ? 'green' : 'amber'}
            onClick={() => navigate('/suppliers')}
          />
        </div>
      </section>

      <section className="sw-card p-4 sm:p-5" aria-labelledby="attention-title">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-amber-700 dark:text-amber-300" />
            <h2 id="attention-title" className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Needs attention</h2>
          </div>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>Prioritized from live operational data</span>
        </div>
        {attentionItems.length ? (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
            {attentionItems.map((item) => (
              <button
                key={item.title}
                type="button"
                onClick={() => navigate(item.route)}
                className={`flex min-h-[76px] items-start gap-3 rounded-lg border p-3 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/50 ${
                  item.tone === 'danger'
                    ? 'border-rose-200 dark:border-rose-900'
                    : 'border-amber-200 dark:border-amber-900'
                }`}
              >
                <span className={`mt-0.5 ${item.tone === 'danger' ? 'text-rose-700 dark:text-rose-300' : 'text-amber-700 dark:text-amber-300'}`}>
                  <AlertTriangle className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{item.title}</span>
                  <span className="mt-1 block text-xs" style={{ color: 'var(--text-secondary)' }}>{item.detail}</span>
                </span>
                <ArrowRight className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
              </button>
            ))}
          </div>
        ) : (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
            No urgent inventory, order, supplier, purchase-order, or feed issues were reported.
          </p>
        )}
      </section>

      <section aria-labelledby="operational-charts-title">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 id="operational-charts-title" className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Operational performance
            </h2>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
              Risk and availability indicators from the latest backend calculation.
            </p>
          </div>
          {loading && <span className="text-xs" role="status" style={{ color: 'var(--text-muted)' }}>Refreshing snapshot…</span>}
        </div>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <div className="sw-card p-4 sm:p-5">
            <div className="mb-3">
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Production backlog by required date</h3>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>Open orders grouped by customer required date</p>
            </div>
            {backlogData.length ? (
              <div className="h-[280px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={backlogData} margin={{ top: 8, right: 12, bottom: 8, left: 0 }}>
                    <CartesianGrid vertical={false} stroke={chartGridColor} />
                    <XAxis dataKey="date" tick={axisStyle} tickLine={false} axisLine={{ stroke: chartGridColor }} />
                    <YAxis allowDecimals={false} tick={axisStyle} tickLine={false} axisLine={false} width={34} label={{ value: 'Orders', angle: -90, position: 'insideLeft', fill: 'var(--text-muted)', fontSize: 11 }} />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      formatter={(value) => [`${Number(value)} orders`, '']}
                      labelFormatter={(label) => `CRD window: ${label}`}
                    />
                    <Legend />
                    <Bar dataKey="on_track_orders" name="On track" stackId="orders" fill="#16a34a" />
                    <Bar dataKey="watch_orders" name="Watch" stackId="orders" fill="#d97706" />
                    <Bar dataKey="at_risk_orders" name="High risk" stackId="orders" fill="#dc2626" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState title="No active order backlog" subtitle="There are no current orders to plot." />
            )}
          </div>

          <div className="sw-card p-4 sm:p-5">
            <div className="mb-3">
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Net availability versus BOM demand</h3>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>Percentage ratio keeps different material units comparable; values above 100% exceed current demand.</p>
            </div>
            {coverageData.length ? (
              <div className="h-[280px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={coverageData} layout="vertical" margin={{ top: 8, right: 20, bottom: 8, left: 8 }}>
                    <CartesianGrid horizontal={false} stroke={chartGridColor} />
                    <XAxis type="number" tick={axisStyle} tickLine={false} axisLine={{ stroke: chartGridColor }} tickFormatter={(value) => `${value}%`} label={{ value: 'Net availability ÷ demand (%)', position: 'insideBottom', offset: -2, fill: 'var(--text-muted)', fontSize: 11 }} />
                    <YAxis dataKey="material_id" type="category" width={76} tick={axisStyle} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      formatter={(value) => [`${Number(value).toLocaleString()}%`, 'Net availability / demand']}
                      labelFormatter={(label) => `Material: ${label}`}
                    />
                    <Bar dataKey="coverage_pct" name="Availability / demand" fill="#2563eb" radius={[0, 4, 4, 0]} maxBarSize={24} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState title="No material demand to compare" subtitle="Current allocations do not contain material demand." />
            )}
            <p className="mt-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Current snapshot only. The API does not provide historical stock snapshots for a trustworthy inventory trend.
            </p>
          </div>

          <div className="sw-card p-4 sm:p-5">
            <div className="mb-3">
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Supplier on-time delivery</h3>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>Recorded deliveries; reliability is on-time deliveries divided by total deliveries.</p>
            </div>
            {supplierData.length ? (
              <div className="h-[280px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={supplierData} layout="vertical" margin={{ top: 8, right: 20, bottom: 8, left: 8 }}>
                    <CartesianGrid horizontal={false} stroke={chartGridColor} />
                    <XAxis type="number" domain={[0, 100]} tick={axisStyle} tickLine={false} axisLine={{ stroke: chartGridColor }} tickFormatter={(value) => `${value}%`} />
                    <YAxis dataKey="name" type="category" width={105} tick={axisStyle} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      formatter={(value) => [`${value ?? '—'}%`, 'On-time delivery']}
                      labelFormatter={(_, payload) => payload?.[0]?.payload?.full_name ?? ''}
                    />
                    <Bar dataKey="reliability_pct" name="On-time delivery" radius={[0, 4, 4, 0]} maxBarSize={24}>
                      {supplierData.map((supplier) => (
                        <Cell
                          key={supplier.supplier_id}
                          fill={supplier.reliability_pct == null ? '#94a3b8' : supplier.reliability_pct >= 85 ? '#16a34a' : supplier.reliability_pct >= 75 ? '#d97706' : '#dc2626'}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState title="No supplier delivery history" subtitle="Supplier reliability will appear after delivery records exist." />
            )}
          </div>

          <div className="sw-card p-4 sm:p-5">
            <div className="mb-3">
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Production order risk mix</h3>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>Counts of active orders by calculated risk category</p>
            </div>
            {riskData.some((entry) => entry.value > 0) ? (
              <div className="h-[280px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={riskData} dataKey="value" nameKey="name" innerRadius={62} outerRadius={94} paddingAngle={3}>
                      {riskData.map((entry) => <Cell key={entry.name} fill={entry.color} />)}
                    </Pie>
                    <Tooltip contentStyle={tooltipStyle} formatter={(value) => [`${Number(value)} orders`, '']} />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState title="No active orders" subtitle="Risk distribution will appear when orders are present." />
            )}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <section className="sw-card overflow-hidden xl:col-span-2" aria-labelledby="alerts-title">
          <div className="flex items-center justify-between gap-3 border-b px-4 py-4 sm:px-5" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-rose-700 dark:text-rose-300" />
              <div>
                <h2 id="alerts-title" className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Critical and active alerts</h2>
                <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>Actionable alerts from the backend</p>
              </div>
            </div>
            <button type="button" onClick={() => navigate('/alerts-events')} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline dark:text-blue-300">
              View all <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          {alertData.length ? (
            <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {alertData.map((alert) => (
                <li key={alert.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:px-5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{alert.title}</p>
                    <p className="mt-1 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>{alert.description}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusBadge value={alert.severity} />
                    {alert.order_id && (
                      <button type="button" onClick={() => navigate(`/orders?search=${encodeURIComponent(alert.order_id ?? '')}`)} className="text-xs font-medium text-blue-700 hover:underline dark:text-blue-300">
                        {alert.order_id}
                      </button>
                    )}
                    {alert.material_id && (
                      <button type="button" onClick={() => navigate(`/inventory?search=${encodeURIComponent(alert.material_id ?? '')}`)} className="text-xs font-medium text-blue-700 hover:underline dark:text-blue-300">
                        {alert.material_id}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No active alerts" subtitle="No actionable alerts were returned for this snapshot." />
          )}
        </section>

        <section className="sw-card overflow-hidden" aria-labelledby="recent-events-title">
          <div className="flex items-center justify-between gap-3 border-b px-4 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-blue-700 dark:text-blue-300" />
              <div>
                <h2 id="recent-events-title" className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Recent activity</h2>
                <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>Latest processed inventory events</p>
              </div>
            </div>
            <button type="button" onClick={() => navigate('/alerts-events')} aria-label="Open event stream" className="rounded-md p-1.5 text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-950/40">
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
          {eventData.length ? (
            <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {eventData.map((event) => (
                <li key={event.id} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{event.event_type.replace(/_/g, ' ')}</p>
                    <p className="mt-1 truncate font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>{event.event_id}</p>
                    {(event.material_id || event.order_id) && (
                      <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{event.material_id ?? event.order_id}</p>
                    )}
                    <p className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>{formatTimestamp(event.processed_at)}</p>
                  </div>
                  <StatusBadge value={event.status} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="No recent events" subtitle="Processed inventory events will appear here." />
          )}
        </section>
      </div>

      <section className="sw-card p-4 sm:p-5" aria-labelledby="briefing-title">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-700 dark:bg-blue-400/10 dark:text-blue-300">
              <Bot className="h-4 w-4" />
            </span>
            <div>
              <h2 id="briefing-title" className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>AI operational briefing</h2>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>Grounded in current allocations, BOM requirements, and supplier schedules</p>
            </div>
          </div>
          <button type="button" onClick={() => navigate('/agent')} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline dark:text-blue-300">
            Open AI Control Center <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
        {briefing.bullets.length ? (
          <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {briefing.bullets.map((bullet, index) => (
              <li key={`${index}-${bullet}`} className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2.5 text-sm dark:bg-slate-900/50">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-600" />
                <span style={{ color: 'var(--text-secondary)' }}>{bullet}</span>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="No briefing available" subtitle="The backend returned no briefing points for this role." />
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => navigate('/simulator?preset=delay')} className="sw-elevated inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium">
            <Truck className="h-3.5 w-3.5 text-blue-700 dark:text-blue-300" /> Preview supplier delay
          </button>
          <button type="button" onClick={() => navigate('/simulator?preset=spike')} className="sw-elevated inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium">
            <FlaskConical className="h-3.5 w-3.5 text-blue-700 dark:text-blue-300" /> Preview demand increase
          </button>
          <button type="button" onClick={() => navigate('/purchase-orders')} className="sw-elevated inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium">
            <ShoppingCart className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" /> Review purchase orders
          </button>
        </div>
      </section>
    </div>
  );
};
