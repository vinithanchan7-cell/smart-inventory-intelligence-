import React, { useEffect, useState } from 'react';
import { GitMerge, Play, RotateCcw, Search } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { PageHeader, StatusBadge } from '../components/UI';

const tableGridCellStyle = {
  borderColor: 'color-mix(in srgb, var(--text-secondary) 45%, transparent)',
};

export const AllocationCenter: React.FC = () => {
  const { showToast, refreshHeaderStatus } = useApp();
  const [rule, setRule] = useState('');
  const [allocations, setAllocations] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const load = async () => {
    try {
      const res = await api.get<{ rule: string; allocations: any[] }>('/allocations');
      setRule(res.rule);
      setAllocations(res.allocations);
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleRun = async () => {
    try {
      setBusy(true);
      const res = await api.post<any>('/allocations/run');
      await load();
      await refreshHeaderStatus();
      showToast(`Allocated ${res.orders_evaluated} active orders deterministically.`, 'success');
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    try {
      setBusy(true);
      await api.post('/allocations/reset');
      await load();
      await refreshHeaderStatus();
      showToast('Allocations reset to zero. Click Execute Allocation to re-run.', 'info');
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const filtered = allocations.filter((a) => {
    const q = search.toLowerCase();
    if (q && !(a.order_id + ' ' + a.material_id + ' ' + a.material_name + ' ' + a.customer_name).toLowerCase().includes(q)) return false;
    if (statusFilter && a.status !== statusFilter) return false;
    return true;
  });
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, filtered.length);
  const visibleAllocations = filtered.slice(startIndex, endIndex);
  const allocationSummary = filtered.reduce(
    (summary, allocation) => {
      if (allocation.status === 'ALLOCATED') summary.allocated += 1;
      else if (allocation.status === 'PARTIAL') summary.partial += 1;
      else if (allocation.status === 'SHORTAGE') summary.shortage += 1;
      return summary;
    },
    { allocated: 0, partial: 0, shortage: 0 },
  );
  const allocationRuleSteps = rule
    .split(' -> ')
    .map((step) => step.replace(/^\d+\)\s*/, '').split('. No double-allocation')[0].trim())
    .filter(Boolean);
  const allocationRuleDetails = [
    'Customer Required Date (CRD): orders due sooner are considered first.',
    'If required dates match, higher business priority comes first.',
    'If those also match, the older order is considered first.',
    'Order ID breaks any remaining tie so results stay consistent.',
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory Allocation Center"
        subtitle="Deterministic BOM allocation engine — prioritizes CRD, then business priority, then order creation date"
        actions={
          <>
            <button
              onClick={handleReset}
              disabled={busy}
              className="sw-elevated inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold text-amber-300 hover:border-amber-400/40"
            >
              <RotateCcw className="h-4 w-4" />
              Reset Allocations
            </button>
            <button
              onClick={handleRun}
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-teal-500 to-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 shadow-lg shadow-cyan-500/20"
            >
              <Play className="h-4 w-4" />
              Execute Allocation Engine
            </button>
          </>
        }
      />

      <div className="sw-card border-teal-500/30 p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-500/15 text-teal-400">
            <GitMerge className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-teal-400">Allocation priority</p>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
              When stock is limited, the engine applies these rules in order. CRD means Customer Required Date.
            </p>
          </div>
        </div>
        <ol className="mt-4 space-y-2">
          {allocationRuleSteps.map((step, index) => (
            <li
              key={`${index}-${step}`}
              className="flex items-start gap-3 rounded-lg border px-3 py-2"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-500/15 text-xs font-bold text-teal-400">
                {index + 1}
              </span>
              <div>
                <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{step}</p>
                <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {allocationRuleDetails[index]}
                </p>
              </div>
            </li>
          ))}
        </ol>
        <p className="mt-3 border-t pt-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
          Stock safeguard: the same stock is never allocated twice, and allocations cannot make available stock negative.
        </p>
      </div>

      {/* Filter Bar */}
      <div className="sw-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search order ID, material ID, customer..."
            className="sw-input w-full rounded-xl py-2 pl-9 pr-3 text-sm"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="sw-input rounded-xl px-3 py-2 text-xs"
        >
          <option value="">All Allocation Statuses</option>
          <option value="ALLOCATED">Allocated (100%)</option>
          <option value="PARTIAL">Partial</option>
          <option value="SHORTAGE">Shortage (0%)</option>
        </select>
      </div>

      {/* Allocation Table */}
      <div className="sw-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Showing {filtered.length === 0 ? 0 : startIndex + 1}-{endIndex} of {filtered.length} matching allocation rows
          </p>
          <div className="flex flex-wrap gap-2">
            {[
              { label: 'Allocated', count: allocationSummary.allocated, dot: 'bg-emerald-400' },
              { label: 'Partial', count: allocationSummary.partial, dot: 'bg-amber-400' },
              { label: 'Shortage', count: allocationSummary.shortage, dot: 'bg-rose-400' },
            ].map((item) => (
              <span
                key={item.label}
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
              >
                <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${item.dot}`} />
                {item.label} {item.count}
              </span>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1120px] border-collapse text-left text-sm">
            <thead className="border-b text-xs uppercase" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
              <tr>
                <th className="min-w-[160px] border px-3 py-3" style={tableGridCellStyle}>Order / Priority</th>
                <th className="min-w-[90px] border px-3 py-3" style={tableGridCellStyle}>CRD</th>
                <th className="min-w-[170px] border px-3 py-3" style={tableGridCellStyle}>Material</th>
                <th className="min-w-[110px] border px-3 py-3" style={tableGridCellStyle}>Required</th>
                <th className="min-w-[155px] border px-3 py-3" style={tableGridCellStyle}>Alloc (On-Hand / Inc.)</th>
                <th className="min-w-[100px] border px-3 py-3" style={tableGridCellStyle}>Uncovered</th>
                <th className="min-w-[110px] border px-3 py-3" style={tableGridCellStyle}>Status</th>
                <th className="min-w-[220px] border px-3 py-3" style={tableGridCellStyle}>Allocation Reasoning</th>
              </tr>
            </thead>
            <tbody>
              {visibleAllocations.map((a) => (
                <tr key={a.id} className="hover:bg-slate-500/5">
                  <td className="border px-3 py-3 align-top" style={tableGridCellStyle}>
                    <div className="flex flex-col items-start gap-1">
                      <span className="tabular-nums whitespace-nowrap text-xs font-bold" style={{ color: 'var(--text-primary)' }}>{a.order_id}</span>
                      <StatusBadge value={a.priority_label} tone="neutral" />
                    </div>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{a.customer_name}</p>
                  </td>
                  <td className="border px-3 py-3 align-top tabular-nums text-xs" style={tableGridCellStyle}>{a.crd}</td>
                  <td className="border px-3 py-3 align-top text-xs" style={tableGridCellStyle}>
                    <span className="tabular-nums font-semibold" style={{ color: 'var(--text-primary)' }}>{a.material_id}</span>
                    <p style={{ color: 'var(--text-primary)' }}>{a.material_name}</p>
                  </td>
                  <td className="border px-3 py-3 align-top tabular-nums text-xs font-semibold" style={tableGridCellStyle}>{a.required_qty} {a.unit}</td>
                  <td className="border px-3 py-3 align-top tabular-nums text-xs" style={tableGridCellStyle}>
                    <span className="font-bold" style={{ color: 'var(--text-primary)' }}>{a.allocated_qty}</span>
                    <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      OH: {a.allocated_on_hand} • Inc: {a.allocated_incoming}
                    </span>
                  </td>
                  <td className="border px-3 py-3 align-top tabular-nums text-xs font-bold" style={tableGridCellStyle}>
                    {a.shortage_qty}
                  </td>
                  <td className="border px-3 py-3 align-top" style={tableGridCellStyle}><StatusBadge value={a.status} tone="neutral" /></td>
                  <td className="border px-3 py-3 align-top text-xs" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>{a.reasoning}</td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="border px-4 py-10 text-center text-sm" style={{ ...tableGridCellStyle, color: 'var(--text-muted)' }}>
                    No allocation rows found. Click "Execute Allocation Engine" to allocate active orders.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between border-t px-4 py-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
          <span>Page {currentPage} of {totalPages}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setPage((value) => Math.max(1, value - 1))}
              className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40"
            >
              Prev
            </button>
            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
              className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
