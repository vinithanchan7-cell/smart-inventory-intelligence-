import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock3,
  PackageCheck,
  ShieldCheck,
  Sparkles,
  Truck,
} from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { Modal, StatusBadge } from './UI';

type CoPlanningWorkspaceProps = {
  orderId: string | null;
  onClose: () => void;
};

type CoPlanningContext = {
  detail: any;
  materials: any[];
  suppliers: any[];
  recommendations: any[];
  feedHealth: any;
};

type EvidenceKey = 'material' | 'supplier' | 'allocation' | 'order' | 'delivery';

const formatDate = (value: string | null | undefined) => {
  if (!value) return 'TBD';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

const recommendedProposal = (context: CoPlanningContext, materialId: string) => {
  const allocation = context.detail.allocations.find((item: any) => item.material_id === materialId);
  const recommendation = context.recommendations.find((item: any) => item.material_id === materialId);
  const material = context.materials.find((item: any) => item.id === materialId);
  const quantity = recommendation
    ? Math.ceil(Number(recommendation.recommended_qty))
    : Math.ceil(Math.max(Number(allocation?.shortage_qty ?? 0), Number(allocation?.allocated_incoming ?? 0)));
  const supplierId = recommendation?.supplier_id || material?.supplier_id || material?.alternative_supplier_id || '';
  return { allocation, recommendation, material, quantity, supplierId };
};

export const CoPlanningWorkspace: React.FC<CoPlanningWorkspaceProps> = ({ orderId, onClose }) => {
  const { identity, showToast, refreshHeaderStatus } = useApp();
  const navigate = useNavigate();
  const [context, setContext] = useState<CoPlanningContext | null>(null);
  const [loadingContext, setLoadingContext] = useState(false);
  const [materialId, setMaterialId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [quantity, setQuantity] = useState(0);
  const [recommendedQuantity, setRecommendedQuantity] = useState(0);
  const [recommendedSupplierId, setRecommendedSupplierId] = useState('');
  const [simulationActive, setSimulationActive] = useState(false);
  const [simulation, setSimulation] = useState<any>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewRevision, setPreviewRevision] = useState(0);
  const [selectedEvidence, setSelectedEvidence] = useState<EvidenceKey>('material');
  const [submittedPoId, setSubmittedPoId] = useState('');
  const [decisionLoading, setDecisionLoading] = useState(false);
  const simulationLogged = useRef(false);

  useEffect(() => {
    if (!orderId) {
      setContext(null);
      setSimulationActive(false);
      setSimulation(null);
      setSubmittedPoId('');
      simulationLogged.current = false;
      return;
    }

    let active = true;
    setLoadingContext(true);
    setContext(null);
    setSimulationActive(false);
    setSimulation(null);
    setSubmittedPoId('');
    setPreviewError('');
    simulationLogged.current = false;

    Promise.all([
      api.get<any>(`/orders/${orderId}`),
      api.get<{ materials: any[] }>('/materials'),
      api.get<{ suppliers: any[] }>('/suppliers'),
      api.get<{ recommendations: any[] }>('/purchase-orders'),
      api.get<{ feed_health: any }>('/events'),
    ])
      .then(([detail, materialResponse, supplierResponse, poResponse, eventResponse]) => {
        if (!active) return;
        const nextContext: CoPlanningContext = {
          detail,
          materials: materialResponse.materials,
          suppliers: supplierResponse.suppliers,
          recommendations: poResponse.recommendations,
          feedHealth: eventResponse.feed_health,
        };
        const candidates = [...detail.allocations].sort(
          (left: any, right: any) =>
            Number(right.shortage_qty) - Number(left.shortage_qty)
            || Number(right.allocated_incoming) - Number(left.allocated_incoming),
        );
        const firstMaterialId = candidates[0]?.material_id ?? '';
        const proposal = recommendedProposal(nextContext, firstMaterialId);
        setContext(nextContext);
        setMaterialId(firstMaterialId);
        setSupplierId(proposal.supplierId);
        setRecommendedSupplierId(proposal.supplierId);
        setQuantity(proposal.quantity);
        setRecommendedQuantity(proposal.quantity);
      })
      .catch((error: Error) => {
        if (active) showToast(error.message, 'error');
      })
      .finally(() => {
        if (active) setLoadingContext(false);
      });

    return () => {
      active = false;
    };
  }, [orderId]);

  const material = context?.materials.find((item) => item.id === materialId);
  const allocation = context?.detail.allocations.find((item: any) => item.material_id === materialId);
  const recommendation = context?.recommendations.find((item) => item.material_id === materialId);
  const eligibleSuppliers = useMemo(() => {
    if (!context || !material) return [];
    const configuredIds = new Set([material.supplier_id, material.alternative_supplier_id].filter(Boolean));
    return context.suppliers.filter(
      (supplier) => configuredIds.has(supplier.id) && supplier.status !== 'UNAVAILABLE',
    );
  }, [context, material]);
  const selectedSupplier = context?.suppliers.find((item) => item.id === supplierId);
  const feed = context?.feedHealth;
  const feedHealthy = feed?.status === 'HEALTHY' && Boolean(feed?.last_successful_update);
  const freshnessText = feed?.last_successful_update
    ? `${feed.minutes_since_update ?? 0} minute${feed.minutes_since_update === 1 ? '' : 's'} since last successful event`
    : 'Last successful event time is unavailable';
  const isModified = quantity !== recommendedQuantity || supplierId !== recommendedSupplierId;
  const maxQuantity = Math.max(500, Math.ceil(recommendedQuantity / 100) * 100);
  const proposalCost = quantity * Number(material?.unit_cost ?? 0);

  useEffect(() => {
    if (!orderId || !context || !simulationActive || !materialId || !supplierId) return;
    let active = true;
    const recordSimulation = !simulationLogged.current;

    const timer = window.setTimeout(async () => {
      setLoadingPreview(true);
      setPreviewError('');
      setSimulation(null);
      try {
        const result = await api.post<any>('/agent/coplan/preview', {
          order_id: orderId,
          material_id: materialId,
          supplier_id: supplierId,
          quantity,
          record_simulation: recordSimulation,
          actor_name: identity.name,
          actor_role: identity.role,
        });
        if (active) {
          setSimulation(result);
          if (recordSimulation && result.audit_id != null) simulationLogged.current = true;
        }
      } catch (error) {
        if (active) {
          const errorMessage = error instanceof Error ? error.message : '';
          const message = errorMessage === 'Not Found'
            ? 'The running backend is missing the co-planning preview API. Restart it with the current project code, then retry.'
            : errorMessage || 'Unable to calculate this preview.';
          setPreviewError(message);
          showToast(message, 'error');
        }
      } finally {
        if (active) setLoadingPreview(false);
      }
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [orderId, context, simulationActive, materialId, supplierId, quantity, identity, showToast, previewRevision]);

  const handleMaterialChange = (nextMaterialId: string) => {
    if (!context) return;
    const proposal = recommendedProposal(context, nextMaterialId);
    setMaterialId(nextMaterialId);
    setSupplierId(proposal.supplierId);
    setRecommendedSupplierId(proposal.supplierId);
    setQuantity(proposal.quantity);
    setRecommendedQuantity(proposal.quantity);
    setSimulation(null);
    setSimulationActive(false);
    setPreviewError('');
    simulationLogged.current = false;
  };

  const handleSubmitProposal = async () => {
    if (!context || !material || !selectedSupplier || !simulation || quantity <= 0) return;
    if (!feedHealthy) {
      showToast('Proposal paused: restore a healthy telemetry feed before submitting.', 'error');
      return;
    }

    setDecisionLoading(true);
    try {
      if (isModified) {
        await api.post('/agent/coplan/decision', {
          order_id: orderId,
          decision: 'MODIFIED',
          details: `quantity=${quantity} ${material.unit}; supplier=${supplierId}`,
          actor_name: identity.name,
          actor_role: identity.role,
        });
      }
      const affectedOrderIds = [
        ...new Set([
          orderId,
          ...simulation.changed_orders.map((item: any) => item.order_id),
        ]),
      ];
      const created = await api.post<{ id: string }>('/purchase-orders', {
        material_id: material.id,
        supplier_id: supplierId,
        ordered_qty: quantity,
        expected_arrival: simulation.expected_arrival,
        status: 'PENDING_APPROVAL',
        affected_orders: affectedOrderIds,
        explanation: `AI Co-Planning proposal for ${orderId}; simulation audit #${simulation.audit_id ?? 'unlogged'}. Awaiting human procurement approval.`,
        actor_name: identity.name,
        actor_role: identity.role,
      });
      setSubmittedPoId(created.id);
      showToast(`${created.id} sent to the Purchase Order Approval Queue.`, 'success');
      await refreshHeaderStatus();
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to submit the proposal.', 'error');
    } finally {
      setDecisionLoading(false);
    }
  };

  const handleRejectProposal = async () => {
    if (!orderId || !simulation) return;
    setDecisionLoading(true);
    try {
      if (isModified && material) {
        await api.post('/agent/coplan/decision', {
          order_id: orderId,
          decision: 'MODIFIED',
          details: `quantity=${quantity} ${material.unit}; supplier=${supplierId}`,
          actor_name: identity.name,
          actor_role: identity.role,
        });
      }
      await api.post('/agent/coplan/decision', {
        order_id: orderId,
        decision: 'REJECTED',
        details: `material=${materialId}; quantity=${quantity}; supplier=${supplierId}`,
        actor_name: identity.name,
        actor_role: identity.role,
      });
      showToast('Proposal rejected. No purchase order or live inventory change was made.', 'info');
      onClose();
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to record the decision.', 'error');
    } finally {
      setDecisionLoading(false);
    }
  };

  const chain = [
    { key: 'material' as const, label: 'Material', value: material?.id ?? '—', icon: PackageCheck },
    { key: 'supplier' as const, label: 'Supplier', value: selectedSupplier?.name ?? 'Unassigned', icon: Truck },
    { key: 'allocation' as const, label: 'Allocation', value: `${allocation?.shortage_qty ?? 0} ${material?.unit ?? ''} short`, icon: ShieldCheck },
    { key: 'order' as const, label: 'Customer order', value: orderId ?? '—', icon: Sparkles },
    { key: 'delivery' as const, label: 'CRD outcome', value: formatDate(context?.detail.order.crd), icon: Clock3 },
  ];

  const evidence = (() => {
    if (!context || !material || !allocation) return null;
    switch (selectedEvidence) {
      case 'material':
        return [
          ['On hand', `${material.on_hand} ${material.unit}`],
          ['Incoming', `${material.incoming} ${material.unit}`],
          ['Allocated', `${material.allocated} ${material.unit}`],
          ['Net availability', `${material.net_availability} ${material.unit}`],
          ['Safety stock', `${material.safety_stock} ${material.unit}`],
        ];
      case 'supplier':
        return [
          ['Supplier', selectedSupplier?.name ?? 'Unassigned'],
          ['Status', selectedSupplier?.status ?? 'Unknown'],
          ['Lead time', selectedSupplier ? `${selectedSupplier.lead_time_days} days` : 'Unknown'],
          ['Delivery reliability', selectedSupplier?.reliability_pct == null ? 'No history' : `${selectedSupplier.reliability_pct}%`],
          ['Arrival estimate', simulation?.expected_arrival ? formatDate(simulation.expected_arrival) : 'Run simulation to calculate'],
        ];
      case 'allocation':
        return [
          ['Required', `${allocation.required_qty} ${allocation.unit}`],
          ['Allocated', `${allocation.allocated_qty} ${allocation.unit}`],
          ['From on hand', `${allocation.allocated_on_hand} ${allocation.unit}`],
          ['From incoming', `${allocation.allocated_incoming} ${allocation.unit}`],
          ['Shortage', `${allocation.shortage_qty} ${allocation.unit}`],
        ];
      case 'order':
        return [
          ['Customer', context.detail.order.customer_name],
          ['Product', context.detail.order.product_name],
          ['Priority', context.detail.order.priority_label],
          ['CRD', formatDate(context.detail.order.crd)],
        ];
      case 'delivery':
        return [
          ['Current projected ship', formatDate(context.detail.order.projected_ship_date)],
          ['Current material ready', formatDate(context.detail.order.material_availability_date)],
          ['Customer request date', formatDate(context.detail.order.crd)],
          ['Current risk', context.detail.order.risk_level.replace(/_/g, ' ')],
          ['Current delay', `${context.detail.order.delay_days} days`],
        ];
    }
  })();

  return (
    <Modal
      open={Boolean(orderId)}
      onClose={onClose}
      title={orderId ? `AI Co-Planning · ${orderId}` : 'AI Co-Planning'}
      maxWidth="max-w-6xl"
    >
      {loadingContext ? (
        <div role="status" className="py-16 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
          Loading live order, material, supplier, and feed evidence...
        </div>
      ) : !context ? (
        <div role="alert" className="py-8 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
          Planning evidence is unavailable for this order.
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}>
            <div>
              <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                {context.detail.order.product_name} · {context.detail.order.customer_name}
              </p>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                Order {orderId} · CRD {formatDate(context.detail.order.crd)} · Projected ship {formatDate(context.detail.order.projected_ship_date)}
              </p>
              <p className="mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>{context.detail.order.risk_reason}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge value={context.detail.order.risk_level} />
              <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[10px] font-bold text-cyan-700 dark:text-cyan-300">
                PREVIEW ONLY · NO LIVE CHANGES
              </span>
            </div>
          </div>

          {!feedHealthy && (
            <div role="status" className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs" style={{ color: 'var(--text-primary)' }}>
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
              <div>
                <p className="font-bold text-amber-700 dark:text-amber-300">AI recommendation paused — telemetry is {feed?.status ?? 'unknown'}.</p>
                <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>
                  {freshnessText}. You may inspect a sandbox preview, but sending a proposal to the approval queue is disabled until the feed is healthy.
                </p>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="inline-flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
              <span className={`h-2 w-2 rounded-full ${feedHealthy ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              Data freshness: {freshnessText}
            </span>
            <span style={{ color: 'var(--text-muted)' }}>
              Recommendation confidence: {feedHealthy ? 'Evidence complete' : 'Paused'} · data completeness, not a probability
            </span>
          </div>

          <section aria-label="Order risk dependency chain" className="rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>Why is this order at risk?</h3>
              {context.detail.allocations.length > 1 && (
                <label className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Blocking material
                  <select
                    value={materialId}
                    onChange={(event) => handleMaterialChange(event.target.value)}
                    className="sw-input rounded-lg px-2.5 py-1.5"
                  >
                    {context.detail.allocations.map((item: any) => (
                      <option key={item.material_id} value={item.material_id}>
                        {item.material_id} · shortage {item.shortage_qty} {item.unit}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-stretch">
              {chain.map((node, index) => {
                const Icon = node.icon;
                return (
                  <React.Fragment key={node.key}>
                    <button
                      type="button"
                      aria-pressed={selectedEvidence === node.key}
                      onClick={() => setSelectedEvidence(node.key)}
                      className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg border p-2.5 text-left transition-colors ${
                        selectedEvidence === node.key ? 'border-cyan-500/40 bg-cyan-500/10' : 'hover:bg-slate-500/5'
                      }`}
                      style={selectedEvidence === node.key ? undefined : { borderColor: 'var(--border-subtle)' }}
                    >
                      <Icon className="h-4 w-4 shrink-0 text-cyan-600 dark:text-cyan-300" />
                      <span className="min-w-0">
                        <span className="block text-[10px] font-semibold uppercase" style={{ color: 'var(--text-muted)' }}>{node.label}</span>
                        <span className="block truncate text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>{node.value}</span>
                      </span>
                    </button>
                    {index < chain.length - 1 && (
                      <ArrowRight aria-hidden="true" className="mx-auto h-4 w-4 shrink-0 rotate-90 text-slate-400 sm:my-auto sm:rotate-0" />
                    )}
                  </React.Fragment>
                );
              })}
            </div>
            {evidence && (
              <div className="mt-3 grid gap-2 rounded-lg bg-slate-500/5 p-3 sm:grid-cols-2 lg:grid-cols-5">
                {evidence.map(([label, value]) => (
                  <div key={label}>
                    <p className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>{label}</p>
                    <p className="mt-0.5 text-xs font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>{value}</p>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="sw-elevated rounded-xl p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>AI proposed action</h3>
                  <p className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>Grounded in the existing replenishment recommendation and BOM allocation.</p>
                </div>
                <span className="rounded-full bg-cyan-500/10 px-2 py-1 text-[10px] font-semibold text-cyan-700 dark:text-cyan-300">
                  Proposed future state
                </span>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                <div>
                  <p style={{ color: 'var(--text-muted)' }}>Purchase quantity</p>
                  <p className="mt-1 font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{recommendedQuantity} {material?.unit}</p>
                </div>
                <div>
                  <p style={{ color: 'var(--text-muted)' }}>Supplier</p>
                  <p className="mt-1 font-bold" style={{ color: 'var(--text-primary)' }}>{context.suppliers.find((item) => item.id === recommendedSupplierId)?.name ?? 'Unassigned'}</p>
                </div>
                <div>
                  <p style={{ color: 'var(--text-muted)' }}>Expected arrival</p>
                  <p className="mt-1 font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{formatDate(recommendation?.expected_arrival)}</p>
                </div>
                <div>
                  <p style={{ color: 'var(--text-muted)' }}>Estimated cost</p>
                  <p className="mt-1 font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    ${(recommendedQuantity * Number(material?.unit_cost ?? 0)).toLocaleString()}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSimulationActive(true)}
                disabled={!material || !selectedSupplier || loadingPreview || simulationActive}
                className="mt-4 inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-cyan-700 px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-cyan-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Sparkles aria-hidden="true" className="h-4 w-4" />
                {simulationActive ? 'Simulation active · adjust controls below' : 'Simulate proposal'}
              </button>
            </div>

            <div className="rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
              <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>Current plan</h3>
              <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg bg-slate-500/5 p-3">
                  <p style={{ color: 'var(--text-muted)' }}>Material availability</p>
                  <p className="mt-1 font-bold" style={{ color: 'var(--text-primary)' }}>{formatDate(context.detail.order.material_availability_date)}</p>
                </div>
                <div className="rounded-lg bg-slate-500/5 p-3">
                  <p style={{ color: 'var(--text-muted)' }}>Projected ship</p>
                  <p className="mt-1 font-bold" style={{ color: 'var(--text-primary)' }}>{formatDate(context.detail.order.projected_ship_date)}</p>
                </div>
              </div>
              <p className="mt-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
                This is the live calculated plan. The proposal above is separate and will not change inventory or orders unless approved through the existing workflow.
              </p>
            </div>
          </section>

          {simulationActive && (
            <section aria-label="Simulation controls and result" className="space-y-4 rounded-xl border border-cyan-500/25 bg-cyan-500/5 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Proposal impact preview</h3>
                  <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>StockWise recalculates allocation and CRD risk in a sandbox. Live records remain unchanged.</p>
                </div>
                <span className="rounded-full border border-cyan-500/30 px-2.5 py-1 text-[10px] font-bold text-cyan-700 dark:text-cyan-300">
                  {loadingPreview ? 'Recalculating…' : simulation?.audit_id ? `Preview #${simulation.audit_id}` : 'Preview'}
                </span>
              </div>
              <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(240px,0.65fr)]">
                <label className="block">
                  <span className="flex items-center justify-between text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    <span>Purchase quantity</span>
                    <span className="tabular-nums" style={{ color: 'var(--text-primary)' }}>{quantity} {material?.unit}</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={maxQuantity}
                    step={1}
                    value={Math.min(quantity, maxQuantity)}
                    onChange={(event) => setQuantity(Number(event.target.value))}
                    className="mt-3 w-full accent-cyan-600"
                    aria-label="Purchase quantity"
                  />
                  <span className="mt-1 flex justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    <span>0 {material?.unit}</span>
                    <span>{maxQuantity} {material?.unit}</span>
                  </span>
                </label>
                <label className="block text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  Proposed supplier
                  <select
                    value={supplierId}
                    onChange={(event) => setSupplierId(event.target.value)}
                    className="sw-input mt-2 min-h-10 w-full rounded-lg px-3 py-2 text-xs"
                  >
                    {eligibleSuppliers.map((supplier) => (
                      <option key={supplier.id} value={supplier.id}>
                        {supplier.name} · {supplier.lead_time_days}d lead
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {previewError && (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">
                  <p>{previewError}</p>
                  <button
                    type="button"
                    disabled={loadingPreview}
                    onClick={() => setPreviewRevision((revision) => revision + 1)}
                    className="rounded-md border border-rose-500/30 px-3 py-1.5 font-semibold hover:bg-rose-500/10 disabled:opacity-50"
                  >
                    Retry preview
                  </button>
                </div>
              )}
              {simulation && (
                <>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="sw-card p-3">
                      <p className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>Current availability</p>
                      <p className="mt-1 text-sm font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{simulation.material.net_before} {material?.unit}</p>
                    </div>
                    <div className="sw-card p-3">
                      <p className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>Simulated availability</p>
                      <p className="mt-1 text-sm font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{simulation.material.net_after} {material?.unit}</p>
                    </div>
                    <div className="sw-card p-3">
                      <p className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>Material shortage after</p>
                      <p className="mt-1 text-sm font-bold tabular-nums" style={{ color: simulation.material.shortage_after > 0 ? 'var(--text-danger)' : 'var(--text-success)' }}>
                        {simulation.material.shortage_after} {material?.unit}
                      </p>
                    </div>
                    <div className="sw-card p-3">
                      <p className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>Estimated proposal cost</p>
                      <p className="mt-1 text-sm font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>${proposalCost.toLocaleString()}</p>
                    </div>
                  </div>

                  <div className="grid gap-3 md:grid-cols-2">
                    <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border-subtle)' }}>
                      <p className="text-[10px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>Current plan</p>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span>Ship {formatDate(simulation.baseline.projected_ship_date)}</span>
                        <StatusBadge value={simulation.baseline.risk_level} />
                      </div>
                    </div>
                    <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/5 p-3">
                      <p className="text-[10px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>After simulation</p>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span>Ship {formatDate(simulation.simulated.projected_ship_date)} · ETA {formatDate(simulation.expected_arrival)}</span>
                        <StatusBadge value={simulation.simulated.risk_level} />
                      </div>
                      <p className={`mt-2 text-xs font-bold ${simulation.simulated.crd_protected ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>
                        {simulation.simulated.crd_protected ? 'CRD protected in simulation' : 'CRD remains at risk in simulation'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
                    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {simulation.protected_order_ids.length} order(s) move out of high risk · {simulation.changed_orders.length} order(s) recalculated
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={decisionLoading}
                        onClick={handleRejectProposal}
                        className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-500/20 dark:text-rose-300 disabled:opacity-50"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={decisionLoading || !feedHealthy || quantity <= 0 || loadingPreview || Boolean(previewError)}
                        onClick={handleSubmitProposal}
                        className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white transition-colors hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {decisionLoading ? 'Sending...' : 'Approve & send to PO queue'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </section>
          )}

          {submittedPoId && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
              <div>
                <p className="text-xs font-bold text-emerald-700 dark:text-emerald-300">AI PROPOSAL SENT TO APPROVAL QUEUE</p>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{submittedPoId} is pending procurement approval. No supplier order has been placed.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  navigate('/purchase-orders');
                }}
                className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
              >
                Open approval queue
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};
