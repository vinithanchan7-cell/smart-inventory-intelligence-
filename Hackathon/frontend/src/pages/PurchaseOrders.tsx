import React, { useEffect, useState } from 'react';
import { CheckCircle2, DollarSign, Edit3, FilePlus2, ShieldCheck, XCircle } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { HumanGuardNotice, KpiCard, Modal, PageHeader, StatusBadge } from '../components/UI';

const tableGridCellStyle = {
  borderColor: 'color-mix(in srgb, var(--text-secondary) 45%, transparent)',
};

export const PurchaseOrders: React.FC = () => {
  const { identity, showToast, refreshHeaderStatus } = useApp();
  const [pos, setPos] = useState<any[]>([]);
  const [recs, setRecs] = useState<any[]>([]);
  const [recPage, setRecPage] = useState(1);
  const [poPage, setPoPage] = useState(1);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [editPo, setEditPo] = useState<any>(null);
  const [confirmAction, setConfirmAction] = useState<{ po: any; decision: 'approve' | 'reject' } | null>(null);
  const [rejectReason, setRejectReason] = useState('Deferring order pending cycle count');

  const load = async () => {
    try {
      const [poRes, supRes] = await Promise.all([
        api.get<{ purchase_orders: any[]; recommendations: any[] }>('/purchase-orders'),
        api.get<{ suppliers: any[] }>('/suppliers'),
      ]);
      setPos(poRes.purchase_orders);
      setRecs(poRes.recommendations);
      setSuppliers(supRes.suppliers);
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreateDraftFromRec = async (r: any) => {
    try {
      const res = await api.post<any>('/purchase-orders', {
        material_id: r.material_id,
        supplier_id: r.supplier_id,
        ordered_qty: r.recommended_qty,
        expected_arrival: r.expected_arrival,
        status: 'PENDING_APPROVAL',
        affected_orders: r.affected_orders,
        explanation: r.explanation,
        actor_name: identity.name,
        actor_role: identity.role,
      });
      showToast(`Created ${res.id} in Pending Approval queue.`, 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleSaveEditPo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editPo) return;
    try {
      await api.put(`/purchase-orders/${editPo.id}`, {
        ordered_qty: Number(editPo.ordered_qty),
        supplier_id: editPo.supplier_id,
        expected_arrival: editPo.expected_arrival,
        status: editPo.status,
        actor_name: identity.name,
        actor_role: identity.role,
      });
      setEditPo(null);
      showToast(`Updated ${editPo.id}.`, 'success');
      await load();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleDecision = async () => {
    if (!confirmAction) return;
    try {
      await api.post(`/purchase-orders/${confirmAction.po.id}/${confirmAction.decision}`, {
        actor_name: identity.name,
        actor_role: identity.role,
        confirmed: true,
        reason: confirmAction.decision === 'reject' ? rejectReason : undefined,
      });
      showToast(
        confirmAction.decision === 'approve'
          ? `Approved ${confirmAction.po.id} (recorded in audit trail; no external email sent).`
          : `Rejected ${confirmAction.po.id}.`,
        confirmAction.decision === 'approve' ? 'success' : 'info'
      );
      setConfirmAction(null);
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const pageSize = 10;
  const recTotalPages = Math.max(1, Math.ceil(recs.length / pageSize));
  const currentRecPage = Math.min(recPage, recTotalPages);
  const pagedRecs = recs.slice((currentRecPage - 1) * pageSize, currentRecPage * pageSize);
  const recStart = recs.length ? (currentRecPage - 1) * pageSize + 1 : 0;
  const recEnd = Math.min(currentRecPage * pageSize, recs.length);
  const poTotalPages = Math.max(1, Math.ceil(pos.length / pageSize));
  const currentPoPage = Math.min(poPage, poTotalPages);
  const pagedPos = pos.slice((currentPoPage - 1) * pageSize, currentPoPage * pageSize);
  const poStart = pos.length ? (currentPoPage - 1) * pageSize + 1 : 0;
  const poEnd = Math.min(currentPoPage * pageSize, pos.length);
  const pendingApprovalCount = pos.filter((po) => po.status === 'PENDING_APPROVAL').length;
  const estimatedRecommendationSpend = recs.reduce(
    (total, recommendation) => total + (Number(recommendation.estimated_total_cost) || 0),
    0,
  );
  const purchaseOrderValue = pos.reduce(
    (total, purchaseOrder) => total + (Number(purchaseOrder.total_cost) || 0),
    0,
  );
  const formatCurrency = (amount: number) =>
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    }).format(amount);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Purchase Orders & Human Approval Workflow"
        subtitle="Replenishment engine recommendations, editable PO drafts, and explicit human-in-the-loop sign-off"
      />

      <HumanGuardNotice />

      <section aria-label="Purchase order overview" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Replenishment Recommendations"
          value={recs.length}
          sublabel="Materials with a projected supply gap"
          icon={<FilePlus2 className="h-5 w-5" />}
          tone="amber"
        />
        <KpiCard
          label="Estimated Replenishment Cost"
          value={formatCurrency(estimatedRecommendationSpend)}
          sublabel="Across current recommendations"
          icon={<DollarSign className="h-5 w-5" />}
          tone="teal"
        />
        <KpiCard
          label="Purchase Orders in Ledger"
          value={pos.length}
          sublabel={`${formatCurrency(purchaseOrderValue)} total order value`}
          icon={<CheckCircle2 className="h-5 w-5" />}
          tone="slate"
        />
        <KpiCard
          label="Awaiting Approval"
          value={pendingApprovalCount}
          sublabel="Requires an explicit human decision"
          icon={<ShieldCheck className="h-5 w-5" />}
          tone="amber"
        />
      </section>

      {/* AI Replenishment Recommendations */}
      <div className="sw-card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
              Replenishment Recommendations ({recs.length})
            </h2>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              FORMULA: MAX(0, REQUIRED DEMAND + TARGET BUFFER − USABLE AVAILABLE SUPPLY)
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse text-left text-sm">
            <thead className="border-b text-xs uppercase" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
              <tr>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Material</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Supplier / Lead</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Shortage</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Rec. Qty</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Est. Cost</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Affected Orders</th>
                <th className="border px-3 py-3 text-right" style={tableGridCellStyle}>Action</th>
              </tr>
            </thead>
            <tbody>
              {pagedRecs.map((r) => (
                <tr key={r.material_id} className="hover:bg-slate-500/5">
                  <td className="border px-3 py-3 align-top" style={tableGridCellStyle}>
                    <span className="text-xs font-semibold">{r.material_id}</span>
                    <p className="text-sm">{r.material_name}</p>
                    <p className="mt-1 text-[10px]" style={{ color: 'var(--text-secondary)' }}>{r.formula_breakdown}</p>
                  </td>
                  <td className="border px-3 py-3 align-top text-xs" style={tableGridCellStyle}>
                    <p>{r.supplier_name}</p>
                    <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>{r.supplier_lead_time_days}d lead • ETA {r.expected_arrival}</p>
                  </td>
                  <td className="border px-3 py-3 align-top tabular-nums text-xs font-semibold" style={tableGridCellStyle}>{r.shortage_qty} {r.unit}</td>
                  <td className="border px-3 py-3 align-top tabular-nums text-xs font-semibold" style={tableGridCellStyle}>{r.recommended_qty} {r.unit}</td>
                  <td className="border px-3 py-3 align-top tabular-nums text-xs" style={tableGridCellStyle}>${r.estimated_total_cost.toLocaleString()}</td>
                  <td className="border px-3 py-3 align-top text-xs" style={tableGridCellStyle}>
                    <div className="flex flex-wrap gap-1">
                      {r.affected_orders.slice(0, 4).map((oid: string) => (
                        <span key={oid} className="rounded bg-slate-500/15 px-1.5 py-0.5 text-[10px]">{oid}</span>
                      ))}
                      {r.affected_orders.length === 0 && <span style={{ color: 'var(--text-secondary)' }}>Safety buffer</span>}
                    </div>
                  </td>
                  <td className="border px-3 py-3 align-top text-right" style={tableGridCellStyle}>
                    <button
                      onClick={() => handleCreateDraftFromRec(r)}
                      aria-label={`Create purchase order draft for ${r.material_id}`}
                      title="Create purchase order draft"
                      className="inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-teal-500/40 bg-teal-500/15 px-2 py-1.5 text-[11px] font-semibold text-teal-700 transition-colors hover:bg-teal-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 dark:text-teal-300"
                    >
                      <FilePlus2 aria-hidden="true" className="h-3 w-3 shrink-0" />
                      Create draft
                    </button>
                  </td>
                </tr>
              ))}
              {recs.length === 0 && (
                <tr>
                  <td colSpan={7} className="border px-4 py-10 text-center text-sm" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                    All material demand and safety buffers are covered.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
          <span>Showing {recStart}-{recEnd} of {recs.length} recommendations</span>
          <div className="flex items-center gap-2">
            <span>Page {currentRecPage} of {recTotalPages}</span>
            <button type="button" disabled={currentRecPage <= 1} onClick={() => setRecPage((page) => page - 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Prev</button>
            <button type="button" disabled={currentRecPage >= recTotalPages} onClick={() => setRecPage((page) => page + 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Next</button>
          </div>
        </div>
      </div>

      {/* Purchase Order Approval Queue & History */}
      <div className="sw-card p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
              Purchase Order Approval Queue & Ledger ({pos.length})
            </h2>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
              Review pending orders, inspect decision notes, and manage drafts.
            </p>
          </div>
          <span className="rounded-full border px-3 py-1 text-xs font-semibold" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
            {pendingApprovalCount} awaiting approval
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1120px] border-collapse text-left text-sm">
            <thead className="text-xs uppercase" style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
              <tr>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Purchase Order</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Material</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Supplier</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Quantity / Total</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>ETA</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Decision details</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Actions</th>
              </tr>
            </thead>
            <tbody>
          {pagedPos.map((po) => {
            const canAct = ['RECOMMENDATION', 'DRAFT', 'PENDING_APPROVAL'].includes(po.status);
            return (
              <tr key={po.id} className="align-top hover:bg-slate-500/5">
                <td className="border px-3 py-3" style={tableGridCellStyle}>
                  <p className="font-semibold">{po.id}</p>
                  <div className="mt-1"><StatusBadge value={po.status} /></div>
                </td>
                <td className="border px-3 py-3" style={tableGridCellStyle}>
                  <p className="text-xs font-semibold">{po.material_id}</p>
                  <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{po.material_name}</p>
                </td>
                <td className="border px-3 py-3 text-xs" style={tableGridCellStyle}>
                  <p>{po.supplier_name}</p>
                  <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>{po.supplier_id}</p>
                </td>
                <td className="border px-3 py-3 text-xs tabular-nums" style={tableGridCellStyle}>
                  <p>{po.ordered_qty} {po.unit}</p>
                  <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>${po.total_cost.toLocaleString()}</p>
                </td>
                <td className="border px-3 py-3 text-xs tabular-nums" style={tableGridCellStyle}>{po.expected_arrival}</td>
                <td className="border px-3 py-3 text-xs" style={tableGridCellStyle}>
                  <details className="max-w-sm">
                    <summary className="cursor-pointer font-semibold" style={{ color: 'var(--text-secondary)' }}>View details</summary>
                    <div className="mt-2 space-y-2 border-l-2 pl-3" style={{ borderColor: 'var(--border-subtle)' }}>
                      <p style={{ color: 'var(--text-secondary)' }}>{po.explanation}</p>
                      {po.approved_by && (
                        <p className="flex items-center gap-1 text-emerald-400">
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" /> Approved by {po.approved_by}
                        </p>
                      )}
                      {po.rejection_reason && <p className="text-rose-400">Rejection reason: {po.rejection_reason}</p>}
                    </div>
                  </details>
                </td>
                <td className="border px-3 py-3" style={tableGridCellStyle}>
                  {canAct ? (
                    <div className="flex min-w-[145px] flex-col gap-1.5">
                      <button
                        onClick={() => setEditPo({ ...po })}
                        className="sw-elevated inline-flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-semibold"
                      >
                        <Edit3 className="h-3.5 w-3.5" /> Edit Draft
                      </button>
                      <button
                        onClick={() => setConfirmAction({ po, decision: 'approve' })}
                        className="inline-flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-1.5 text-xs font-semibold hover:bg-emerald-500/20"
                        style={{ color: 'var(--text-success)' }}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Approve PO
                      </button>
                      <button
                        onClick={() => setConfirmAction({ po, decision: 'reject' })}
                        className="inline-flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-rose-500/40 bg-rose-500/10 px-2 py-1.5 text-xs font-semibold hover:bg-rose-500/20"
                        style={{ color: 'var(--text-danger)' }}
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                    </div>
                  ) : (
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>No action required</span>
                  )}
                </td>
              </tr>
            );
          })}
          {pos.length === 0 && (
            <tr>
              <td colSpan={7} className="border px-4 py-10 text-center text-sm" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                No purchase orders are available.
              </td>
            </tr>
          )}
            </tbody>
          </table>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
          <span>Showing {poStart}-{poEnd} of {pos.length} purchase orders</span>
          <div className="flex items-center gap-2">
            <span>Page {currentPoPage} of {poTotalPages}</span>
            <button type="button" disabled={currentPoPage <= 1} onClick={() => setPoPage((page) => page - 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Prev</button>
            <button type="button" disabled={currentPoPage >= poTotalPages} onClick={() => setPoPage((page) => page + 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Next</button>
          </div>
        </div>
      </div>

      {/* Edit PO Draft Modal */}
      <Modal open={!!editPo} onClose={() => setEditPo(null)} title={`Edit PO Draft — ${editPo?.id || ''}`} maxWidth="max-w-lg">
        {editPo && (
          <form onSubmit={handleSaveEditPo} className="space-y-4 text-sm">
            <div>
              <label className="mb-1 block text-xs font-semibold">Order Quantity ({editPo.unit})</label>
              <input type="number" min={1} value={editPo.ordered_qty} onChange={(e) => setEditPo({ ...editPo, ordered_qty: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
              <p className="mt-1 text-xs text-cyan-400">Updated Total Cost: ${(Number(editPo.ordered_qty) * editPo.unit_cost).toLocaleString()}</p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Supplier</label>
              <select value={editPo.supplier_id} onChange={(e) => setEditPo({ ...editPo, supplier_id: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2">
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.id} — {s.name} ({s.lead_time_days}d lead)</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Expected Delivery Date</label>
              <input type="date" value={editPo.expected_arrival} onChange={(e) => setEditPo({ ...editPo, expected_arrival: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditPo(null)} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-xl bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950">Save Draft</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Explicit Human Approval / Rejection Confirmation Modal */}
      <Modal
        open={!!confirmAction}
        onClose={() => setConfirmAction(null)}
        title={confirmAction?.decision === 'approve' ? `Confirm Explicit PO Approval — ${confirmAction?.po.id}` : `Confirm PO Rejection — ${confirmAction?.po.id}`}
        maxWidth="max-w-md"
      >
        {confirmAction && (
          <div className="space-y-4 text-sm">
            <div className="sw-elevated rounded-xl p-3 text-xs">
              <p><strong>Material:</strong> {confirmAction.po.material_id} — {confirmAction.po.material_name}</p>
              <p className="mt-1"><strong>Quantity:</strong> {confirmAction.po.ordered_qty} {confirmAction.po.unit}</p>
              <p className="mt-1"><strong>Estimated Total:</strong> ${confirmAction.po.total_cost.toLocaleString()}</p>
              <p className="mt-1"><strong>Approving Actor:</strong> {identity.name} ({identity.role})</p>
            </div>

            {confirmAction.decision === 'approve' ? (
              <p className="text-xs text-amber-300">
                Confirming records this approval in the Audit Trail and updates planned internal incoming supply. <strong>No real supplier email or external ERP purchase is sent.</strong>
              </p>
            ) : (
              <div>
                <label className="mb-1 block text-xs font-semibold">Rejection Reason</label>
                <input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} className="sw-input w-full rounded-xl px-3 py-2 text-xs" />
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirmAction(null)} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">Cancel</button>
              <button
                onClick={handleDecision}
                className={`rounded-xl px-4 py-2 text-xs font-semibold ${
                  confirmAction.decision === 'approve' ? 'bg-emerald-500 text-slate-950' : 'bg-rose-500 text-white'
                }`}
              >
                {confirmAction.decision === 'approve' ? 'Confirm & Record Approval' : 'Confirm Rejection'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
