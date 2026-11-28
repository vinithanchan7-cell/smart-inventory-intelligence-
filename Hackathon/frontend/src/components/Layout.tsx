import React, { useEffect, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertOctagon,
  Bell,
  Boxes,
  ClipboardCheck,
  Factory,
  FlaskConical,
  GitMerge,
  History,
  LayoutDashboard,
  Menu,
  Moon,
  PackageSearch,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sparkles,
  Settings,
  ShoppingCart,
  Sun,
  Truck,
  X,
} from 'lucide-react';
import { type DemoRole, useApp } from '../context/AppContext';
import { ToastBanner } from './UI';

const NAV_SECTIONS = [
  {
    label: 'Overview',
    items: [{ to: '/', label: 'Executive Overview', icon: LayoutDashboard }],
  },
  {
    label: 'Operations',
    items: [
      { to: '/inventory', label: 'Inventory Intelligence', icon: Boxes },
      { to: '/orders', label: 'Orders & Backlog', icon: PackageSearch },
      { to: '/allocations', label: 'Allocation Center', icon: GitMerge },
      { to: '/purchase-orders', label: 'Purchase Orders', icon: ShoppingCart },
      { to: '/suppliers', label: 'Suppliers', icon: Truck },
    ],
  },
  {
    label: 'Intelligence',
    items: [
      { to: '/agent', label: 'AI Agent Control Center', icon: Sparkles },
      { to: '/simulator', label: 'What-If Simulator', icon: FlaskConical },
      { to: '/alerts-events', label: 'Alerts & Events', icon: AlertOctagon },
    ],
  },
  {
    label: 'Administration',
    items: [
      { to: '/audit', label: 'Audit Trail', icon: History },
      { to: '/settings', label: 'Settings & Data', icon: Settings },
    ],
  },
];

const NAV_ITEMS = NAV_SECTIONS.flatMap((section) => section.items);

export const StockWiseLogo: React.FC = () => (
  <div className="flex items-center gap-2.5">
    <div className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600">
      <Factory className="h-5 w-5 text-white" strokeWidth={2.2} />
      <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-sidebar)] bg-emerald-400" />
    </div>
    <div className="leading-tight">
      <div className="flex items-center gap-1.5">
        <span className="text-base font-extrabold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          STOCKWISE
        </span>
        <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-bold text-cyan-400">
          AI
        </span>
      </div>
      <p className="text-[10px] font-medium tracking-wide" style={{ color: 'var(--text-muted)' }}>
        Smart Inventory Intelligence
      </p>
    </div>
  </div>
);

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem('stockwise-sidebar-collapsed') === 'true',
  );
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const {
    role,
    setRole,
    identity,
    theme,
    toggleTheme,
    globalSearch,
    setGlobalSearch,
    activeAlertCount,
    feedStatus,
    toast,
  } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const currentPage = NAV_ITEMS.find((item) => item.to === location.pathname);
  const currentSection = NAV_SECTIONS.find((section) =>
    section.items.some((item) => item.to === location.pathname),
  );

  useEffect(() => {
    localStorage.setItem('stockwise-sidebar-collapsed', String(sidebarCollapsed));
  }, [sidebarCollapsed]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!globalSearch.trim()) return;
    const query = globalSearch.trim().toUpperCase();
    if (query.startsWith('ORD-')) {
      navigate('/orders');
    } else if (query.startsWith('MAT-')) {
      navigate('/inventory');
    } else {
      navigate('/orders');
    }
    setMobileSearchOpen(false);
  };

  const renderGlobalSearch = (className: string) => (
    <form onSubmit={handleSearchSubmit} role="search" className={`relative ${className}`}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
      <input
        type="text"
        value={globalSearch}
        onChange={(e) => setGlobalSearch(e.target.value)}
        placeholder="Search orders, materials, customers..."
        aria-label="Search orders, materials, and customers"
        className="sw-input w-full rounded-xl py-2 pl-9 pr-9 text-sm"
      />
      {globalSearch && (
        <button
          type="button"
          onClick={() => setGlobalSearch('')}
          aria-label="Clear search"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 hover:bg-slate-500/10"
          style={{ color: 'var(--text-muted)' }}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </form>
  );

  return (
    <div className="flex min-h-screen" style={{ backgroundColor: 'var(--bg-app)' }}>
      <a
        href="#main-content"
        className="sr-only z-[60] rounded-md bg-white px-3 py-2 text-sm font-semibold text-blue-700 focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to content
      </a>
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`sw-navigation fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r shadow-xl transition-[width,transform] duration-200 lg:translate-x-0 lg:shadow-none ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        } ${sidebarCollapsed ? 'lg:w-20' : 'lg:w-64'}`}
        style={{ backgroundColor: 'var(--bg-sidebar)', borderColor: 'var(--border-subtle)' }}
      >
        <div
          className={`flex h-16 shrink-0 items-center border-b ${
            sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-4'
          }`}
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className={sidebarCollapsed ? 'lg:hidden' : ''}>
            <StockWiseLogo />
          </div>
          {sidebarCollapsed && (
            <div className="hidden h-9 w-9 items-center justify-center rounded-xl bg-blue-600 lg:flex" aria-hidden="true">
              <Factory className="h-5 w-5 text-white" strokeWidth={2.2} />
            </div>
          )}
          <button
            type="button"
            aria-label="Close navigation"
            className="rounded-lg p-2 hover:bg-slate-500/10 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          >
            <X className="h-5 w-5" style={{ color: 'var(--text-secondary)' }} />
          </button>
        </div>

        <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto px-3 py-3">
          {NAV_SECTIONS.map((section, sectionIndex) => (
            <section key={section.label} className={sectionIndex === 0 ? '' : 'mt-4'}>
              <h2 className={`mb-1.5 px-3 text-[11px] font-bold uppercase tracking-[0.14em] ${sidebarCollapsed ? 'lg:sr-only' : ''}`} style={{ color: 'var(--text-muted)' }}>
                {section.label}
              </h2>
              <div className="space-y-1">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/'}
                      onClick={() => setSidebarOpen(false)}
                      title={sidebarCollapsed ? item.label : undefined}
                      className={({ isActive }) =>
                        `group relative flex min-h-10 items-center justify-between rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-colors ${
                          sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''
                        } ${
                          isActive
                            ? 'border-blue-400/25 bg-blue-500/15 text-blue-100'
                            : 'border-transparent hover:bg-slate-500/10'
                        }`
                      }
                      style={({ isActive }) => (isActive ? undefined : { color: 'var(--text-secondary)' })}
                    >
                      {({ isActive }) => (
                        <>
                          <span
                            aria-hidden="true"
                            className={`absolute bottom-2 left-0 top-2 w-0.5 rounded-r-full ${isActive ? 'bg-teal-400' : 'bg-transparent'}`}
                          />
                          <span className={`flex min-w-0 items-center gap-2.5 ${sidebarCollapsed ? 'lg:gap-0' : ''}`}>
                            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${isActive ? 'bg-blue-500/15' : 'group-hover:bg-slate-500/10'}`}>
                              <Icon className={`h-4 w-4 ${isActive ? 'text-blue-300' : ''}`} />
                            </span>
                            <span className={`truncate ${sidebarCollapsed ? 'lg:hidden' : ''}`}>{item.label}</span>
                          </span>
                          {item.to === '/alerts-events' && activeAlertCount > 0 && (
                            <span className={`ml-2 shrink-0 rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-bold tabular-nums text-rose-300 ${sidebarCollapsed ? 'lg:absolute lg:right-1 lg:top-1 lg:ml-0 lg:px-1.5' : ''}`}>
                              {activeAlertCount > 99 ? '99+' : activeAlertCount}
                            </span>
                          )}
                        </>
                      )}
                    </NavLink>
                  );
                })}
              </div>
            </section>
          ))}
        </nav>

        <div className={`border-t p-3 ${sidebarCollapsed ? 'lg:px-2' : ''}`} style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="sw-elevated rounded-xl p-3" aria-label={`Telemetry feed status: ${feedStatus}`}>
            <div className="flex items-center justify-between text-xs">
              <span className={`flex items-center gap-1.5 font-medium ${sidebarCollapsed ? 'lg:justify-center' : ''}`} style={{ color: 'var(--text-secondary)' }}>
                <Activity className="h-3.5 w-3.5 text-blue-300" />
                <span className={sidebarCollapsed ? 'lg:hidden' : ''}>Telemetry Feed</span>
              </span>
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold ${sidebarCollapsed ? 'lg:hidden' : ''}`} style={{
                backgroundColor: feedStatus === 'HEALTHY' ? 'rgba(16,185,129,0.12)' : feedStatus === 'DEGRADED' ? 'rgba(245,158,11,0.12)' : 'rgba(244,63,94,0.12)',
                color: feedStatus === 'HEALTHY' ? '#34d399' : feedStatus === 'DEGRADED' ? '#fbbf24' : '#fb7185',
              }}>
                <span className={`h-1.5 w-1.5 rounded-full ${feedStatus === 'HEALTHY' ? 'bg-emerald-400' : feedStatus === 'DEGRADED' ? 'bg-amber-400' : 'bg-rose-400'}`} />
                {feedStatus}
              </span>
            </div>
            <p className={`mt-1.5 text-[11px] ${sidebarCollapsed ? 'lg:hidden' : ''}`} style={{ color: 'var(--text-muted)' }}>
              Ingested event health
            </p>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className={`flex min-w-0 flex-1 flex-col ${sidebarCollapsed ? 'lg:ml-20' : 'lg:ml-64'}`}>
        {/* Top Bar */}
        <header
          className="sticky top-0 z-30 border-b px-3 backdrop-blur-md sm:px-5 lg:px-6"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex h-16 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
              <button
                onClick={() => setSidebarOpen(true)}
                type="button"
                aria-label="Open navigation"
                className="rounded-lg p-2 hover:bg-slate-500/10 lg:hidden"
              >
                <Menu className="h-5 w-5" style={{ color: 'var(--text-primary)' }} />
              </button>
              <button
                onClick={() => setSidebarCollapsed((collapsed) => !collapsed)}
                type="button"
                aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                aria-expanded={!sidebarCollapsed}
                title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                className="hidden rounded-lg p-2 text-slate-600 transition hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-500 lg:inline-flex dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
              </button>
              <div className="hidden min-w-0 sm:block" aria-label="Current section">
                <p className="truncate text-[10px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-muted)' }}>
                  Workspace <span aria-hidden="true">/</span> {currentSection?.label ?? 'Operations'}
                </p>
                <p className="truncate text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{currentPage?.label ?? 'Operations'}</p>
              </div>
              {renderGlobalSearch('hidden w-[min(32vw,360px)] min-w-[240px] xl:block')}
            </div>

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              <button
                onClick={() => setMobileSearchOpen((open) => !open)}
                type="button"
                aria-label={mobileSearchOpen ? 'Close search' : 'Open search'}
                aria-expanded={mobileSearchOpen}
                className="rounded-xl border p-2 transition hover:border-cyan-500/40 xl:hidden"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
              >
                {mobileSearchOpen ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
              </button>

              <label className="flex items-center gap-1.5 rounded-xl border px-2 py-1.5 sm:gap-2 sm:px-2.5" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}>
                <ClipboardCheck className="hidden h-4 w-4 text-cyan-400 sm:block" />
                <span className="hidden text-[10px] font-medium uppercase tracking-wide sm:inline" style={{ color: 'var(--text-muted)' }}>View as</span>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as DemoRole)}
                  aria-label="View as role"
                  className="max-w-[108px] bg-transparent text-[10px] font-semibold focus:outline-none sm:max-w-[150px] sm:text-xs"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <option value="Production Planner">Production Planner</option>
                  <option value="Procurement Manager">Procurement Manager</option>
                  <option value="Factory Manager">Factory Manager</option>
                </select>
              </label>

              <button
                onClick={toggleTheme}
                type="button"
                aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                className="rounded-xl border p-2 transition hover:border-cyan-500/40"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
              >
                {theme === 'dark' ? (
                  <Sun className="h-4 w-4 text-amber-400" />
                ) : (
                  <Moon className="h-4 w-4" style={{ color: 'var(--text-secondary)' }} />
                )}
              </button>

              <button
                onClick={() => navigate('/agent')}
                type="button"
                aria-label={`Open AI Monitor, telemetry ${feedStatus.toLowerCase()}`}
                title={`AI Monitor · Telemetry ${feedStatus}`}
                className="relative inline-flex items-center gap-1.5 rounded-xl border p-2 text-xs font-semibold transition hover:border-cyan-500/40 sm:px-2.5"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
              >
                <Sparkles className="h-4 w-4 text-cyan-600 dark:text-cyan-300" />
                <span className="hidden lg:inline">AI Monitor</span>
                <span className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${feedStatus === 'HEALTHY' ? 'bg-emerald-500' : feedStatus === 'DEGRADED' ? 'bg-amber-500' : 'bg-rose-500'}`} />
              </button>

              <button
                onClick={() => navigate('/alerts-events')}
                type="button"
                aria-label={`View active alerts${activeAlertCount > 0 ? `, ${activeAlertCount} active` : ''}`}
                title={`${activeAlertCount} active alerts`}
                className="relative rounded-xl border p-2 transition hover:border-cyan-500/40"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-elevated)' }}
              >
                <Bell className="h-4 w-4" style={{ color: 'var(--text-primary)' }} />
                {activeAlertCount > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                    {activeAlertCount > 99 ? '99+' : activeAlertCount}
                  </span>
                )}
              </button>

              <div className="flex items-center gap-2 pl-0.5 sm:pl-1">
                <div
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-teal-400 to-cyan-600 text-[10px] font-bold text-slate-950"
                  title={`${identity.name} — ${identity.title}`}
                  aria-label={`${identity.name}, ${identity.title}`}
                >
                  {identity.initials}
                </div>
                <div className="hidden leading-tight xl:block">
                  <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>{identity.name}</p>
                  <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{identity.title}</p>
                </div>
              </div>
            </div>
          </div>

          {mobileSearchOpen && (
            <div className="pb-3 xl:hidden">
              {renderGlobalSearch('w-full')}
            </div>
          )}
        </header>

        <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[1680px] flex-1 p-4 sm:p-5 lg:p-7">
          {children}
        </main>
      </div>

      <ToastBanner toast={toast} />
    </div>
  );
};
