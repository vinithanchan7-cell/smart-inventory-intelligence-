import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Calculator,
  Edit3,
  Eye,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { Modal, PageHeader } from '../components/UI';

const healthDotClasses: Record<string, string> = {
  CRITICAL: 'bg-rose-400',
  LOW_STOCK: 'bg-amber-400',
  HEALTHY: 'bg-emerald-400',
  OVERSTOCKED: 'bg-slate-400',
};
const tableGridCellStyle = {
  borderColor: 'color-mix(in srgb, var(--text-secondary) 45%, transparent)',
};

export const InventoryIntelligence: React.FC = () => {
  const { globalSearch, identity, showToast, refreshHeaderStatus } = useApp();
  const [materials, setMaterials] = useState<any[]>([]);
  const [transfers, setTransfers] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [healthFilter, setHealthFilter] = useState('');
  const [sortBy, setSortBy] = useState<'health' | 'id' | 'net_availability' | 'on_hand' | 'uncovered_shortage'>('health');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const [detailData, setDetailData] = useState<any>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editMat, setEditMat] = useState<any>(null);
  const [adjustMat, setAdjustMat] = useState<any>(null);
  const [adjustDelta, setAdjustDelta] = useState('0');
  const [adjustReason, setAdjustReason] = useState('Cycle count verification');

  const [newForm, setNewForm] = useState({
    name: '',
    category: 'Metals',
    unit: 'pcs',
    on_hand: 100,
    safety_stock: 50,
    overstock_threshold: 400,
    unit_cost: 25,
    supplier_id: 'SUP-001',
  });

  const load = async () => {
    try {
      const [matRes, supRes] = await Promise.all([
        api.get<{ materials: any[]; transfers: any[] }>('/materials'),
        api.get<{ suppliers: any[] }>('/suppliers'),
      ]);
      setMaterials(matRes.materials);
      setTransfers(matRes.transfers);
      setSuppliers(supRes.suppliers);
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (globalSearch && globalSearch.toUpperCase().startsWith('MAT-')) {
      setSearch(globalSearch);
    }
  }, [globalSearch]);

  const categories = useMemo(() => Array.from(new Set(materials.map((m) => m.category))), [materials]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return materials
      .filter((m) => {
        if (q && !(m.id + ' ' + m.name + ' ' + m.category + ' ' + m.supplier_name).toLowerCase().includes(q)) return false;
        if (categoryFilter && m.category !== categoryFilter) return false;
        if (healthFilter && m.health !== healthFilter) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'health') {
          const healthPriority: Record<string, number> = {
            CRITICAL: 0,
            LOW_STOCK: 1,
            HEALTHY: 2,
            OVERSTOCKED: 3,
          };
          const priorityDiff = (healthPriority[a.health] ?? 4) - (healthPriority[b.health] ?? 4);
          if (priorityDiff) return sortDir === 'asc' ? priorityDiff : -priorityDiff;
          const shortageDiff = (Number(b.uncovered_shortage) || 0) - (Number(a.uncovered_shortage) || 0);
          return sortDir === 'asc' ? shortageDiff : -shortageDiff;
        }
        const av = a[sortBy];
        const bv = b[sortBy];
        if (typeof av === 'string') return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
        return sortDir === 'asc' ? av - bv : bv - av;
      });
  }, [materials, search, categoryFilter, healthFilter, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paged = filtered.slice((page - 1) * pageSize, page * pageSize);

  const openDetail = async (id: string) => {
    try {
      const res = await api.get<any>(`/materials/${id}`);
      setDetailData(res);
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleAddMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/materials', newForm);
      setShowAddModal(false);
      showToast('Material added and allocations recalculated.', 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleEditMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editMat) return;
    try {
      await api.put(`/materials/${editMat.id}`, {
        name: editMat.name,
        category: editMat.category,
        safety_stock: Number(editMat.safety_stock),
        overstock_threshold: Number(editMat.overstock_threshold),
        unit_cost: Number(editMat.unit_cost),
        supplier_id: editMat.supplier_id,
      });
      setEditMat(null);
      showToast('Material updated.', 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleAdjustStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustMat) return;
    try {
      await api.post(`/materials/${adjustMat.id}/adjust`, {
        delta: Number(adjustDelta),
        reason: adjustReason,
        actor_name: identity.name,
        actor_role: identity.role,
      });
      setAdjustMat(null);
      showToast(`Adjusted ${adjustMat.id} stock by ${adjustDelta}.`, 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.del(`/materials/${id}`);
      showToast(`Deleted material ${id}.`, 'success');
      await load();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleTransfer = async (tr: any) => {
    try {
      await api.post('/warehouses/transfer', {
        material_id: tr.material_id,
        from_warehouse: tr.from_warehouse_id,
        to_warehouse: tr.to_warehouse_id,
        quantity: tr.recommended_transfer_qty,
        actor_name: identity.name,
        actor_role: identity.role,
      });
      showToast(`Transferred ${tr.recommended_transfer_qty} ${tr.unit} of ${tr.material_id} to Main Plant.`, 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const renderTransfer = (tr: any, index: number) => (
    <div key={`${tr.material_id}-${tr.from_warehouse_id}-${tr.to_warehouse_id}-${index}`} className="sw-elevated flex flex-wrap items-center justify-between gap-3 rounded-xl p-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-teal-300">{tr.material_id}</span>
          <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{tr.material_name}</span>
        </div>
        <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{tr.reason}</p>
      </div>
      <button
        type="button"
        onClick={() => handleTransfer(tr)}
        className="shrink-0 rounded-lg border border-teal-500/40 bg-teal-500/15 px-3 py-1.5 text-xs font-semibold text-teal-300 hover:bg-teal-500/25"
      >
        Transfer {tr.recommended_transfer_qty} {tr.unit}
      </button>
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory Intelligence"
        subtitle="Time-aware net availability, safety stock thresholds, cycle count discrepancies & multi-warehouse transfers"
        actions={
          <button
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-500 to-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 shadow-lg shadow-cyan-500/20"
          >
            <Plus className="h-4 w-4" />
            Add Material
          </button>
        }
      />

      <div className="sw-card flex flex-wrap items-center justify-between gap-3 border-cyan-500/25 px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-500/10 text-teal-300">
            <Calculator className="h-4 w-4" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-teal-300">Net availability</p>
            <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              On-hand + incoming − allocated
            </p>
          </div>
        </div>
        <details className="max-w-xl text-xs" style={{ color: 'var(--text-secondary)' }}>
          <summary className="cursor-pointer font-semibold text-teal-400">How time-aware availability works</summary>
          <p className="mt-2">
            For order risk evaluation, incoming shipments count only when their expected arrival is on or before the order requirement date.
          </p>
        </details>
      </div>

      {transfers.length > 0 && (
        <details className="sw-card p-4">
          <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              <ArrowLeftRight className="h-4 w-4 text-teal-400" />
              Transfer before buying
              <span className="rounded-full bg-teal-500/10 px-2 py-0.5 text-[10px] font-semibold text-teal-300">
                {transfers.length} opportunities
              </span>
            </span>
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              Review internal moves that may resolve shortages sooner
            </span>
          </summary>
          <div className="mt-4 grid grid-cols-1 gap-2.5 xl:grid-cols-2">
            {transfers.slice(0, 3).map(renderTransfer)}
          </div>
          {transfers.length > 3 && (
            <details className="mt-3 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <summary className="cursor-pointer text-xs font-semibold text-teal-300">
                Show {transfers.length - 3} more transfer opportunities
              </summary>
              <div className="mt-3 grid grid-cols-1 gap-2.5 xl:grid-cols-2">
                {transfers.slice(3).map((transfer, index) => renderTransfer(transfer, index + 3))}
              </div>
            </details>
          )}
        </details>
      )}

      <div className="sw-card space-y-3 p-4">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(220px,1fr)_repeat(3,minmax(140px,auto))_auto]">
          <div className="relative sm:col-span-2 lg:col-span-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              aria-label="Search materials"
              placeholder="Search ID, material, category, or supplier"
              className="sw-input w-full rounded-xl py-2 pl-9 pr-3 text-sm"
            />
          </div>
          <select
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by category"
            className="sw-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <select
            value={healthFilter}
            onChange={(e) => {
              setHealthFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by health status"
            className="sw-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="">All Health Statuses</option>
            <option value="CRITICAL">Critical</option>
            <option value="LOW_STOCK">Low Stock</option>
            <option value="HEALTHY">Healthy</option>
            <option value="OVERSTOCKED">Overstocked</option>
          </select>
          <select
            value={sortBy}
            onChange={(e) => {
              const value = e.target.value;
              if (value === 'health' || value === 'id' || value === 'net_availability' || value === 'on_hand' || value === 'uncovered_shortage') {
                setSortBy(value);
              }
            }}
            aria-label="Sort materials by"
            className="sw-input rounded-xl px-3 py-2 text-xs font-medium"
          >
            <option value="health">Sort: Health Priority</option>
            <option value="id">Sort: Material ID</option>
            <option value="net_availability">Sort: Net Availability</option>
            <option value="on_hand">Sort: On Hand</option>
            <option value="uncovered_shortage">Sort: Uncovered Shortage</option>
          </select>
          <button
            type="button"
            onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            aria-label={`Sort ${sortDir === 'asc' ? 'priority first' : 'reverse priority'}`}
            className="sw-input rounded-xl px-3 py-2 text-xs font-semibold"
          >
            {sortDir === 'asc' ? '↑ Ascending' : '↓ Descending'}
          </button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            {filtered.length === materials.length
              ? `${materials.length} materials`
              : `${filtered.length} of ${materials.length} materials`}
          </p>
          {(search || categoryFilter || healthFilter) && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setCategoryFilter('');
                setHealthFilter('');
                setPage(1);
              }}
              className="text-xs font-semibold text-teal-300 hover:underline"
            >
              Clear filters
            </button>
          )}
        </div>
      </div>

      {/* Materials Table */}
      <div className="sw-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] border-collapse text-left text-sm">
            <thead className="border-b text-xs uppercase" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
              <tr>
                <th className="min-w-[150px] border px-2 py-3" style={tableGridCellStyle}>Material</th>
                <th className="min-w-[190px] border px-2 py-3" style={tableGridCellStyle}>Stock Position</th>
                <th className="min-w-[85px] border px-2 py-3" style={tableGridCellStyle}>7d Available</th>
                <th className="min-w-[85px] border px-2 py-3" style={tableGridCellStyle}>Safety Stock</th>
                <th className="min-w-[145px] border px-2 py-3" style={tableGridCellStyle}>Supplier / ETA</th>
                <th className="min-w-[90px] border px-2 py-3" style={tableGridCellStyle}>Health</th>
                <th className="min-w-[130px] border px-2 py-3 text-right" style={tableGridCellStyle}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {paged.length === 0 ? (
                <tr>
                  <td colSpan={7} className="border px-4 py-10 text-center text-sm" style={{ ...tableGridCellStyle, color: 'var(--text-muted)' }}>
                    No materials match these filters. Try changing or clearing the filters.
                  </td>
                </tr>
              ) : paged.map((m) => (
                <tr key={m.id} className="hover:bg-slate-500/5">
                  <td className="border px-3 py-3 align-top" style={tableGridCellStyle}>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-teal-300">{m.id}</span>
                      {m.has_discrepancy && (
                        <span title={m.discrepancy_notes || 'Stock discrepancy detected'}>
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 max-w-[190px] text-sm font-medium leading-snug" style={{ color: 'var(--text-primary)' }}>{m.name}</p>
                    <p className="mt-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {m.category} • ${m.unit_cost}/{m.unit}
                    </p>
                  </td>
                  <td className="border px-3 py-3 align-top" style={tableGridCellStyle}>
                    <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
                      <div>
                        <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>On hand</span>
                        <strong className="tabular-nums text-[11px] font-semibold whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>{m.on_hand} {m.unit}</strong>
                      </div>
                      <div>
                        <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>Incoming</span>
                        <strong className="tabular-nums text-[11px] font-semibold whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>+{m.incoming} {m.unit}</strong>
                      </div>
                      <div>
                        <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>Allocated</span>
                        <strong className="tabular-nums text-[11px] font-semibold whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>−{m.allocated} {m.unit}</strong>
                      </div>
                      <div>
                        <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>Net</span>
                        <strong className="tabular-nums text-[11px] font-bold whitespace-nowrap" style={{ color: 'var(--text-primary)' }}>{m.net_availability} {m.unit}</strong>
                      </div>
                    </div>
                  </td>
                  <td className="border px-3 py-3 align-top tabular-nums text-xs" style={tableGridCellStyle}>{m.time_aware_7d_availability} {m.unit}</td>
                  <td className="border px-3 py-3 align-top tabular-nums text-xs" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>{m.safety_stock} {m.unit}</td>
                  <td className="border px-3 py-3 align-top text-xs" style={tableGridCellStyle}>
                    <p className="max-w-[160px] leading-snug" style={{ color: 'var(--text-primary)' }}>{m.supplier_name}</p>
                    <p className="mt-0.5" style={{ color: 'var(--text-muted)' }}>{m.expected_incoming_date || 'No active ETA'}</p>
                  </td>
                  <td className="border px-2 py-3 align-top" style={tableGridCellStyle}>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-500/25 bg-slate-500/10 px-2.5 py-1 text-[10px] font-semibold tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${healthDotClasses[m.health] ?? 'bg-slate-400'}`} />
                      {m.health.replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="border px-2 py-3 align-top text-right" style={tableGridCellStyle}>
                    <div className="inline-flex items-center gap-1">
                      <button onClick={() => openDetail(m.id)} type="button" aria-label={`View ${m.id} details and history`} title="View details & history" className="rounded-lg p-1 text-slate-400 hover:bg-teal-500/10 hover:text-teal-300">
                        <Eye className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Adjust ${m.id} stock`}
                        onClick={() => {
                          setAdjustMat(m);
                          setAdjustDelta('0');
                        }}
                        title="Adjust stock"
                        className="rounded-lg p-1 text-slate-400 hover:bg-teal-500/10 hover:text-teal-300"
                      >
                        <SlidersHorizontal className="h-4 w-4" />
                      </button>
                      <button onClick={() => setEditMat({ ...m })} type="button" aria-label={`Edit ${m.id}`} title="Edit material" className="rounded-lg p-1 hover:bg-slate-500/15" style={{ color: 'var(--text-secondary)' }}>
                        <Edit3 className="h-4 w-4" />
                      </button>
                      <button onClick={() => handleDelete(m.id)} type="button" aria-label={`Delete ${m.id}`} title="Delete material" className="rounded-lg p-1 text-slate-400 hover:bg-rose-500/10 hover:text-rose-300">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between border-t px-4 py-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
          <span>
            {filtered.length
              ? `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, filtered.length)} of ${filtered.length}`
              : 'No materials match the current filters'}
          </span>
          <div className="flex items-center gap-2">
            <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">
              Prev
            </button>
            <span>Page {page} / {totalPages}</span>
            <button disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Material Detail Modal */}
      <Modal open={!!detailData} onClose={() => setDetailData(null)} title={detailData ? `${detailData.material.id} — ${detailData.material.name}` : ''} maxWidth="max-w-3xl">
        {detailData && (
          <div className="space-y-5 text-sm">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="sw-elevated rounded-xl p-3">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>On Hand</p>
                <p className="text-lg font-bold">{detailData.material.on_hand} {detailData.material.unit}</p>
              </div>
              <div className="sw-elevated rounded-xl p-3">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Net Availability</p>
                <p className="text-lg font-bold text-cyan-400">{detailData.material.net_availability}</p>
              </div>
              <div className="sw-elevated rounded-xl p-3">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>7d Time-Aware</p>
                <p className="text-lg font-bold">{detailData.material.time_aware_7d.time_aware_net_availability}</p>
              </div>
              <div className="sw-elevated rounded-xl p-3">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>14d Time-Aware</p>
                <p className="text-lg font-bold">{detailData.material.time_aware_14d.time_aware_net_availability}</p>
              </div>
            </div>

            {detailData.material.discrepancy_notes && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
                <strong>Stock Discrepancy Alert:</strong> {detailData.material.discrepancy_notes} (ERP ledger: {detailData.material.system_recorded_on_hand})
              </div>
            )}

            <div>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                Multi-Warehouse Positions
              </h4>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {detailData.warehouses.map((w: any) => (
                  <div key={w.warehouse_id} className="sw-elevated rounded-xl p-3">
                    <p className="text-xs font-semibold">{w.warehouse_name}</p>
                    <p className="mt-1 tabular-nums text-base font-bold text-teal-400">{w.on_hand} {detailData.material.unit}</p>
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Safety: {w.safety_stock} | Transfer: {w.transfer_time_days}d</p>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                Inventory Movement Timeline
              </h4>
              <div className="max-h-48 space-y-2 overflow-y-auto">
                {detailData.movements.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>No recorded movements yet.</p>
                ) : (
                  detailData.movements.map((mv: any) => (
                    <div key={mv.id} className="sw-elevated flex items-center justify-between rounded-lg px-3 py-2 text-xs">
                      <div>
                        <span className="font-semibold text-cyan-400">{mv.movement_type}</span> ({mv.warehouse_id}) — {mv.notes}
                      </div>
                      <span className={`tabular-nums font-bold ${mv.quantity_delta >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {mv.quantity_delta >= 0 ? `+${mv.quantity_delta}` : mv.quantity_delta} ({mv.previous_on_hand} → {mv.new_on_hand})
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Adjust Stock Modal */}
      <Modal open={!!adjustMat} onClose={() => setAdjustMat(null)} title={`Adjust Stock — ${adjustMat?.id || ''}`} maxWidth="max-w-md">
        <form onSubmit={handleAdjustStock} className="space-y-4 text-sm">
          <p style={{ color: 'var(--text-secondary)' }}>
            Current on-hand for <strong>{adjustMat?.name}</strong>: <span className="tabular-nums font-bold">{adjustMat?.on_hand} {adjustMat?.unit}</span>. Negative resulting stock is blocked.
          </p>
          <div>
            <label className="mb-1 block text-xs font-semibold">Quantity Delta (e.g. +25 or -10)</label>
            <input type="number" step="any" value={adjustDelta} onChange={(e) => setAdjustDelta(e.target.value)} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Reason</label>
            <input value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdjustMat(null)} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" className="rounded-xl bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950">Apply Adjustment</button>
          </div>
        </form>
      </Modal>

      {/* Add Material Modal */}
      <Modal open={showAddModal} onClose={() => setShowAddModal(false)} title="Add Raw Material" maxWidth="max-w-lg">
        <form onSubmit={handleAddMaterial} className="grid grid-cols-2 gap-3 text-sm">
          <div className="col-span-2">
            <label className="mb-1 block text-xs font-semibold">Material Name</label>
            <input value={newForm.name} onChange={(e) => setNewForm({ ...newForm, name: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Category</label>
            <input value={newForm.category} onChange={(e) => setNewForm({ ...newForm, category: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Unit</label>
            <input value={newForm.unit} onChange={(e) => setNewForm({ ...newForm, unit: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Initial On-Hand</label>
            <input type="number" min={0} value={newForm.on_hand} onChange={(e) => setNewForm({ ...newForm, on_hand: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Safety Stock</label>
            <input type="number" min={0} value={newForm.safety_stock} onChange={(e) => setNewForm({ ...newForm, safety_stock: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Unit Cost ($)</label>
            <input type="number" min={0.01} step="0.01" value={newForm.unit_cost} onChange={(e) => setNewForm({ ...newForm, unit_cost: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Primary Supplier</label>
            <select value={newForm.supplier_id} onChange={(e) => setNewForm({ ...newForm, supplier_id: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2">
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.id} — {s.name}</option>)}
            </select>
          </div>
          <div className="col-span-2 mt-2 flex justify-end gap-2">
            <button type="button" onClick={() => setShowAddModal(false)} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" className="rounded-xl bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950">Create Material</button>
          </div>
        </form>
      </Modal>

      {/* Edit Material Modal */}
      <Modal open={!!editMat} onClose={() => setEditMat(null)} title={`Edit Material — ${editMat?.id || ''}`} maxWidth="max-w-lg">
        {editMat && (
          <form onSubmit={handleEditMaterial} className="grid grid-cols-2 gap-3 text-sm">
            <div className="col-span-2">
              <label className="mb-1 block text-xs font-semibold">Name</label>
              <input value={editMat.name} onChange={(e) => setEditMat({ ...editMat, name: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Safety Stock</label>
              <input type="number" min={0} value={editMat.safety_stock} onChange={(e) => setEditMat({ ...editMat, safety_stock: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Overstock Threshold</label>
              <input type="number" min={1} value={editMat.overstock_threshold} onChange={(e) => setEditMat({ ...editMat, overstock_threshold: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Unit Cost ($)</label>
              <input type="number" min={0.01} step="0.01" value={editMat.unit_cost} onChange={(e) => setEditMat({ ...editMat, unit_cost: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Supplier</label>
              <select value={editMat.supplier_id || ''} onChange={(e) => setEditMat({ ...editMat, supplier_id: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2">
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.id} — {s.name}</option>)}
              </select>
            </div>
            <div className="col-span-2 mt-2 flex justify-end gap-2">
              <button type="button" onClick={() => setEditMat(null)} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-xl bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950">Save Changes</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
};
