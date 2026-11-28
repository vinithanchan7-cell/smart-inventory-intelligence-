import React, { useEffect, useState } from 'react';
import { AlertTriangle, Building2, Clock3, Eye, Mail, MapPin, PackageCheck, Phone, Search, TrendingUp, Truck } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { Modal, PageHeader, StatusBadge } from '../components/UI';

const tableGridCellStyle = {
  borderColor: 'color-mix(in srgb, var(--text-secondary) 45%, transparent)',
};

interface SupplierPerformance {
  id: string;
  name: string;
  contact_name: string;
  email: string;
  phone: string;
  location: string;
  lead_time_days: number;
  status: string;
  notes: string;
  reliability_pct: number | null;
  total_deliveries: number;
  on_time_deliveries: number;
  late_deliveries: number;
  avg_delay_days: number | null;
  materials_supplied: Array<{ id: string; name: string }>;
  pending_deliveries: number;
  delayed_deliveries?: number;
}

interface SupplierDetail {
  supplier: { id: string; name: string };
  pending_shipments: Array<{
    id: string;
    material_id: string;
    quantity: number;
    expected_date: string;
    status: string;
  }>;
  delivery_history: Array<{
    id: number;
    material_id: string;
    promised_date: string;
    actual_date: string;
    quantity: number;
    status: string;
    delay_days: number;
  }>;
}

const RELIABILITY_TARGET = 85;

const needsReview = (supplier: SupplierPerformance) =>
  supplier.status !== 'ACTIVE' ||
  supplier.total_deliveries === 0 ||
  (supplier.reliability_pct !== null && supplier.reliability_pct < RELIABILITY_TARGET) ||
  (supplier.delayed_deliveries ?? 0) > 0;

export const SuppliersPage: React.FC = () => {
  const { showToast } = useApp();
  const [suppliers, setSuppliers] = useState<SupplierPerformance[]>([]);
  const [detail, setDetail] = useState<SupplierDetail | null>(null);
  const [search, setSearch] = useState('');
  const [needsReviewOnly, setNeedsReviewOnly] = useState(false);

  useEffect(() => {
    api.get<{ suppliers: any[] }>('/suppliers').then((res) => setSuppliers(res.suppliers)).catch((e) => showToast(e.message, 'error'));
  }, []);

  const openDetail = async (id: string) => {
    try {
      const res = await api.get<SupplierDetail>(`/suppliers/${id}`);
      setDetail(res);
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const orderedSuppliers = [...suppliers].sort((a, b) => {
    const reviewPriority = Number(needsReview(b)) - Number(needsReview(a));
    if (reviewPriority !== 0) return reviewPriority;
    if (a.reliability_pct === null) return b.reliability_pct === null ? 0 : 1;
    if (b.reliability_pct === null) return -1;
    return a.reliability_pct - b.reliability_pct;
  });
  const chartSuppliers = [...suppliers].sort(
    (a, b) => (b.reliability_pct ?? -1) - (a.reliability_pct ?? -1),
  );
  const filteredSuppliers = orderedSuppliers.filter((supplier) => {
    const matchesSearch = [
      supplier.id,
      supplier.name,
      supplier.location,
      supplier.contact_name,
      ...supplier.materials_supplied.flatMap((material) => [material.id, material.name]),
    ]
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase());
    return matchesSearch && (!needsReviewOnly || needsReview(supplier));
  });
  const activeSupplierCount = suppliers.filter((supplier) => supplier.status === 'ACTIVE').length;
  const onTimeDeliveryCount = suppliers.reduce((total, supplier) => total + Number(supplier.on_time_deliveries), 0);
  const lateDeliveryCount = suppliers.reduce((total, supplier) => total + Number(supplier.late_deliveries), 0);
  const completedDeliveryCount = onTimeDeliveryCount + lateDeliveryCount;
  const networkReliability = completedDeliveryCount
    ? (onTimeDeliveryCount / completedDeliveryCount) * 100
    : null;
  const pendingDeliveryCount = suppliers.reduce((total, supplier) => total + Number(supplier.pending_deliveries), 0);
  const delayedDeliveryCount = suppliers.every((supplier) => supplier.delayed_deliveries !== undefined)
    ? suppliers.reduce((total, supplier) => total + (supplier.delayed_deliveries ?? 0), 0)
    : null;
  const needsReviewCount = suppliers.filter(needsReview).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Supplier Performance & Reliability"
        subtitle="Historical delivery reliability calculated directly from promised vs actual receipt records"
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {[
          { label: 'Supplier network', value: suppliers.length, detail: `${activeSupplierCount} active partners`, icon: <Building2 className="h-4 w-4" /> },
          {
            label: 'Network on-time rate',
            value: networkReliability === null ? '—' : `${networkReliability.toFixed(1)}%`,
            detail: networkReliability === null ? 'No completed delivery history' : `Weighted across ${completedDeliveryCount} receipts`,
            icon: <TrendingUp className="h-4 w-4" />,
          },
          { label: 'Delivery results', value: `${onTimeDeliveryCount}/${completedDeliveryCount}`, detail: `${lateDeliveryCount} late receipts recorded`, icon: <PackageCheck className="h-4 w-4" /> },
          { label: 'Needs review', value: needsReviewCount, detail: `Below ${RELIABILITY_TARGET}%, flagged, or unverified`, icon: <AlertTriangle className="h-4 w-4" /> },
          {
            label: 'Inbound shipments',
            value: pendingDeliveryCount,
            detail: delayedDeliveryCount === null ? 'Delayed status unavailable' : `${delayedDeliveryCount} currently delayed`,
            icon: <Clock3 className="h-4 w-4" />,
          },
        ].map((metric) => (
          <div key={metric.label} className="sw-card relative overflow-hidden p-4">
            <div className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-lg bg-teal-500/10 text-teal-400">
              {metric.icon}
            </div>
            <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{metric.label}</p>
            <p className="mt-2 text-2xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{metric.value}</p>
            <p className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>{metric.detail}</p>
          </div>
        ))}
      </div>

      <div className="sw-card p-5">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Delivery reliability ranking</h3>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>On-time receipts are calculated from actual vs promised dates</p>
          </div>
          <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>Target: {RELIABILITY_TARGET}%</span>
        </div>
        <div className="h-60">
          {suppliers.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartSuppliers} layout="vertical" margin={{ left: 8, right: 24 }}>
                <CartesianGrid horizontal={false} stroke="rgba(148,163,184,0.18)" />
                <XAxis type="number" domain={[0, 100]} tickFormatter={(value) => `${value}%`} tick={{ fill: 'var(--text-secondary)', fontSize: 11 }} />
                <YAxis type="category" dataKey="name" width={180} tick={{ fill: 'var(--text-secondary)', fontSize: 11 }} />
                <ReferenceLine x={85} stroke="var(--text-muted)" strokeDasharray="4 4" />
                <Tooltip
                  formatter={(value) => [`${Number(value).toFixed(1)}%`, 'Reliability']}
                  contentStyle={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', borderRadius: 8, color: 'var(--text-primary)' }}
                />
                <Bar dataKey="reliability_pct" name="Reliability" radius={[0, 6, 6, 0]} barSize={18}>
                  {chartSuppliers.map((supplier) => (
                    <Cell
                      key={supplier.id}
                      fill={
                        supplier.reliability_pct === null
                          ? '#94a3b8'
                          : supplier.reliability_pct >= RELIABILITY_TARGET
                            ? '#10b981'
                            : supplier.reliability_pct >= 70
                              ? '#f59e0b'
                              : '#ef4444'
                      }
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="flex h-full items-center justify-center text-sm" style={{ color: 'var(--text-secondary)' }}>
              Supplier performance data is not available.
            </div>
          )}
        </div>
      </div>

      <div className="sw-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div>
          <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Supplier directory</h3>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
            {filteredSuppliers.length} shown · {needsReviewCount} need review
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto lg:flex-1 lg:justify-end">
          <button
            type="button"
            aria-pressed={!needsReviewOnly}
            onClick={() => setNeedsReviewOnly(false)}
            className="sw-elevated rounded-xl px-3 py-2 text-xs font-semibold"
            style={{ color: !needsReviewOnly ? 'var(--accent)' : 'var(--text-secondary)' }}
          >
            All suppliers
          </button>
          <button
            type="button"
            aria-pressed={needsReviewOnly}
            onClick={() => setNeedsReviewOnly(true)}
            className="sw-elevated inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
            style={{ color: needsReviewOnly ? 'var(--accent)' : 'var(--text-secondary)' }}
          >
            <AlertTriangle className="h-3.5 w-3.5" /> Needs review ({needsReviewCount})
          </button>
          <div className="relative min-w-[220px] flex-1 lg:max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search supplier, material, location..."
              className="sw-input w-full rounded-xl py-2 pl-9 pr-3 text-sm"
            />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {filteredSuppliers.map((s) => (
          <div key={s.id} className="sw-card p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold" style={{ color: 'var(--text-secondary)' }}>{s.id}</span>
                  <StatusBadge value={s.status} />
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      s.total_deliveries === 0
                        ? 'bg-slate-500/10 text-slate-600'
                        : s.reliability_pct !== null && s.reliability_pct < RELIABILITY_TARGET
                          ? 'bg-rose-500/10 text-rose-700'
                          : 'bg-emerald-500/10 text-emerald-700'
                    }`}
                  >
                    {s.total_deliveries === 0
                      ? 'UNVERIFIED'
                      : s.reliability_pct !== null && s.reliability_pct < RELIABILITY_TARGET
                        ? 'BELOW TARGET'
                        : 'ON TARGET'}
                  </span>
                </div>
                <h3 className="mt-1 text-base font-bold" style={{ color: 'var(--text-primary)' }}>{s.name}</h3>
                <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>{s.notes}</p>
              </div>
              <button
                onClick={() => openDetail(s.id)}
                className="sw-elevated inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold hover:border-teal-400/40"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Eye className="h-3.5 w-3.5" /> History
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
              <div className="sw-elevated rounded-xl p-2.5">
                <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Reliability</p>
                <p className="mt-1 text-base font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                  {s.reliability_pct === null ? '—' : `${s.reliability_pct}%`}
                </p>
                <p className="mt-0.5 text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  {s.total_deliveries} recorded
                </p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-500/20">
                  <div
                    className={`h-full rounded-full ${
                      s.reliability_pct === null
                        ? 'bg-slate-400'
                        : s.reliability_pct >= RELIABILITY_TARGET
                          ? 'bg-emerald-500'
                          : s.reliability_pct >= 70
                            ? 'bg-amber-500'
                            : 'bg-rose-500'
                    }`}
                    style={{ width: `${Math.max(0, Math.min(100, s.reliability_pct ?? 0))}%` }}
                  />
                </div>
              </div>
              <div className="sw-elevated rounded-xl p-2.5">
                <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Lead Time</p>
                <p className="mt-1 text-base font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{s.lead_time_days}d</p>
              </div>
              <div className="sw-elevated rounded-xl p-2.5">
                <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>On-Time / Late</p>
                <p className="mt-1 text-base font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{s.on_time_deliveries}/{s.late_deliveries}</p>
              </div>
              <div className="sw-elevated rounded-xl p-2.5">
                <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Avg. Late Delay</p>
                <p className="mt-1 text-base font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>
                  {s.avg_delay_days === null ? '—' : `${s.avg_delay_days.toFixed(1)}d`}
                </p>
              </div>
            </div>

            <p className="mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
              Inbound: {s.pending_deliveries} open
              <span className={s.delayed_deliveries === undefined ? '' : s.delayed_deliveries > 0 ? 'font-semibold text-rose-700' : 'text-emerald-700'}>
                {' '}· {s.delayed_deliveries === undefined ? 'delay status unavailable' : `${s.delayed_deliveries} delayed`}
              </span>
            </p>

            <div className="mt-3 flex flex-wrap gap-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <span className="flex items-center gap-1"><Truck className="h-3.5 w-3.5" /> {s.contact_name}</span>
              <span className="flex items-center gap-1"><Mail className="h-3.5 w-3.5" /> {s.email}</span>
              <span className="flex items-center gap-1"><Phone className="h-3.5 w-3.5" /> {s.phone}</span>
              <span className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5" /> {s.location}</span>
            </div>

            <div className="mt-3 flex flex-wrap gap-1.5">
              {s.materials_supplied.map((m) => (
                <span key={m.id} className="rounded-lg bg-slate-500/15 px-2 py-0.5 text-[11px]">
                  <span className="font-semibold">{m.id}</span> {m.name}
                </span>
              ))}
            </div>
          </div>
        ))}
        {filteredSuppliers.length === 0 && (
          <div className="sw-card col-span-full px-4 py-10 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
            {needsReviewOnly && !search.trim()
              ? 'No suppliers currently need review.'
              : 'No suppliers match the selected filters.'}
          </div>
        )}
      </div>

      {/* Supplier Detail Modal */}
      <Modal open={!!detail} onClose={() => setDetail(null)} title={detail ? `${detail.supplier.id} — ${detail.supplier.name}` : ''} maxWidth="max-w-3xl">
        {detail && (
          <div className="space-y-4 text-sm">
            <div>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>Pending Incoming Shipments</h4>
              <div className="space-y-2">
                {detail.pending_shipments.map((sh) => (
                  <div key={sh.id} className="sw-elevated flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs" style={tableGridCellStyle}>
                    <div>
                      <span className="font-semibold">{sh.id}</span> • {sh.material_id} ({sh.quantity} units) • ETA {sh.expected_date}
                    </div>
                    <StatusBadge value={sh.status} />
                  </div>
                ))}
                {detail.pending_shipments.length === 0 && (
                  <p className="rounded-xl border px-3 py-4 text-xs" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                    No pending shipments for this supplier.
                  </p>
                )}
              </div>
            </div>

            <div>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                Historical Delivery Records ({detail.delivery_history.length} total)
              </h4>
              <div className="max-h-60 overflow-auto">
                <table className="w-full min-w-[700px] border-collapse text-left text-xs">
                  <thead style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                    <tr>
                      <th className="border px-2.5 py-2" style={tableGridCellStyle}>Material</th>
                      <th className="border px-2.5 py-2" style={tableGridCellStyle}>Promised</th>
                      <th className="border px-2.5 py-2" style={tableGridCellStyle}>Actual</th>
                      <th className="border px-2.5 py-2" style={tableGridCellStyle}>Qty</th>
                      <th className="border px-2.5 py-2" style={tableGridCellStyle}>Delay</th>
                      <th className="border px-2.5 py-2" style={tableGridCellStyle}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.delivery_history.map((h) => (
                      <tr key={h.id} className="hover:bg-slate-500/5">
                        <td className="border px-2.5 py-2" style={tableGridCellStyle}>{h.material_id}</td>
                        <td className="border px-2.5 py-2 tabular-nums" style={tableGridCellStyle}>{h.promised_date}</td>
                        <td className="border px-2.5 py-2 tabular-nums" style={tableGridCellStyle}>{h.actual_date}</td>
                        <td className="border px-2.5 py-2 tabular-nums" style={tableGridCellStyle}>{h.quantity}</td>
                        <td className="border px-2.5 py-2 tabular-nums" style={tableGridCellStyle}>{h.delay_days}d</td>
                        <td className="border px-2.5 py-2" style={tableGridCellStyle}><StatusBadge value={h.status} /></td>
                      </tr>
                    ))}
                    {detail.delivery_history.length === 0 && (
                      <tr>
                        <td colSpan={6} className="border px-3 py-6 text-center" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                          No delivery history is available.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
