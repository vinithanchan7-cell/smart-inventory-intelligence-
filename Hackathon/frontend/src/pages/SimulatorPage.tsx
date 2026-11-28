import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, Download, Info, Play, RotateCcw, Save, Sparkles, Truck } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { PageHeader, StatusBadge } from '../components/UI';

type ScenarioType =
  | 'SUPPLIER_DELAY'
  | 'DEMAND_SPIKE'
  | 'STOCK_REDUCTION'
  | 'SUPPLIER_FAILURE'
  | 'ALTERNATIVE_SUPPLIER';

type ResultsTab = 'orders' | 'materials' | 'shipments';
type SimulationOverrides = Partial<{
  scenario: ScenarioType;
  supplierId: string;
  delayDays: number;
}>;

const savedScenarioStorageKey = 'stockwise.savedSimulatorScenario';

const scenarioOptions: { id: ScenarioType; label: string; description: string }[] = [
  {
    id: 'SUPPLIER_DELAY',
    label: 'Supplier delay',
    description: 'Push back the selected supplier’s incoming shipments.',
  },
  {
    id: 'DEMAND_SPIKE',
    label: 'Demand increase',
    description: 'Add units to an order or test a new rush order.',
  },
  {
    id: 'STOCK_REDUCTION',
    label: 'Stock loss / quarantine',
    description: 'Remove available quantity of a selected material.',
  },
  {
    id: 'SUPPLIER_FAILURE',
    label: 'Supplier outage',
    description: 'Test the impact of a supplier becoming unavailable.',
  },
  {
    id: 'ALTERNATIVE_SUPPLIER',
    label: 'Switch supplier',
    description: 'Preview rerouting material to another supplier.',
  },
];

const tableGridCellStyle = {
  borderColor: 'color-mix(in srgb, var(--text-secondary) 45%, transparent)',
};

const formatResultDate = (value: string | null | undefined) => {
  if (!value || value === 'TBD') return value || '—';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { month: 'short', day: '2-digit' });
};

const resultDateValue = (value: string | null | undefined) => {
  if (!value || value === 'TBD') return Number.POSITIVE_INFINITY;
  const timestamp = new Date(`${value}T00:00:00`).getTime();
  return Number.isNaN(timestamp) ? Number.POSITIVE_INFINITY : timestamp;
};

const csvCell = (value: unknown) => {
  let text = value == null ? '' : String(value);
  if (typeof value === 'string' && /^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

export const SimulatorPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const { identity, showToast, refreshHeaderStatus } = useApp();

  const [scenario, setScenario] = useState<ScenarioType>('SUPPLIER_DELAY');
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [materials, setMaterials] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);

  const [supplierId, setSupplierId] = useState('SUP-001');
  const [delayDays, setDelayDays] = useState(4);
  const [productId, setProductId] = useState('PRD-001');
  const [orderId, setOrderId] = useState('');
  const [extraQty, setExtraQty] = useState(20);
  const [hypoCrd, setHypoCrd] = useState('2026-12-03');
  const [materialId, setMaterialId] = useState('MAT-001');
  const [reductionQty, setReductionQty] = useState(30);
  const [altSupplierId, setAltSupplierId] = useState('SUP-005');

  const [result, setResult] = useState<any>(null);
  const [running, setRunning] = useState(false);
  const [activeView, setActiveView] = useState<'setup' | 'results'>('setup');
  const [resultTab, setResultTab] = useState<ResultsTab>('orders');
  const [showDelayedOnly, setShowDelayedOnly] = useState(false);
  const [dateSort, setDateSort] = useState<'earliest' | 'latest'>('earliest');
  const currentScenario = scenarioOptions.find((option) => option.id === scenario) ?? scenarioOptions[0];

  useEffect(() => {
    Promise.all([
      api.get<{ suppliers: any[] }>('/suppliers'),
      api.get<{ materials: any[] }>('/materials'),
      api.get<{ products: any[] }>('/products'),
      api.get<{ orders: any[] }>('/orders'),
    ]).then(([s, m, p, o]) => {
      setSuppliers(s.suppliers);
      setMaterials(m.materials);
      setProducts(p.products);
      setOrders(o.orders.filter((ord) => ord.status !== 'CANCELLED'));
    });
  }, []);

  useEffect(() => {
    const preset = searchParams.get('preset');
    if (preset === 'delay') setScenario('SUPPLIER_DELAY');
    if (preset === 'spike') setScenario('DEMAND_SPIKE');
  }, [searchParams]);

  const runSim = async (applyChanges = false, overrides: SimulationOverrides = {}) => {
    try {
      setRunning(true);
      if (!applyChanges) setResult(null);
      const res = await api.post<any>('/simulate', {
        scenario_type: overrides.scenario ?? scenario,
        supplier_id: overrides.supplierId ?? supplierId,
        delay_days: Number(overrides.delayDays ?? delayDays),
        product_id: productId,
        order_id: orderId || null,
        extra_quantity: Number(extraQty),
        hypothetical_crd: hypoCrd,
        material_id: materialId,
        reduction_qty: Number(reductionQty),
        alternative_supplier_id: altSupplierId,
        apply_changes: applyChanges,
        actor_name: identity.name,
        actor_role: identity.role,
      });
      setResult(res);
      setResultTab('orders');
      setShowDelayedOnly(false);
      setActiveView('results');
      if (applyChanges) {
        showToast('Scenario applied permanently to live database & recalculated.', 'success');
        await refreshHeaderStatus();
      } else {
        showToast('Preview completed; operational data is unchanged. The run is recorded in the audit trail.', 'info');
      }
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setRunning(false);
    }
  };

  const handleExportCsv = () => {
    if (!result) return;
    const rows = resultTab === 'orders'
      ? [
          ['Order ID', 'Customer', 'Blocking materials', 'Baseline ship date', 'Projected ship date', 'Ship delta days', 'Risk before', 'Risk after'],
          ...result.impacted_orders.map((order: any) => [
            order.order_id,
            order.customer_name,
            (order.blocking_materials ?? []).map((material: any) => material.material_name).join('; '),
            order.before_ship_date,
            order.after_ship_date,
            order.ship_delta_days,
            order.before_risk,
            order.after_risk,
          ]),
        ]
      : resultTab === 'materials'
        ? [
            ['Material ID', 'Material', 'Unit', 'Net available before', 'Net available after', 'Demand before', 'Demand after', 'Net change'],
            ...materialImpacts.map((material: any) => [
              material.material_id,
              material.material_name,
              material.unit,
              material.before_net,
              material.after_net,
              material.before_demand,
              material.after_demand,
              material.delta_net,
            ]),
          ]
        : [
            ['Shipment ID', 'Material ID', 'Material', 'Supplier before', 'Supplier after', 'Quantity', 'ETA before', 'ETA after', 'Impact'],
            ...shipmentImpacts.map((shipment: any) => [
              shipment.shipment_id,
              shipment.material_id,
              shipment.material_name,
              shipment.before_supplier_name,
              shipment.after_supplier_name,
              shipment.quantity,
              shipment.before_expected_date,
              shipment.after_expected_date,
              shipment.impact,
            ]),
          ];
    const csv = `\uFEFF${rows.map((row: unknown[]) => row.map(csvCell).join(',')).join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = `stockwise-simulation-${result.audit_id}-${resultTab}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  };

  const handleSaveScenario = () => {
    try {
      localStorage.setItem(savedScenarioStorageKey, JSON.stringify({
        version: 1,
        saved_at: new Date().toISOString(),
        inputs: {
          scenario,
          supplierId,
          delayDays,
          productId,
          orderId,
          extraQty,
          hypoCrd,
          materialId,
          reductionQty,
          altSupplierId,
        },
        result,
      }));
      showToast('Scenario and results saved in this browser.', 'success');
    } catch (err) {
      showToast(`Unable to save scenario: ${err instanceof Error ? err.message : 'browser storage is unavailable.'}`, 'error');
    }
  };

  const handleLoadSavedScenario = () => {
    try {
      const savedValue = localStorage.getItem(savedScenarioStorageKey);
      if (!savedValue) {
        showToast('No saved simulator scenario was found in this browser.', 'info');
        return;
      }
      const saved = JSON.parse(savedValue);
      if (
        saved.version !== 1
        || !saved.inputs
        || !saved.result
        || !scenarioOptions.some((option) => option.id === saved.inputs.scenario)
        || typeof saved.inputs.supplierId !== 'string'
        || typeof saved.inputs.delayDays !== 'number'
        || typeof saved.inputs.productId !== 'string'
        || typeof saved.inputs.orderId !== 'string'
        || typeof saved.inputs.extraQty !== 'number'
        || typeof saved.inputs.hypoCrd !== 'string'
        || typeof saved.inputs.materialId !== 'string'
        || typeof saved.inputs.reductionQty !== 'number'
        || typeof saved.inputs.altSupplierId !== 'string'
      ) {
        throw new Error('The saved scenario data is invalid.');
      }

      setScenario(saved.inputs.scenario);
      setSupplierId(saved.inputs.supplierId);
      setDelayDays(saved.inputs.delayDays);
      setProductId(saved.inputs.productId);
      setOrderId(saved.inputs.orderId);
      setExtraQty(saved.inputs.extraQty);
      setHypoCrd(saved.inputs.hypoCrd);
      setMaterialId(saved.inputs.materialId);
      setReductionQty(saved.inputs.reductionQty);
      setAltSupplierId(saved.inputs.altSupplierId);
      setResult(saved.result);
      setResultTab('orders');
      setShowDelayedOnly(false);
      setActiveView('results');
      showToast('Saved scenario loaded.', 'success');
    } catch (err) {
      showToast(`Unable to load saved scenario: ${err instanceof Error ? err.message : 'saved data is unavailable.'}`, 'error');
    }
  };

  const beforeOrdersAtRisk = result
    ? result.before_risk_counts.WATCH + result.before_risk_counts.HIGH_RISK
    : 0;
  const afterOrdersAtRisk = result
    ? result.after_risk_counts.WATCH + result.after_risk_counts.HIGH_RISK
    : 0;
  const ordersAtRiskDelta = afterOrdersAtRisk - beforeOrdersAtRisk;
  const highRiskDelta = result
    ? result.after_risk_counts.HIGH_RISK - result.before_risk_counts.HIGH_RISK
    : 0;
  const materialImpacts = result?.material_impacts ?? [];
  const materialShortages = materialImpacts.filter((material: any) => material.after_net < 0);
  const shipmentImpacts = result?.shipment_impacts ?? [];
  const resultScenario = scenarioOptions.find((option) => option.id === result?.scenario_type);
  const supplierName = suppliers.find((supplier) => supplier.id === supplierId)?.name ?? supplierId;
  const impactedOrders = result?.impacted_orders ?? [];
  const visibleOrders = [...impactedOrders]
    .filter((order: any) => !showDelayedOnly || order.ship_delta_days > 0)
    .sort((left: any, right: any) => {
      const leftDate = resultDateValue(left.after_ship_date);
      const rightDate = resultDateValue(right.after_ship_date);
      if (!Number.isFinite(leftDate)) return Number.isFinite(rightDate) ? 1 : 0;
      if (!Number.isFinite(rightDate)) return -1;
      return dateSort === 'earliest' ? leftDate - rightDate : rightDate - leftDate;
    });
  const visibleShipments = [...shipmentImpacts]
    .filter((shipment: any) => (
      !showDelayedOnly
      || shipment.impact === 'DELAYED'
      || shipment.after_delay_days > shipment.before_delay_days
    ))
    .sort((left: any, right: any) => {
      const leftDate = resultDateValue(left.after_expected_date);
      const rightDate = resultDateValue(right.after_expected_date);
      if (!Number.isFinite(leftDate)) return Number.isFinite(rightDate) ? 1 : 0;
      if (!Number.isFinite(rightDate)) return -1;
      return dateSort === 'earliest' ? leftDate - rightDate : rightDate - leftDate;
    });
  const canApplyScenario = result
    && ['SUPPLIER_DELAY', 'STOCK_REDUCTION', 'SUPPLIER_FAILURE'].includes(result.scenario_type)
    && !result.applied_to_live_db;
  const reducedDelayDays = Math.max(1, Number(delayDays) - 3);
  const delayReduction = Number(delayDays) - reducedDelayDays;
  return (
    <div className="space-y-6">
      {result && activeView === 'results' ? (
        <div className="space-y-6">
          <div className="sw-card p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <button
                  type="button"
                  onClick={() => setActiveView('setup')}
                  className="mb-3 inline-flex items-center gap-1.5 text-xs font-semibold text-teal-400 hover:text-teal-300"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Back to Scenario Setup
                </button>
                <h1 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
                  Simulation Results: {resultScenario?.label ?? result.scenario_type}
                  {['SUPPLIER_DELAY', 'SUPPLIER_FAILURE'].includes(result.scenario_type) && ` (${supplierId})`}
                </h1>
                <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
                  {result.scenario_summary}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
                  <span className={`rounded-full px-2.5 py-1 font-semibold ${result.applied_to_live_db ? 'bg-amber-500/15 text-amber-300' : 'bg-cyan-500/15 text-cyan-300'}`}>
                    {result.applied_to_live_db
                      ? 'Live change applied'
                      : `Sandbox Preview · Logged to Audit Trail${result.audit_id != null ? ` (#${result.audit_id})` : ''}`}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveView('setup')}
                  className="sw-elevated inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  Edit Parameters
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="sw-elevated inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  <Download className="h-4 w-4" /> Export CSV
                </button>
                <button
                  type="button"
                  onClick={handleSaveScenario}
                  className="sw-elevated inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  <Save className="h-4 w-4" /> Save Scenario
                </button>
                {canApplyScenario && (
                  <button
                    type="button"
                    onClick={() => runSim(true)}
                    disabled={running}
                    className="inline-flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-4 w-4" /> {running ? 'Applying...' : 'Apply to live data'}
                  </button>
                )}
              </div>
            </div>
            {canApplyScenario && (
              <p className="mt-4 flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                Applying is permanent and changes live operational data. Preview results do not change inventory, orders, suppliers, or shipments.
              </p>
            )}
            {!result.applied_to_live_db && (
              <p className="mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" />
                Sandbox only: this preview does not modify live inventory, orders, suppliers, or inbound shipments.
              </p>
            )}
          </div>

          <div className="flex items-start gap-2 rounded-xl border border-cyan-500/25 bg-cyan-500/5 px-4 py-3 text-xs" style={{ color: 'var(--text-primary)' }}>
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" />
            <p>
              <span className="font-semibold">Tested assumption: </span>
              {result.scenario_type === 'SUPPLIER_DELAY'
                ? `+${delayDays} day${delayDays === 1 ? '' : 's'} added to active inbound shipments from ${supplierId} — ${supplierName} (${shipmentImpacts.length} shipment${shipmentImpacts.length === 1 ? '' : 's'} affected).`
                : result.scenario_summary}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="sw-card p-4">
              <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>At-risk customer orders</p>
              <p className="mt-2 text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{afterOrdersAtRisk}</p>
              <p className={`mt-1 text-xs font-semibold ${ordersAtRiskDelta > 0 ? 'text-rose-400' : ordersAtRiskDelta < 0 ? 'text-emerald-400' : ''}`} style={ordersAtRiskDelta === 0 ? { color: 'var(--text-secondary)' } : undefined}>
                {ordersAtRiskDelta > 0 ? '+' : ''}{ordersAtRiskDelta} vs baseline ({beforeOrdersAtRisk})
              </p>
            </div>
            <div className="sw-card p-4">
              <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>High-risk orders</p>
              <p className="mt-2 text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{result.after_risk_counts.HIGH_RISK}</p>
              <p className={`mt-1 text-xs font-semibold ${highRiskDelta > 0 ? 'text-rose-400' : highRiskDelta < 0 ? 'text-emerald-400' : ''}`} style={highRiskDelta === 0 ? { color: 'var(--text-secondary)' } : undefined}>
                {highRiskDelta > 0 ? '+' : ''}{highRiskDelta} vs baseline ({result.before_risk_counts.HIGH_RISK})
              </p>
            </div>
            <div className="sw-card p-4">
              <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>Material impacts</p>
              <p className="mt-2 text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{materialImpacts.length}</p>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{materialShortages.length} with negative net availability</p>
            </div>
            <div className="sw-card p-4">
              <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>Affected inbound shipments</p>
              <p className="mt-2 text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{shipmentImpacts.length}</p>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {shipmentImpacts.filter((shipment: any) => shipment.blocked).length} blocked in this scenario
              </p>
            </div>
          </div>

          <div className="sw-card overflow-hidden">
            <div className="flex flex-wrap gap-1 border-b px-4 pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
              {[
                { id: 'orders' as const, label: 'Affected Customer Orders', count: impactedOrders.length },
                { id: 'materials' as const, label: 'Material Impacts', count: materialImpacts.length },
                { id: 'shipments' as const, label: 'Inbound Shipments', count: shipmentImpacts.length },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={resultTab === tab.id}
                  onClick={() => setResultTab(tab.id)}
                  className={`rounded-t-lg border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
                    resultTab === tab.id ? 'border-teal-400 text-teal-300' : 'border-transparent'
                  }`}
                  style={resultTab === tab.id ? undefined : { color: 'var(--text-secondary)' }}
                >
                  {tab.label} <span className="ml-1 opacity-70">({tab.count})</span>
                </button>
              ))}
            </div>

            {resultTab !== 'materials' && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  <input
                    type="checkbox"
                    checked={showDelayedOnly}
                    onChange={(event) => setShowDelayedOnly(event.target.checked)}
                    className="h-4 w-4 accent-rose-500"
                  />
                  Show Delayed Only
                </label>
                <select
                  aria-label="Sort delivery dates"
                  value={dateSort}
                  onChange={(event) => setDateSort(event.target.value as 'earliest' | 'latest')}
                  className="sw-input rounded-lg px-3 py-2 text-xs"
                >
                  <option value="earliest">Earliest Delivery Date</option>
                  <option value="latest">Latest Delivery Date</option>
                </select>
              </div>
            )}

            {resultTab === 'orders' && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] border-collapse text-left text-xs">
                  <thead style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                    <tr>
                      {['Order / Customer', 'Blocking material', 'Baseline ship date', 'Projected ship date', 'Impact', 'Risk'].map((heading) => (
                        <th key={heading} className="border px-3 py-2.5 font-semibold uppercase tracking-wide" style={tableGridCellStyle}>{heading}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleOrders.map((order: any) => {
                      const blockers = order.blocking_materials ?? [];
                      const shortageDelta = order.after_shortage_units - order.before_shortage_units;
                      const impactParts = [];
                      if (order.ship_delta_days) {
                        impactParts.push(`${Math.abs(order.ship_delta_days)}d ${order.ship_delta_days > 0 ? 'later' : 'earlier'}`);
                      }
                      if (shortageDelta > 0) impactParts.push(`${shortageDelta} more units short`);
                      if (order.before_risk !== order.after_risk) impactParts.push(`Risk ${order.before_risk} → ${order.after_risk}`);
                      return (
                        <tr key={order.order_id} className="align-top hover:bg-slate-500/5">
                          <td className="border px-3 py-3" style={tableGridCellStyle}>
                            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{order.order_id}</span>
                            <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>{order.customer_name}</p>
                          </td>
                          <td className="border px-3 py-3" style={tableGridCellStyle}>
                            {blockers.length > 0 ? blockers.map((material: any) => (
                              <p key={material.material_id} className="font-medium" style={{ color: 'var(--text-primary)' }}>
                                {material.material_name} <span style={{ color: 'var(--text-secondary)' }}>({material.material_id})</span>
                              </p>
                            )) : <span style={{ color: 'var(--text-muted)' }}>No blocking material reported</span>}
                          </td>
                          <td className="border px-3 py-3 tabular-nums" style={tableGridCellStyle}>{formatResultDate(order.before_ship_date)}</td>
                          <td className="border px-3 py-3 font-semibold tabular-nums" style={tableGridCellStyle}>{formatResultDate(order.after_ship_date)}</td>
                          <td className="border px-3 py-3" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                            {impactParts.length ? impactParts.join(' · ') : `Shortage ${order.before_shortage_units} → ${order.after_shortage_units}`}
                          </td>
                          <td className="border px-3 py-3" style={tableGridCellStyle}>
                            <div className="flex items-center gap-1.5">
                              <StatusBadge value={order.before_risk} />
                              <ArrowRight className="h-3 w-3 shrink-0" style={{ color: 'var(--text-muted)' }} />
                              <StatusBadge value={order.after_risk} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {visibleOrders.length === 0 && (
                      <tr><td colSpan={6} className="px-4 py-10 text-center" style={{ color: 'var(--text-secondary)' }}>
                        {showDelayedOnly ? 'No delayed customer orders match this filter.' : 'No customer orders were affected by this scenario.'}
                      </td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {resultTab === 'materials' && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[650px] border-collapse text-left text-xs">
                  <thead style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                    <tr>
                      {['Material', 'Unit', 'Net available before', 'Net available after', 'Demand before', 'Demand after', 'Change'].map((heading) => (
                        <th key={heading} className="border px-3 py-2.5 font-semibold uppercase tracking-wide" style={tableGridCellStyle}>{heading}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {materialImpacts.map((material: any) => (
                      <tr key={material.material_id} className="hover:bg-slate-500/5">
                        <td className="border px-3 py-3" style={tableGridCellStyle}>
                          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{material.material_name}</span>
                          <span className="ml-1" style={{ color: 'var(--text-secondary)' }}>({material.material_id})</span>
                        </td>
                        <td className="border px-3 py-3" style={tableGridCellStyle}>{material.unit}</td>
                        <td className="border px-3 py-3 tabular-nums" style={tableGridCellStyle}>{material.before_net}</td>
                        <td className="border px-3 py-3 tabular-nums font-semibold" style={tableGridCellStyle}>{material.after_net}</td>
                        <td className="border px-3 py-3 tabular-nums" style={tableGridCellStyle}>{material.before_demand}</td>
                        <td className="border px-3 py-3 tabular-nums" style={tableGridCellStyle}>{material.after_demand}</td>
                        <td className={`border px-3 py-3 tabular-nums font-semibold ${material.delta_net < 0 ? 'text-rose-400' : material.delta_net > 0 ? 'text-emerald-400' : ''}`} style={tableGridCellStyle}>
                          {material.delta_net > 0 ? `+${material.delta_net}` : material.delta_net}
                        </td>
                      </tr>
                    ))}
                    {materialImpacts.length === 0 && (
                      <tr><td colSpan={7} className="px-4 py-10 text-center" style={{ color: 'var(--text-secondary)' }}>No material availability changes were detected.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {resultTab === 'shipments' && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[850px] border-collapse text-left text-xs">
                  <caption className="px-3 py-2 text-left text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                    These are inbound shipment records; the simulator does not directly link them to purchase orders.
                  </caption>
                  <thead style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                    <tr>
                      {['Shipment / Material', 'Supplier', 'ETA before → after', 'Quantity', 'Scenario impact'].map((heading) => (
                        <th key={heading} className="border px-3 py-2.5 font-semibold uppercase tracking-wide" style={tableGridCellStyle}>{heading}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleShipments.map((shipment: any) => (
                      <tr key={shipment.shipment_id} className="hover:bg-slate-500/5">
                        <td className="border px-3 py-3" style={tableGridCellStyle}>
                          <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{shipment.shipment_id}</span>
                          <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>{shipment.material_name} ({shipment.material_id})</p>
                        </td>
                        <td className="border px-3 py-3" style={tableGridCellStyle}>
                          {shipment.before_supplier_name && shipment.before_supplier_id !== shipment.after_supplier_id
                            ? `${shipment.before_supplier_name} → ${shipment.after_supplier_name}`
                            : shipment.after_supplier_name}
                        </td>
                        <td className="border px-3 py-3 tabular-nums" style={tableGridCellStyle}>
                          {formatResultDate(shipment.before_expected_date)} → <span className="font-semibold">{formatResultDate(shipment.after_expected_date)}</span>
                        </td>
                        <td className="border px-3 py-3 tabular-nums" style={tableGridCellStyle}>{shipment.quantity} {shipment.unit}</td>
                        <td className="border px-3 py-3" style={tableGridCellStyle}>
                          <span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${shipment.blocked ? 'bg-rose-500/15 text-rose-300' : 'bg-amber-500/15 text-amber-300'}`}>
                            {shipment.blocked ? 'Blocked' : shipment.impact}
                          </span>
                        </td>
                      </tr>
                    ))}
                    {visibleShipments.length === 0 && (
                      <tr><td colSpan={5} className="px-4 py-10 text-center" style={{ color: 'var(--text-secondary)' }}>
                        {showDelayedOnly ? 'No delayed inbound shipments match this filter.' : 'No inbound shipments changed in this scenario.'}
                      </td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="sw-card p-5">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-cyan-500/10 text-cyan-300">
                <Sparkles className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Suggested Mitigations</h2>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{result.ai_explanation}</p>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Test a response scenario to see whether the affected orders or shipment dates recover. These actions create previews only.
                </p>
                <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {result.scenario_type !== 'ALTERNATIVE_SUPPLIER' && (
                    <div className="rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
                      <p className="text-xs font-semibold text-cyan-300">Try a supplier switch</p>
                      <p className="mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                        Preview rerouting the constrained material through another supplier. The alternative supplier and material can be adjusted before previewing.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setScenario('ALTERNATIVE_SUPPLIER');
                          setResult(null);
                          setActiveView('setup');
                        }}
                        className="mt-3 inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        Test Switch Supplier <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  {result.scenario_type === 'SUPPLIER_DELAY' && (
                    <div className="rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
                      <p className="text-xs font-semibold text-amber-300">Test a shorter delay</p>
                      <p className="mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                        Preview {delayReduction} fewer delay day{delayReduction === 1 ? '' : 's'} for {supplierId} — {supplierName}.
                      </p>
                      <button
                        type="button"
                        disabled={running || delayReduction === 0}
                        onClick={() => {
                          setScenario('SUPPLIER_DELAY');
                          setDelayDays(reducedDelayDays);
                          void runSim(false, { scenario: 'SUPPLIER_DELAY', supplierId, delayDays: reducedDelayDays });
                        }}
                        className="mt-3 inline-flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200 disabled:opacity-50"
                      >
                        Test -{delayReduction} Day Delay <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
                {result.recommended_actions.length > 0 ? (
                  <ul className="mt-4 space-y-2">
                    {result.recommended_actions.map((action: string) => (
                      <li key={action} className="flex items-start gap-2 rounded-lg border p-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                        <Truck className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" /> {action}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 text-xs" style={{ color: 'var(--text-secondary)' }}>No mitigation recommendations were returned for this scenario.</p>
                )}
                <p className="mt-3 text-[11px]" style={{ color: 'var(--text-muted)' }}>Recommendations are informational; they have not been executed.</p>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
      <PageHeader
        title="What-If Supply Chain Simulator"
        subtitle="Test supply chain disruptions and demand spikes in a safe sandbox—no live inventory, orders, or supplier records are altered."
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={handleLoadSavedScenario} className="sw-elevated inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold">
              Load Saved Scenario
            </button>
            {result && (
              <>
                <button onClick={() => setActiveView('results')} className="sw-elevated inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold">
                  View last results
                </button>
                <button onClick={() => { setResult(null); setActiveView('setup'); }} className="sw-elevated inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold">
                  <RotateCcw className="h-3.5 w-3.5" /> Reset
                </button>
              </>
            )}
          </div>
        )}
      />

      <div className="flex flex-wrap items-center gap-2" aria-label="Simulation steps">
        {['1. Choose a scenario', '2. Set test values', '3. Preview impact'].map((step, index) => (
          <React.Fragment key={step}>
            {index > 0 && <ArrowRight className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />}
            <span className="rounded-full border px-3 py-1.5 text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              {step}
            </span>
          </React.Fragment>
        ))}
      </div>

      <div className="sw-card p-5">
        <div>
          <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Choose a scenario</h2>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>Select a scenario to see which assumptions you can change.</p>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
          {scenarioOptions.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={scenario === t.id}
              disabled={running}
              onClick={() => {
                setScenario(t.id);
                setResult(null);
              }}
              className={`rounded-xl border p-3 text-left transition disabled:opacity-60 ${
                scenario === t.id ? 'border-teal-500/50 bg-teal-500/10' : 'sw-elevated hover:border-teal-500/30'
              }`}
            >
              <span className="block text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>{t.label}</span>
              <span className="mt-1 block text-[11px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{t.description}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="sw-card p-5">
        <div>
          <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Scenario settings</h3>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{currentScenario.description}</p>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {scenario === 'SUPPLIER_DELAY' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-semibold">Supplier</label>
                <select value={supplierId} disabled={running} onChange={(e) => { setSupplierId(e.target.value); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm">
                  {suppliers.map((s) => <option key={s.id} value={s.id}>{s.id} — {s.name}</option>)}
                </select>
                <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>Affects incoming shipments from this supplier.</p>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Additional Delay (Days)</label>
                <input type="number" min={1} max={30} value={delayDays} disabled={running} onChange={(e) => { setDelayDays(Number(e.target.value)); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm" />
                <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>Days to add to each affected shipment’s ETA.</p>
              </div>
            </>
          )}

          {scenario === 'DEMAND_SPIKE' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-semibold">Target Existing Order (Optional)</label>
                <select value={orderId} disabled={running} onChange={(e) => { setOrderId(e.target.value); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm">
                  <option value="">Create Hypothetical Rush Order</option>
                  {orders.slice(0, 15).map((o) => <option key={o.id} value={o.id}>{o.id} — {o.customer_name} ({o.quantity}x {o.product_id})</option>)}
                </select>
                <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>Choose an order to increase its quantity, or leave blank to create a simulated rush order.</p>
              </div>
              {!orderId && (
                <div>
                  <label className="mb-1 block text-xs font-semibold">Product</label>
                  <select value={productId} disabled={running} onChange={(e) => { setProductId(e.target.value); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm">
                    {products.map((p) => <option key={p.id} value={p.id}>{p.id} — {p.name}</option>)}
                  </select>
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-semibold">Extra / Rush Quantity</label>
                <input type="number" min={1} value={extraQty} disabled={running} onChange={(e) => { setExtraQty(Number(e.target.value)); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm" />
                <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>Units to add to the selected order or hypothetical rush order.</p>
              </div>
              {!orderId && (
                <div>
                  <label className="mb-1 block text-xs font-semibold">Hypothetical Rush CRD</label>
                  <input type="date" value={hypoCrd} disabled={running} onChange={(e) => { setHypoCrd(e.target.value); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm" />
                  <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>Requested delivery date for the simulated rush order.</p>
                </div>
              )}
            </>
          )}

          {scenario === 'STOCK_REDUCTION' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-semibold">Raw Material</label>
                <select value={materialId} disabled={running} onChange={(e) => { setMaterialId(e.target.value); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm">
                  {materials.map((m) => <option key={m.id} value={m.id}>{m.id} — {m.name} ({m.on_hand} {m.unit})</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Stock Reduction Qty</label>
                <input type="number" min={1} value={reductionQty} disabled={running} onChange={(e) => { setReductionQty(Number(e.target.value)); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm" />
                <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>Simulated loss is capped at the material’s current on-hand stock.</p>
              </div>
            </>
          )}

          {scenario === 'SUPPLIER_FAILURE' && (
            <div>
              <label className="mb-1 block text-xs font-semibold">Supplier Experiencing Outage</label>
            <select value={supplierId} disabled={running} onChange={(e) => { setSupplierId(e.target.value); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm">
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.id} — {s.name}</option>)}
              </select>
                <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>The preview treats this supplier as unavailable and blocks its in-transit deliveries.</p>
            </div>
          )}

          {scenario === 'ALTERNATIVE_SUPPLIER' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-semibold">Constrained Material</label>
                <select value={materialId} disabled={running} onChange={(e) => { setMaterialId(e.target.value); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm">
                  {materials.map((m) => <option key={m.id} value={m.id}>{m.id} — {m.name}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Alternative Supplier</label>
                <select value={altSupplierId} disabled={running} onChange={(e) => { setAltSupplierId(e.target.value); setResult(null); }} className="sw-input w-full rounded-xl px-3 py-2 text-sm">
                  {suppliers.map((s) => <option key={s.id} value={s.id}>{s.id} — {s.name} ({s.lead_time_days}d lead, {s.reliability_pct}%)</option>)}
                </select>
                <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>Preview only: this does not change the supplier or create a purchase order.</p>
              </div>
            </>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            onClick={() => runSim(false)}
            disabled={running}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-500 to-cyan-500 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-cyan-500/20"
          >
            <Play className="h-4 w-4" /> {running ? 'Preparing preview...' : 'Preview Risk Impact'}
          </button>
        </div>
        <p className="mt-3 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          Preview is read-only for inventory, orders, suppliers, and shipments. Demand increase and supplier switch scenarios are preview-only.
        </p>
      </div>

        </>
      )}
    </div>
  );
};
