import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Ban,
  Edit3,
  Eye,
  Layers,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { CoPlanningWorkspace } from '../components/CoPlanningWorkspace';
import { Modal, PageHeader, StatusBadge } from '../components/UI';

const tableGridCellStyle = {
  borderColor: 'color-mix(in srgb, var(--text-secondary) 45%, transparent)',
};

export const OrdersBacklog: React.FC = () => {
  const { globalSearch, identity, showToast, refreshHeaderStatus } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<'orders' | 'bom'>('orders');
  const [orders, setOrders] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [materials, setMaterials] = useState<any[]>([]);

  const [search, setSearch] = useState('');
  const riskFilter = searchParams.get('risk') ?? '';
  const [statusFilter, setStatusFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [crdBefore, setCrdBefore] = useState('');
  const [materialFilter, setMaterialFilter] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('');
  const [sortBy, setSortBy] = useState<'crd' | 'priority' | 'delay_days'>('crd');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const [selectedOrder, setSelectedOrder] = useState<any>(null);
  const [planningOrderId, setPlanningOrderId] = useState<string | null>(() => searchParams.get('coplan'));
  const [showAddOrder, setShowAddOrder] = useState(false);
  const [editOrder, setEditOrder] = useState<any>(null);
  const [newOrder, setNewOrder] = useState({
    customer_name: '',
    product_id: 'PRD-001',
    quantity: 10,
    crd: '2026-12-05',
    priority_label: 'HIGH',
  });

  // BOM Management modals
  const [editProduct, setEditProduct] = useState<any>(null);
  const [showAddProduct, setShowAddProduct] = useState(false);
  const [newProd, setNewProd] = useState({
    name: '',
    sku: '',
    category: 'Automation',
    production_duration_days: 3,
    unit_price: 1200,
    bom_items: [{ material_id: 'MAT-001', quantity_per_unit: 2 }],
  });

  const load = async () => {
    try {
      const [ordRes, prodRes, matRes] = await Promise.all([
        api.get<{ orders: any[] }>('/orders'),
        api.get<{ products: any[] }>('/products'),
        api.get<{ materials: any[] }>('/materials'),
      ]);
      setOrders(ordRes.orders);
      setProducts(prodRes.products);
      setMaterials(matRes.materials);
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (globalSearch && globalSearch.toUpperCase().startsWith('ORD-')) {
      setSearch(globalSearch);
      setTab('orders');
    }
  }, [globalSearch]);

  const supplierOptions = useMemo(() => {
    const suppliers = new Map<string, string>();
    materials.forEach((material) => {
      if (material.supplier_id) {
        suppliers.set(material.supplier_id, material.supplier_name || material.supplier_id);
      }
    });
    return Array.from(suppliers, ([id, name]) => ({ id, name }));
  }, [materials]);

  const filteredOrders = useMemo(() => {
    const q = search.toLowerCase();
    return orders
      .filter((o) => {
        if (q && !(o.id + ' ' + o.customer_name + ' ' + o.product_name).toLowerCase().includes(q)) return false;
        if (riskFilter && o.risk_level !== riskFilter) return false;
        if (statusFilter && o.status !== statusFilter) return false;
        if (priorityFilter && o.priority_label !== priorityFilter) return false;
        if (crdBefore && o.crd > crdBefore) return false;
        const affectedMaterials = Array.isArray(o.affected_materials) ? o.affected_materials : [];
        if (materialFilter && !affectedMaterials.some((item: any) => item.material_id === materialFilter)) return false;
        if (supplierFilter && !affectedMaterials.some((item: any) => item.supplier_id === supplierFilter)) return false;
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'priority') return b.priority - a.priority;
        if (sortBy === 'delay_days') return b.delay_days - a.delay_days;
        return a.crd.localeCompare(b.crd);
      });
  }, [orders, search, riskFilter, statusFilter, priorityFilter, crdBefore, materialFilter, supplierFilter, sortBy]);

  const clearFilters = () => {
    setSearch('');
    setStatusFilter('');
    setPriorityFilter('');
    setCrdBefore('');
    setMaterialFilter('');
    setSupplierFilter('');
    setSortBy('crd');
    setPage(1);
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('risk');
      return next;
    });
  };

  const totalPages = Math.max(1, Math.ceil(filteredOrders.length / pageSize));
  const pagedOrders = filteredOrders.slice((page - 1) * pageSize, page * pageSize);

  const openOrderDetail = async (id: string) => {
    try {
      const res = await api.get<any>(`/orders/${id}`);
      setSelectedOrder(res);
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const closeCoPlanning = () => {
    setPlanningOrderId(null);
    if (!searchParams.has('coplan')) return;
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('coplan');
      return next;
    }, { replace: true });
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/orders', {
        ...newOrder,
        actor_name: identity.name,
        actor_role: identity.role,
      });
      setShowAddOrder(false);
      showToast('Order created & deterministic allocation/risk updated.', 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleUpdateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editOrder) return;
    try {
      await api.put(`/orders/${editOrder.id}`, {
        customer_name: editOrder.customer_name,
        quantity: Number(editOrder.quantity),
        crd: editOrder.crd,
        priority_label: editOrder.priority_label,
        actor_name: identity.name,
        actor_role: identity.role,
      });
      setEditOrder(null);
      showToast('Order updated & risks recalculated.', 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleCancelOrder = async (id: string) => {
    try {
      await api.post(`/orders/${id}/cancel`);
      showToast(`Order ${id} cancelled and allocated stock released.`, 'info');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleSaveBomProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editProduct) return;
    try {
      await api.put(`/products/${editProduct.id}`, {
        name: editProduct.name,
        production_duration_days: Number(editProduct.production_duration_days),
        unit_price: Number(editProduct.unit_price),
        bom_items: editProduct.bom_items.map((b: any) => ({
          material_id: b.material_id,
          quantity_per_unit: Number(b.quantity_per_unit),
        })),
      });
      setEditProduct(null);
      showToast('Product BOM updated and order requirements recalculated.', 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/products', newProd);
      setShowAddProduct(false);
      showToast('Product and BOM created.', 'success');
      await load();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Orders, CRD Delivery Risk & Bill of Materials"
        subtitle="Track Customer Request Dates (CRD), projected ship dates, risk explanations, and product BOM requirements"
      />

      <div className="sw-card flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="group"
          aria-label="Order and product views"
          className="sw-elevated flex flex-col gap-1 rounded-xl p-1 sm:w-fit sm:flex-row"
        >
          <button
            type="button"
            aria-pressed={tab === 'orders'}
            onClick={() => setTab('orders')}
            className={`flex min-h-11 items-center justify-between gap-3 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors sm:min-w-[190px] ${
              tab === 'orders' ? 'bg-cyan-600 text-white shadow-sm' : 'hover:bg-slate-500/10'
            }`}
            style={tab === 'orders' ? undefined : { color: 'var(--text-secondary)' }}
          >
            <span>Customer Orders</span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs ${
                tab === 'orders' ? 'bg-white/15 text-white' : 'bg-slate-500/10'
              }`}
              style={tab === 'orders' ? undefined : { color: 'var(--text-primary)' }}
            >
              {orders.length}
            </span>
          </button>
          <button
            type="button"
            aria-pressed={tab === 'bom'}
            onClick={() => setTab('bom')}
            className={`flex min-h-11 items-center justify-between gap-3 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors sm:min-w-[190px] ${
              tab === 'bom' ? 'bg-cyan-600 text-white shadow-sm' : 'hover:bg-slate-500/10'
            }`}
            style={tab === 'bom' ? undefined : { color: 'var(--text-secondary)' }}
          >
            <span>Product BOMs</span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs ${
                tab === 'bom' ? 'bg-white/15 text-white' : 'bg-slate-500/10'
              }`}
              style={tab === 'bom' ? undefined : { color: 'var(--text-primary)' }}
            >
              {products.length}
            </span>
          </button>
        </div>
        {tab === 'orders' ? (
          <button
            type="button"
            onClick={() => setShowAddOrder(true)}
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 sm:w-auto"
          >
            <Plus aria-hidden="true" className="h-4 w-4" />
            Add Order
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setShowAddProduct(true)}
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 sm:w-auto"
          >
            <Plus aria-hidden="true" className="h-4 w-4" />
            Add Product BOM
          </button>
        )}
      </div>

      {tab === 'orders' ? (
        <>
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
                placeholder="Search order ID, customer, product..."
                className="sw-input w-full rounded-xl py-2 pl-9 pr-3 text-sm"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={riskFilter}
                onChange={(e) => {
                  const value = e.target.value;
                  setPage(1);
                  setSearchParams((current) => {
                    const next = new URLSearchParams(current);
                    if (value) next.set('risk', value);
                    else next.delete('risk');
                    return next;
                  });
                }}
                className="sw-input rounded-xl px-3 py-2 text-xs"
              >
                <option value="">All Risk Levels</option>
                <option value="HIGH_RISK">High Risk</option>
                <option value="WATCH">Watch</option>
                <option value="ON_TRACK">On Track</option>
              </select>
              <select value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }} className="sw-input rounded-xl px-3 py-2 text-xs">
                <option value="">All Statuses</option>
                <option value="OPEN">Open</option>
                <option value="IN_PRODUCTION">In Production</option>
                <option value="PARTIAL">Partial</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
              <select value={priorityFilter} onChange={(e) => { setPriorityFilter(e.target.value); setPage(1); }} className="sw-input rounded-xl px-3 py-2 text-xs">
                <option value="">All Priorities</option>
                <option value="CRITICAL">Critical</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
              </select>
              <label className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                CRD on/before
                <input type="date" value={crdBefore} onChange={(e) => { setCrdBefore(e.target.value); setPage(1); }} className="sw-input rounded-xl px-2 py-1.5" />
              </label>
              <select value={materialFilter} onChange={(e) => { setMaterialFilter(e.target.value); setPage(1); }} className="sw-input rounded-xl px-3 py-2 text-xs">
                <option value="">All Materials</option>
                {materials.map((material) => (
                  <option key={material.id} value={material.id}>{material.id} · {material.name}</option>
                ))}
              </select>
              <select value={supplierFilter} onChange={(e) => { setSupplierFilter(e.target.value); setPage(1); }} className="sw-input rounded-xl px-3 py-2 text-xs">
                <option value="">All Suppliers</option>
                {supplierOptions.map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>{supplier.name}</option>
                ))}
              </select>
              <select value={sortBy} onChange={(e) => setSortBy(e.target.value as any)} className="sw-input rounded-xl px-3 py-2 text-xs">
                <option value="crd">Sort: Earliest CRD</option>
                <option value="priority">Sort: Highest Priority</option>
                <option value="delay_days">Sort: Most Delayed</option>
              </select>
              <button type="button" onClick={clearFilters} className="rounded-xl border px-3 py-2 text-xs font-semibold" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                Clear filters
              </button>
            </div>
          </div>

          {/* Orders Table */}
          <div className="sw-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead className="border-b text-xs uppercase" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                  <tr>
                    <th className="border px-2 py-3" style={tableGridCellStyle}>Order / Customer</th>
                    <th className="border px-2 py-3" style={tableGridCellStyle}>Product</th>
                    <th className="border px-2 py-3" style={tableGridCellStyle}>Qty / Alloc</th>
                    <th className="border px-2 py-3" style={tableGridCellStyle}>Coverage</th>
                    <th className="border px-2 py-3" style={tableGridCellStyle}>CRD</th>
                    <th className="border px-2 py-3" style={tableGridCellStyle}>Projected Ship</th>
                    <th className="border px-2 py-3" style={tableGridCellStyle}>Priority</th>
                    <th className="border px-2 py-3" style={tableGridCellStyle}>Risk</th>
                    <th className="border px-2 py-3 text-right" style={tableGridCellStyle}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedOrders.map((o) => (
                    <tr key={o.id} className="hover:bg-slate-500/5">
                      <td className="border px-2 py-3" style={tableGridCellStyle}>
                        <button onClick={() => openOrderDetail(o.id)} className="tabular-nums text-xs font-bold hover:underline" style={{ color: 'var(--text-primary)' }}>
                          {o.id}
                        </button>
                        <p className="font-medium" style={{ color: 'var(--text-primary)' }}>{o.customer_name}</p>
                        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Created {o.order_date}</p>
                      </td>
                      <td className="border px-2 py-3 text-xs" style={tableGridCellStyle}>
                        <p className="font-medium" style={{ color: 'var(--text-primary)' }}>{o.product_name}</p>
                        <p style={{ color: 'var(--text-muted)' }}>{o.product_id} • {o.production_duration_days}d build</p>
                      </td>
                      <td className="border px-2 py-3 tabular-nums text-xs" style={tableGridCellStyle}>
                        <span className="font-bold">{o.allocated_units}</span> / {o.quantity}
                        {o.shortage_units > 0 && (
                          <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>−{o.shortage_units} short</p>
                        )}
                      </td>
                      <td className="border px-2 py-3" style={tableGridCellStyle}>
                        <div className="w-24">
                          <div className="flex justify-between text-[11px]">
                            <span>{o.material_coverage_pct}%</span>
                          </div>
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-700">
                            <div
                              className={`h-full ${
                                o.material_coverage_pct >= 100
                                  ? 'bg-emerald-400'
                                  : o.material_coverage_pct > 0
                                  ? 'bg-amber-400'
                                  : 'bg-rose-500'
                              }`}
                              style={{ width: `${Math.min(100, o.material_coverage_pct)}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="border px-2 py-3 tabular-nums text-xs" style={tableGridCellStyle}>{o.crd}</td>
                      <td className="border px-2 py-3 tabular-nums text-xs" style={tableGridCellStyle}>
                        {o.projected_ship_date ? (
                          <div>
                            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                              {o.projected_ship_date}
                            </span>
                            {o.delay_days > 0 && <p className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>+{o.delay_days}d late</p>}
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1" style={{ color: 'var(--text-secondary)' }} title={o.uncertainty_reason}>
                            <AlertCircle className="h-3.5 w-3.5 text-amber-400" /> Uncertain
                          </span>
                        )}
                      </td>
                      <td className="border px-2 py-3" style={tableGridCellStyle}><StatusBadge value={o.priority_label} tone="neutral" /></td>
                      <td className="border px-2 py-3" style={tableGridCellStyle}>
                        <div className="flex flex-col items-start gap-1">
                          <StatusBadge value={o.risk_level} tone="neutral" />
                          {o.risk_level === 'HIGH_RISK' && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/10 px-1.5 py-0.5 text-[9px] font-bold text-cyan-700 dark:text-cyan-300">
                              <Sparkles aria-hidden="true" className="h-3 w-3" /> AI INSIGHT
                            </span>
                          )}
                          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{o.status}</span>
                        </div>
                      </td>
                      <td className="border px-2 py-3 text-right" style={tableGridCellStyle}>
                        <div className="inline-flex items-center gap-1">
                          {o.risk_level === 'HIGH_RISK' && (
                            <button
                              type="button"
                              onClick={() => setPlanningOrderId(o.id)}
                              title="Review with AI Co-Planning"
                              aria-label={`Review ${o.id} with AI Co-Planning`}
                              className="rounded-lg p-1.5 text-cyan-700 hover:bg-cyan-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 dark:text-cyan-300"
                            >
                              <Sparkles aria-hidden="true" className="h-4 w-4" />
                            </button>
                          )}
                          <button onClick={() => openOrderDetail(o.id)} title="Risk & BOM explanation" className="rounded-lg p-1.5 text-cyan-400 hover:bg-cyan-500/15">
                            <Eye className="h-4 w-4" />
                          </button>
                          <button onClick={() => setEditOrder({ ...o })} title="Edit order" className="rounded-lg p-1.5 hover:bg-slate-500/15" style={{ color: 'var(--text-secondary)' }}>
                            <Edit3 className="h-4 w-4" />
                          </button>
                          {o.status !== 'CANCELLED' && (
                            <button onClick={() => handleCancelOrder(o.id)} title="Cancel order" className="rounded-lg p-1.5 text-rose-400 hover:bg-rose-500/15">
                              <Ban className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between border-t px-4 py-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              <span>Showing {pagedOrders.length} of {filteredOrders.length} orders</span>
              <div className="flex items-center gap-2">
                <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Prev</button>
                <span>Page {page} / {totalPages}</span>
                <button disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Next</button>
              </div>
            </div>
          </div>
        </>
      ) : (
        /* Bill of Materials Tab */
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {products.map((p) => (
            <div key={p.id} className="sw-card p-5">
              <div className="flex items-start justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--border-subtle)' }}>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums text-xs font-bold" style={{ color: 'var(--text-primary)' }}>{p.id}</span>
                    <span className="rounded bg-slate-500/15 px-2 py-0.5 text-[10px] font-semibold" style={{ color: 'var(--text-secondary)' }}>{p.sku}</span>
                  </div>
                  <h3 className="mt-1 text-base font-bold" style={{ color: 'var(--text-primary)' }}>{p.name}</h3>
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {p.category} • Build time: {p.production_duration_days}d • Active orders: {p.active_order_count} ({p.total_ordered_units} units) • BOM Cost: ${p.bom_material_cost}
                  </p>
                </div>
                <button
                  onClick={() => setEditProduct(JSON.parse(JSON.stringify(p)))}
                  className="sw-elevated inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-cyan-400 hover:border-cyan-400/40"
                >
                  <Edit3 className="h-3.5 w-3.5" /> Edit BOM
                </button>
              </div>

              <div className="mt-3 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead style={{ color: 'var(--text-muted)' }}>
                    <tr>
                      <th className="border px-2 py-1.5" style={tableGridCellStyle}>Component</th>
                      <th className="border px-2 py-1.5" style={tableGridCellStyle}>Per Unit</th>
                      <th className="border px-2 py-1.5" style={tableGridCellStyle}>Total Demand</th>
                      <th className="border px-2 py-1.5" style={tableGridCellStyle}>On Hand</th>
                      <th className="border px-2 py-1.5" style={tableGridCellStyle}>Shortage</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.bom_items.map((b: any) => (
                      <tr key={b.material_id}>
                        <td className="border px-2 py-2" style={tableGridCellStyle}>
                          <span className="tabular-nums font-semibold" style={{ color: 'var(--text-primary)' }}>{b.material_id}</span>{' '}
                          <span>{b.material_name}</span>
                        </td>
                        <td className="border px-2 py-2 tabular-nums" style={tableGridCellStyle}>{b.quantity_per_unit} {b.unit}</td>
                        <td className="border px-2 py-2 tabular-nums" style={tableGridCellStyle}>{b.total_order_demand}</td>
                        <td className="border px-2 py-2 tabular-nums" style={tableGridCellStyle}>{b.material_on_hand}</td>
                        <td className="border px-2 py-2 tabular-nums font-bold" style={tableGridCellStyle}>
                          {b.material_shortage > 0 ? `−${b.material_shortage}` : '0'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Order Detail & Risk Explanation Modal */}
      <Modal
        open={!!selectedOrder}
        onClose={() => setSelectedOrder(null)}
        title={selectedOrder ? `Order Risk & Material Breakdown — ${selectedOrder.order.id}` : ''}
        maxWidth="max-w-3xl"
      >
        {selectedOrder && (
          <div className="space-y-5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}>
              <div>
                <p className="text-base font-bold">{selectedOrder.order.customer_name}</p>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {selectedOrder.order.product_name} × {selectedOrder.order.quantity} units • Build Duration: {selectedOrder.order.production_duration_days}d
                </p>
              </div>
              <StatusBadge value={selectedOrder.order.risk_level} size="md" />
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="sw-elevated rounded-xl p-3">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>CRD</p>
                <p className="tabular-nums font-bold">{selectedOrder.order.crd}</p>
              </div>
              <div className="sw-elevated rounded-xl p-3">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Materials Ready</p>
                <p className="tabular-nums font-bold" style={{ color: 'var(--text-primary)' }}>{selectedOrder.order.material_availability_date || 'Uncovered'}</p>
              </div>
              <div className="sw-elevated rounded-xl p-3">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Projected Ship</p>
                <p className="tabular-nums font-bold">{selectedOrder.order.projected_ship_date || 'TBD (Uncertain)'}</p>
              </div>
              <div className="sw-elevated rounded-xl p-3">
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Delay</p>
                <p className="tabular-nums font-bold" style={{ color: 'var(--text-primary)' }}>
                  {selectedOrder.order.delay_days} days
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-cyan-500/25 bg-cyan-500/10 p-3.5 text-xs">
              <p className="font-bold" style={{ color: 'var(--text-primary)' }}>Risk Calculation Explanation</p>
              <p className="mt-1" style={{ color: 'var(--text-primary)' }}>{selectedOrder.order.risk_reason}</p>
              {selectedOrder.order.uncertainty_flag && (
                <p className="mt-1" style={{ color: 'var(--text-secondary)' }}><strong>Uncertainty Note:</strong> {selectedOrder.order.uncertainty_reason}</p>
              )}
              <p className="mt-2 font-semibold" style={{ color: 'var(--text-primary)' }}>Recommended Action: {selectedOrder.order.recommended_action}</p>
            </div>

            <div>
              <h4 className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                <Layers className="h-4 w-4 text-cyan-400" /> BOM Material Allocation Breakdown
              </h4>
              <div className="space-y-2">
                {selectedOrder.allocations.map((a: any) => (
                  <div key={a.material_id} className="sw-elevated rounded-xl p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="tabular-nums text-xs font-bold" style={{ color: 'var(--text-primary)' }}>{a.material_id}</span>{' '}
                        <span className="font-semibold">{a.material_name}</span>
                      </div>
                      <StatusBadge value={a.status} />
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-4 tabular-nums text-xs" style={{ color: 'var(--text-secondary)' }}>
                      <span>Required: {a.required_qty} {a.unit}</span>
                      <span>On-Hand Alloc: {a.allocated_on_hand}</span>
                      <span>Incoming Alloc: {a.allocated_incoming}</span>
                      <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Shortage: {a.shortage_qty}
                      </span>
                    </div>
                    <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>{a.reasoning}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Modal>

      <CoPlanningWorkspace
        orderId={planningOrderId}
        onClose={closeCoPlanning}
      />

      {/* Add Order Modal */}
      <Modal open={showAddOrder} onClose={() => setShowAddOrder(false)} title="Create Customer Order" maxWidth="max-w-lg">
        <form onSubmit={handleCreateOrder} className="grid grid-cols-2 gap-3 text-sm">
          <div className="col-span-2">
            <label className="mb-1 block text-xs font-semibold">Customer Name</label>
            <input value={newOrder.customer_name} onChange={(e) => setNewOrder({ ...newOrder, customer_name: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div className="col-span-2">
            <label className="mb-1 block text-xs font-semibold">Product</label>
            <select value={newOrder.product_id} onChange={(e) => setNewOrder({ ...newOrder, product_id: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2">
              {products.map((p) => <option key={p.id} value={p.id}>{p.id} — {p.name}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Quantity</label>
            <input type="number" min={1} value={newOrder.quantity} onChange={(e) => setNewOrder({ ...newOrder, quantity: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Customer Request Date (CRD)</label>
            <input type="date" value={newOrder.crd} onChange={(e) => setNewOrder({ ...newOrder, crd: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
          </div>
          <div className="col-span-2">
            <label className="mb-1 block text-xs font-semibold">Business Priority</label>
            <select value={newOrder.priority_label} onChange={(e) => setNewOrder({ ...newOrder, priority_label: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2">
              <option value="CRITICAL">CRITICAL</option>
              <option value="HIGH">HIGH</option>
              <option value="MEDIUM">MEDIUM</option>
              <option value="LOW">LOW</option>
            </select>
          </div>
          <div className="col-span-2 mt-2 flex justify-end gap-2">
            <button type="button" onClick={() => setShowAddOrder(false)} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" className="rounded-xl bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950">Create & Allocate</button>
          </div>
        </form>
      </Modal>

      {/* Edit Order Modal */}
      <Modal open={!!editOrder} onClose={() => setEditOrder(null)} title={`Edit Order — ${editOrder?.id || ''}`} maxWidth="max-w-lg">
        {editOrder && (
          <form onSubmit={handleUpdateOrder} className="grid grid-cols-2 gap-3 text-sm">
            <div className="col-span-2">
              <label className="mb-1 block text-xs font-semibold">Customer Name</label>
              <input value={editOrder.customer_name} onChange={(e) => setEditOrder({ ...editOrder, customer_name: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Quantity</label>
              <input type="number" min={1} value={editOrder.quantity} onChange={(e) => setEditOrder({ ...editOrder, quantity: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">CRD</label>
              <input type="date" value={editOrder.crd} onChange={(e) => setEditOrder({ ...editOrder, crd: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div className="col-span-2">
              <label className="mb-1 block text-xs font-semibold">Priority</label>
              <select value={editOrder.priority_label} onChange={(e) => setEditOrder({ ...editOrder, priority_label: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2">
                <option value="CRITICAL">CRITICAL</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
            </div>
            <div className="col-span-2 mt-2 flex justify-end gap-2">
              <button type="button" onClick={() => setEditOrder(null)} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-xl bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950">Save & Recalculate</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Edit BOM Product Modal */}
      <Modal open={!!editProduct} onClose={() => setEditProduct(null)} title={`Edit BOM — ${editProduct?.id || ''}`} maxWidth="max-w-xl">
        {editProduct && (
          <form onSubmit={handleSaveBomProduct} className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="mb-1 block text-xs font-semibold">Product Name</label>
                <input value={editProduct.name} onChange={(e) => setEditProduct({ ...editProduct, name: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Production Duration (days)</label>
                <input type="number" min={1} value={editProduct.production_duration_days} onChange={(e) => setEditProduct({ ...editProduct, production_duration_days: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold">Unit Price ($)</label>
                <input type="number" min={1} value={editProduct.unit_price} onChange={(e) => setEditProduct({ ...editProduct, unit_price: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
              </div>
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between">
                <label className="text-xs font-bold uppercase tracking-wider">BOM Components</label>
                <button
                  type="button"
                  onClick={() =>
                    setEditProduct({
                      ...editProduct,
                      bom_items: [...editProduct.bom_items, { material_id: materials[0]?.id || 'MAT-001', quantity_per_unit: 1 }],
                    })
                  }
                  className="text-xs font-semibold text-cyan-400 hover:underline"
                >
                  + Add Component
                </button>
              </div>
              <div className="space-y-2">
                {editProduct.bom_items.map((b: any, idx: number) => (
                  <div key={idx} className="flex items-center gap-2">
                    <select
                      value={b.material_id}
                      onChange={(e) => {
                        const next = [...editProduct.bom_items];
                        next[idx].material_id = e.target.value;
                        setEditProduct({ ...editProduct, bom_items: next });
                      }}
                      className="sw-input flex-1 rounded-xl px-3 py-1.5 text-xs"
                    >
                      {materials.map((m) => (
                        <option key={m.id} value={m.id}>{m.id} — {m.name}</option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min={0.1}
                      step="0.1"
                      value={b.quantity_per_unit}
                      onChange={(e) => {
                        const next = [...editProduct.bom_items];
                        next[idx].quantity_per_unit = Number(e.target.value);
                        setEditProduct({ ...editProduct, bom_items: next });
                      }}
                      className="sw-input w-24 rounded-xl px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const next = editProduct.bom_items.filter((_: any, i: number) => i !== idx);
                        setEditProduct({ ...editProduct, bom_items: next });
                      }}
                      className="p-1.5 text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditProduct(null)} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-xl bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950">Save BOM & Recalculate</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Add Product Modal */}
      <Modal open={showAddProduct} onClose={() => setShowAddProduct(false)} title="Create Product & BOM" maxWidth="max-w-lg">
        <form onSubmit={handleCreateProduct} className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <label className="mb-1 block text-xs font-semibold">Product Name</label>
              <input value={newProd.name} onChange={(e) => setNewProd({ ...newProd, name: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">SKU</label>
              <input value={newProd.sku} onChange={(e) => setNewProd({ ...newProd, sku: e.target.value })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">Build Duration (days)</label>
              <input type="number" min={1} value={newProd.production_duration_days} onChange={(e) => setNewProd({ ...newProd, production_duration_days: Number(e.target.value) })} className="sw-input w-full rounded-xl px-3 py-2" required />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Primary BOM Material</label>
            <div className="flex gap-2">
              <select
                value={newProd.bom_items[0].material_id}
                onChange={(e) => setNewProd({ ...newProd, bom_items: [{ ...newProd.bom_items[0], material_id: e.target.value }] })}
                className="sw-input flex-1 rounded-xl px-3 py-2 text-xs"
              >
                {materials.map((m) => <option key={m.id} value={m.id}>{m.id} — {m.name}</option>)}
              </select>
              <input
                type="number"
                min={1}
                value={newProd.bom_items[0].quantity_per_unit}
                onChange={(e) => setNewProd({ ...newProd, bom_items: [{ ...newProd.bom_items[0], quantity_per_unit: Number(e.target.value) }] })}
                className="sw-input w-24 rounded-xl px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowAddProduct(false)} className="sw-elevated rounded-xl px-4 py-2 text-xs font-semibold">Cancel</button>
            <button type="submit" className="rounded-xl bg-teal-500 px-4 py-2 text-xs font-semibold text-slate-950">Create Product</button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
