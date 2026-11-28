import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Clock3, History, RefreshCw, Search, ShieldCheck, Users, X } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { PageHeader } from '../components/UI';

type AuditLogEntry = {
  id: number;
  timestamp: string;
  action: string;
  actor_name: string;
  actor_role: string;
  entity_type: string;
  entity_id: string;
  previous_value: string | null;
  new_value: string | null;
  description: string;
};

const PAGE_SIZE = 10;

const tableGridCellStyle = {
  borderColor: 'color-mix(in srgb, var(--text-secondary) 45%, transparent)',
};

const formatTimestamp = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

export const AuditTrailPage: React.FC = () => {
  const { showToast } = useApp();
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [search, setSearch] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [page, setPage] = useState(1);
  const [expandedLogId, setExpandedLogId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const loadLogs = async () => {
    setLoading(true);
    try {
      const response = await api.get<{ logs: AuditLogEntry[] }>('/audit-logs');
      setLogs(response.logs);
    } catch (error: any) {
      showToast(error.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadLogs();
  }, []);

  useEffect(() => {
    setPage(1);
    setExpandedLogId(null);
  }, [search, entityFilter, actionFilter]);

  const entities = Array.from(new Set(logs.map((log) => log.entity_type))).sort();
  const actions = Array.from(new Set(logs.map((log) => log.action))).sort();
  const query = search.trim().toLowerCase();
  const filtered = logs.filter((log) => {
    const searchableText = [
      log.action,
      log.actor_name,
      log.actor_role,
      log.entity_type,
      log.entity_id,
      log.previous_value,
      log.new_value,
      log.description,
    ].join(' ').toLowerCase();

    return (!query || searchableText.includes(query))
      && (!entityFilter || log.entity_type === entityFilter)
      && (!actionFilter || log.action === actionFilter);
  });

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visibleLogs = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const latestLog = logs[0];
  const activeFilters = Boolean(search || entityFilter || actionFilter);
  const summaryCards = [
    {
      label: 'Records loaded',
      value: logs.length.toLocaleString(),
      note: logs.length === 200 ? 'Latest 200 entries' : 'Entries in the ledger',
      icon: History,
    },
    {
      label: 'Action types',
      value: actions.length.toLocaleString(),
      note: 'Distinct recorded actions',
      icon: ShieldCheck,
    },
    {
      label: 'People recorded',
      value: new Set(logs.map((log) => log.actor_name)).size.toLocaleString(),
      note: 'Distinct actors',
      icon: Users,
    },
    {
      label: 'Latest activity',
      value: latestLog ? formatTimestamp(latestLog.timestamp) : '—',
      note: latestLog ? `${latestLog.action.replaceAll('_', ' ')}` : 'No events recorded',
      icon: Clock3,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit Trail"
        subtitle="Review recent system and user activity, who made changes, and what was recorded."
        actions={
          <button
            type="button"
            onClick={() => void loadLogs()}
            disabled={loading}
            className="sw-elevated inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        }
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {summaryCards.map((card) => {
          const MetricIcon = card.icon;
          return (
            <div key={card.label} className="sw-card flex min-w-0 items-start gap-3 p-4">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-500/10 text-teal-400">
                <MetricIcon className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>{card.label}</p>
                <p className="mt-1 truncate text-base font-bold" style={{ color: 'var(--text-primary)' }}>{card.value}</p>
                <p className="mt-1 truncate text-[10px]" style={{ color: 'var(--text-muted)' }}>{card.note}</p>
              </div>
            </div>
          );
        })}
      </div>

      <div className="sw-card p-4">
        <div className="mb-3">
          <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Find an activity</h2>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
            Search across event details, or narrow the list by action and entity.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search action, actor, entity, or details..."
              aria-label="Search audit events"
              className="sw-input w-full rounded-xl py-2 pl-9 pr-3 text-sm"
            />
          </div>
          <select
            value={actionFilter}
            onChange={(event) => setActionFilter(event.target.value)}
            aria-label="Filter by action"
            className="sw-input min-w-[180px] rounded-xl px-3 py-2 text-xs"
          >
            <option value="">All Actions</option>
            {actions.map((action) => <option key={action} value={action}>{action.replaceAll('_', ' ')}</option>)}
          </select>
          <select
            value={entityFilter}
            onChange={(event) => setEntityFilter(event.target.value)}
            aria-label="Filter by entity"
            className="sw-input min-w-[160px] rounded-xl px-3 py-2 text-xs"
          >
            <option value="">All Entities</option>
            {entities.map((entity) => <option key={entity} value={entity}>{entity}</option>)}
          </select>
          {activeFilters && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setActionFilter('');
                setEntityFilter('');
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-semibold"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="h-3.5 w-3.5" /> Clear filters
            </button>
          )}
        </div>
      </div>

      <div className="sw-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <div>
            <h2 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>Activity ledger</h2>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
              {activeFilters
                ? `${filtered.length.toLocaleString()} matching ${filtered.length === 1 ? 'entry' : 'entries'}`
                : `Showing ${logs.length === 200 ? 'the latest 200' : logs.length.toLocaleString()} ${logs.length === 1 ? 'entry' : 'entries'}`}
            </p>
          </div>
          <span className="text-xs tabular-nums" style={{ color: 'var(--text-secondary)' }}>
            Page {currentPage} of {pageCount}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] border-collapse text-left text-xs">
            <thead className="uppercase" style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
              <tr>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Timestamp</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Action</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Actor</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>Entity</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}>What happened</th>
                <th className="border px-3 py-3" style={tableGridCellStyle}><span className="sr-only">Details</span></th>
              </tr>
            </thead>
            <tbody>
              {visibleLogs.map((log) => {
                const isExpanded = expandedLogId === log.id;
                return (
                  <React.Fragment key={log.id}>
                    <tr className="align-top hover:bg-slate-500/5">
                      <td className="whitespace-nowrap border px-3 py-3 tabular-nums" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                        {formatTimestamp(log.timestamp)}
                      </td>
                      <td className="border px-3 py-3" style={tableGridCellStyle}>
                        <span className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg bg-teal-500/10 px-2 py-1 font-semibold" style={{ color: 'var(--text-primary)' }}>
                          <History className="h-3 w-3 shrink-0 text-teal-400" />
                          <span className="truncate">{log.action.replaceAll('_', ' ')}</span>
                        </span>
                      </td>
                      <td className="border px-3 py-3" style={tableGridCellStyle}>
                        <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{log.actor_name}</p>
                        <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>{log.actor_role}</p>
                      </td>
                      <td className="border px-3 py-3" style={tableGridCellStyle}>
                        <p className="font-medium" style={{ color: 'var(--text-primary)' }}>{log.entity_type}</p>
                        <p className="mt-1 font-mono" style={{ color: 'var(--text-secondary)' }}>{log.entity_id}</p>
                      </td>
                      <td className="max-w-[360px] border px-3 py-3" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                        <p className="line-clamp-2 whitespace-normal">{log.description}</p>
                      </td>
                      <td className="border px-3 py-3 text-right" style={tableGridCellStyle}>
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          aria-label={`${isExpanded ? 'Hide' : 'View'} details for ${log.action}`}
                          onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 font-semibold hover:bg-slate-500/10"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                          {isExpanded ? 'Hide' : 'Details'}
                        </button>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr>
                        <td colSpan={6} className="border px-4 py-4" style={tableGridCellStyle}>
                          <p className="mb-3 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>Recorded change</p>
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                            <div className="rounded-lg border p-3" style={{ ...tableGridCellStyle, backgroundColor: 'var(--bg-elevated)' }}>
                              <p className="mb-1 text-[10px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>Previous value</p>
                              <pre className="whitespace-pre-wrap break-words font-sans text-xs" style={{ color: 'var(--text-primary)' }}>{log.previous_value || 'No previous value recorded'}</pre>
                            </div>
                            <div className="rounded-lg border p-3" style={{ ...tableGridCellStyle, backgroundColor: 'var(--bg-elevated)' }}>
                              <p className="mb-1 text-[10px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>New value</p>
                              <pre className="whitespace-pre-wrap break-words font-sans text-xs" style={{ color: 'var(--text-primary)' }}>{log.new_value || 'No new value recorded'}</pre>
                            </div>
                          </div>
                          <p className="mt-3 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{log.description}</p>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {visibleLogs.length === 0 && (
                <tr>
                  <td colSpan={6} className="border px-4 py-12 text-center" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                    <History className="mx-auto mb-2 h-5 w-5" />
                    <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {logs.length === 0 ? 'No audit events recorded yet' : 'No matching activity'}
                    </p>
                    <p className="mt-1">
                      {logs.length === 0 ? 'Events will appear here as changes are made.' : 'Try a different search or clear the selected filters.'}
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t px-4 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            {filtered.length === 0 ? 'No entries to display' : `Showing ${(currentPage - 1) * PAGE_SIZE + 1}–${Math.min(currentPage * PAGE_SIZE, filtered.length)} of ${filtered.length}`}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={currentPage === 1}
              className="sw-elevated rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
              disabled={currentPage >= pageCount}
              className="sw-elevated rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
