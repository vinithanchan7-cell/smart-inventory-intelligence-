import React, { useEffect, useState } from 'react';
import { Activity, Check, CheckCheck, RefreshCw, Search, Send, ShieldAlert, WifiOff } from 'lucide-react';
import { api } from '../api';
import { useApp } from '../context/AppContext';
import { PageHeader, StatusBadge } from '../components/UI';

const SAMPLE_PRESETS = {
  STOCK_RECEIVED: {
    event_id: `EVT-${Math.floor(20000 + Math.random() * 70000)}`,
    event_type: 'STOCK_RECEIVED',
    material_id: 'MAT-001',
    quantity: 40,
    timestamp: '2026-11-27T11:15:00',
  },
  SUPPLIER_DELAY: {
    event_id: `EVT-${Math.floor(20000 + Math.random() * 70000)}`,
    event_type: 'SUPPLIER_DELAY',
    supplier_id: 'SUP-001',
    material_id: 'MAT-001',
    delay_days: 2,
    timestamp: '2026-11-27T11:20:00',
  },
  DUPLICATE_TEST: {
    event_id: 'EVT-10001',
    event_type: 'STOCK_RECEIVED',
    material_id: 'MAT-009',
    quantity: 200,
    timestamp: '2026-11-27T11:25:00',
  },
  MALFORMED_TEST: {
    event_id: `EVT-BAD-${Math.floor(100 + Math.random() * 899)}`,
    event_type: 'STOCK_UPDATED',
    material_id: 'MAT-001',
    quantity: -50,
    timestamp: '2026-11-27T11:30:00',
  },
};

const tableGridCellStyle = {
  borderColor: 'color-mix(in srgb, var(--text-secondary) 45%, transparent)',
};

export const AlertsEvents: React.FC = () => {
  const { identity, showToast, refreshHeaderStatus } = useApp();
  const [tab, setTab] = useState<'alerts' | 'events'>('alerts');
  const [alerts, setAlerts] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [feedHealth, setFeedHealth] = useState<any>(null);
  const [sevFilter, setSevFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [alertSearch, setAlertSearch] = useState('');
  const [alertPage, setAlertPage] = useState(1);
  const [eventPage, setEventPage] = useState(1);
  const [jsonInput, setJsonInput] = useState('');

  const load = async () => {
    try {
      const [alRes, evRes] = await Promise.all([
        api.get<{ alerts: any[] }>('/alerts'),
        api.get<{ feed_health: any; events: any[] }>('/events'),
      ]);
      setAlerts(alRes.alerts);
      setEvents(evRes.events);
      setFeedHealth(evRes.feed_health);
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleAlertAction = async (id: string, action: 'acknowledge' | 'resolve') => {
    try {
      await api.post(`/alerts/${id}/${action}`, { actor_name: identity.name, actor_role: identity.role });
      showToast(`Alert ${id} ${action}d.`, 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleIngest = async () => {
    try {
      const parsed = JSON.parse(jsonInput);
      const res = await api.post<any>('/events/ingest', parsed);
      showToast(
        res.status === 'PROCESSED'
          ? `Event ${res.event_id} processed & inventory recalculated.`
          : `Event ${res.event_id} flagged as ${res.status}: ${res.error_message}`,
        res.status === 'PROCESSED' ? 'success' : 'info'
      );
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(`Invalid JSON or ingestion error: ${err.message}`, 'error');
    }
  };

  const handleReplay = async (dbId: number) => {
    try {
      const res = await api.post<any>(`/events/${dbId}/replay`);
      showToast(`Replay result: ${res.result_status}`, res.result_status === 'PROCESSED' ? 'success' : 'info');
      await load();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleFeedToggle = async (mode: 'simulate-failure' | 'recover') => {
    try {
      await api.post(`/events/feed/${mode}`);
      showToast(mode === 'simulate-failure' ? 'Simulated telemetry feed failure!' : 'Telemetry feed recovered to HEALTHY.', mode === 'simulate-failure' ? 'error' : 'success');
      await load();
      await refreshHeaderStatus();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const filteredAlerts = alerts.filter((a) => {
    const query = alertSearch.trim().toLowerCase();
    const searchableText = [a.id, a.alert_type, a.title, a.description, a.recommended_action].join(' ').toLowerCase();
    if (query && !searchableText.includes(query)) return false;
    if (sevFilter && a.severity !== sevFilter) return false;
    if (statusFilter && a.status !== statusFilter) return false;
    return true;
  });
  const activeAlertCount = alerts.filter((a) => a.status === 'ACTIVE').length;
  const criticalAlertCount = alerts.filter((a) => ['CRITICAL', 'HIGH'].includes(a.severity) && a.status !== 'RESOLVED').length;
  const acknowledgedAlertCount = alerts.filter((a) => a.status === 'ACKNOWLEDGED').length;
  const resolvedAlertCount = alerts.filter((a) => a.status === 'RESOLVED').length;
  const pageSize = 10;
  const alertTotalPages = Math.max(1, Math.ceil(filteredAlerts.length / pageSize));
  const currentAlertPage = Math.min(alertPage, alertTotalPages);
  const pagedAlerts = filteredAlerts.slice((currentAlertPage - 1) * pageSize, currentAlertPage * pageSize);
  const alertStart = filteredAlerts.length ? (currentAlertPage - 1) * pageSize + 1 : 0;
  const alertEnd = Math.min(currentAlertPage * pageSize, filteredAlerts.length);
  const eventTotalPages = Math.max(1, Math.ceil(events.length / pageSize));
  const currentEventPage = Math.min(eventPage, eventTotalPages);
  const pagedEvents = events.slice((currentEventPage - 1) * pageSize, currentEventPage * pageSize);
  const eventStart = events.length ? (currentEventPage - 1) * pageSize + 1 : 0;
  const eventEnd = Math.min(currentEventPage * pageSize, events.length);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Proactive Alerts & Event Processing"
        subtitle="Idempotent JSON event pipeline, duplicate/malformed quarantine, feed health monitor & actionable alerts"
        actions={
          <div className="sw-elevated flex rounded-xl p-1">
            <button onClick={() => setTab('alerts')} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${tab === 'alerts' ? 'bg-cyan-500 text-slate-950' : ''}`}>
              Alert Center ({alerts.filter((a) => a.status === 'ACTIVE').length} Active)
            </button>
            <button onClick={() => setTab('events')} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${tab === 'events' ? 'bg-cyan-500 text-slate-950' : ''}`}>
              Event Stream & Feed Health
            </button>
          </div>
        }
      />

      {tab === 'alerts' ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { label: 'Active alerts', count: activeAlertCount, color: 'var(--text-warning)' },
              { label: 'Critical / high open', count: criticalAlertCount, color: 'var(--text-danger)' },
              { label: 'Acknowledged', count: acknowledgedAlertCount, color: 'var(--text-warning)' },
              { label: 'Resolved', count: resolvedAlertCount, color: 'var(--text-success)' },
            ].map((item) => (
              <div key={item.label} className="sw-card p-4">
                <p className="text-xs font-medium" style={{ color: item.color }}>{item.label}</p>
                <p className="mt-1 text-2xl font-bold tabular-nums" style={{ color: item.color }}>{item.count}</p>
              </div>
            ))}
          </div>

          <div className="sw-card flex flex-wrap items-center gap-3 p-4">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={alertSearch}
                onChange={(e) => {
                  setAlertSearch(e.target.value);
                  setAlertPage(1);
                }}
                placeholder="Search alerts by ID, title, type..."
                className="sw-input w-full rounded-xl py-2 pl-9 pr-3 text-sm"
              />
            </div>
            <select
              value={sevFilter}
              onChange={(e) => {
                setSevFilter(e.target.value);
                setAlertPage(1);
              }}
              className="sw-input rounded-xl px-3 py-2 text-xs"
            >
              <option value="">All Severities</option>
              <option value="CRITICAL">Critical</option>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setAlertPage(1);
              }}
              className="sw-input rounded-xl px-3 py-2 text-xs"
            >
              <option value="">All Statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="ACKNOWLEDGED">Acknowledged</option>
              <option value="RESOLVED">Resolved</option>
            </select>
          </div>

          <div className="sw-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1100px] border-collapse text-left text-sm">
                <thead className="text-xs uppercase" style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                  <tr>
                    <th className="border px-3 py-3" style={tableGridCellStyle}>Alert</th>
                    <th className="border px-3 py-3" style={tableGridCellStyle}>Severity</th>
                    <th className="border px-3 py-3" style={tableGridCellStyle}>Status</th>
                    <th className="border px-3 py-3" style={tableGridCellStyle}>Issue</th>
                    <th className="border px-3 py-3" style={tableGridCellStyle}>Recommended action</th>
                    <th className="border px-3 py-3" style={tableGridCellStyle}>Update</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedAlerts.map((a) => (
                    <tr key={a.id} className="align-top hover:bg-slate-500/5">
                      <td className="border px-3 py-3" style={tableGridCellStyle}>
                        <p className="text-xs font-semibold">{a.id}</p>
                        <p className="mt-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>{a.alert_type}</p>
                      </td>
                      <td className="border px-3 py-3" style={tableGridCellStyle}><StatusBadge value={a.severity} /></td>
                      <td className="border px-3 py-3" style={tableGridCellStyle}><StatusBadge value={a.status} /></td>
                      <td className="border px-3 py-3" style={tableGridCellStyle}>
                        <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>{a.title}</p>
                        <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{a.description}</p>
                      </td>
                      <td className="border px-3 py-3 text-xs" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                        {a.recommended_action}
                      </td>
                      <td className="border px-3 py-3" style={tableGridCellStyle}>
                        {a.status !== 'RESOLVED' ? (
                          <div className="flex min-w-[125px] flex-col gap-1.5">
                            {a.status === 'ACTIVE' && (
                              <button onClick={() => handleAlertAction(a.id, 'acknowledge')} className="sw-elevated inline-flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-semibold">
                                <Check className="h-3.5 w-3.5" /> Acknowledge
                              </button>
                            )}
                            <button onClick={() => handleAlertAction(a.id, 'resolve')} className="inline-flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-1.5 text-xs font-semibold" style={{ color: 'var(--text-success)' }}>
                              <CheckCheck className="h-3.5 w-3.5" /> Resolve
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>No action required</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filteredAlerts.length === 0 && (
                    <tr>
                      <td colSpan={6} className="border px-4 py-10 text-center text-sm" style={{ ...tableGridCellStyle, color: 'var(--text-secondary)' }}>
                        No alerts match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
              <span>Showing {alertStart}-{alertEnd} of {filteredAlerts.length} alerts</span>
              <div className="flex items-center gap-2">
                <span>Page {currentAlertPage} of {alertTotalPages}</span>
                <button type="button" disabled={currentAlertPage <= 1} onClick={() => setAlertPage((page) => page - 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Prev</button>
                <button type="button" disabled={currentAlertPage >= alertTotalPages} onClick={() => setAlertPage((page) => page + 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Next</button>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="space-y-6">
          {/* Feed Health Monitor */}
          {feedHealth && (
            <div className="sw-card p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Activity className="h-5 w-5 text-cyan-400" />
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold">Telemetry Feed Health Monitor</h3>
                      <StatusBadge value={feedHealth.status} />
                    </div>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      Last successful update: {feedHealth.minutes_since_update}m ago (stale threshold: {feedHealth.stale_threshold_minutes}m)
                    </p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => handleFeedToggle('simulate-failure')} className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300">
                    <WifiOff className="h-3.5 w-3.5" /> Simulate Feed Failure
                  </button>
                  <button onClick={() => handleFeedToggle('recover')} className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300">
                    <RefreshCw className="h-3.5 w-3.5" /> Trigger Feed Recovery
                  </button>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="sw-elevated rounded-xl p-3">
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Processed</p>
                  <p className="text-xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{feedHealth.events_processed}</p>
                </div>
                <div className="sw-elevated rounded-xl p-3">
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Duplicate Blocked</p>
                  <p className="text-xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{feedHealth.duplicate_events}</p>
                </div>
                <div className="sw-elevated rounded-xl p-3">
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Malformed Quarantined</p>
                  <p className="text-xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{feedHealth.malformed_events}</p>
                </div>
                <div className="sw-elevated rounded-xl p-3">
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Failed</p>
                  <p className="text-xl font-bold tabular-nums" style={{ color: 'var(--text-primary)' }}>{feedHealth.failed_events}</p>
                </div>
              </div>
            </div>
          )}

          {/* JSON Event Ingestion Tester */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
            <div className="sw-card p-5 lg:col-span-2">
              <h3 className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                JSON Event Ingestion API Tester
              </h3>
              <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                Event ingestion runs against live data and may change inventory. Select a preset or enter a payload only when you intend to process it.
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <button
                  onClick={() => setJsonInput(JSON.stringify({ ...SAMPLE_PRESETS.STOCK_RECEIVED, event_id: `EVT-${Math.floor(20000 + Math.random() * 70000)}` }, null, 2))}
                  className="sw-elevated rounded-lg px-2.5 py-1 text-[11px] font-semibold text-emerald-400"
                >
                  +Stock Receipt
                </button>
                <button
                  onClick={() => setJsonInput(JSON.stringify({ ...SAMPLE_PRESETS.SUPPLIER_DELAY, event_id: `EVT-${Math.floor(20000 + Math.random() * 70000)}` }, null, 2))}
                  className="sw-elevated rounded-lg px-2.5 py-1 text-[11px] font-semibold text-amber-400"
                >
                  Supplier Delay
                </button>
                <button
                  onClick={() => setJsonInput(JSON.stringify(SAMPLE_PRESETS.DUPLICATE_TEST, null, 2))}
                  className="sw-elevated rounded-lg px-2.5 py-1 text-[11px] font-semibold text-cyan-400"
                >
                  Duplicate Event
                </button>
                <button
                  onClick={() => setJsonInput(JSON.stringify({ ...SAMPLE_PRESETS.MALFORMED_TEST, event_id: `EVT-BAD-${Math.floor(100 + Math.random() * 899)}` }, null, 2))}
                  className="sw-elevated rounded-lg px-2.5 py-1 text-[11px] font-semibold text-rose-400"
                >
                  Malformed Payload
                </button>
              </div>
              <textarea
                rows={9}
                value={jsonInput}
                onChange={(e) => setJsonInput(e.target.value)}
                placeholder="Select a preset or enter an event JSON payload. Ingestion runs against live data."
                className="sw-input mt-3 w-full rounded-xl p-3 font-mono text-xs"
              />
              <button
                onClick={handleIngest}
                disabled={!jsonInput.trim()}
                className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-teal-500 to-cyan-500 py-2 text-xs font-semibold text-slate-950 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" /> Ingest Event JSON
              </button>
            </div>

            {/* Event Log */}
            <div className="sw-card overflow-hidden lg:col-span-3">
              <div className="border-b px-4 py-3" style={{ borderColor: 'var(--border-subtle)' }}>
                <h3 className="text-sm font-bold">Event Processing Log ({events.length})</h3>
              </div>
              <div className="max-h-[420px] divide-y overflow-y-auto" style={{ borderColor: 'var(--border-subtle)' }}>
                {pagedEvents.map((ev) => (
                  <div key={ev.id} className="flex items-start justify-between gap-3 p-3.5 text-xs">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{ev.event_id}</span>
                        <span className="font-semibold">{ev.event_type}</span>
                        <StatusBadge value={ev.status} />
                      </div>
                      {ev.error_message && (
                        <p className="mt-1 flex items-center gap-1 text-amber-300">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" /> {ev.error_message}
                        </p>
                      )}
                      <p className="mt-1 font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {JSON.stringify(ev.payload)}
                      </p>
                    </div>
                    <button
                      onClick={() => handleReplay(ev.id)}
                      className="sw-elevated shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-cyan-400"
                    >
                      Replay
                    </button>
                  </div>
                ))}
                {events.length === 0 && (
                  <p className="px-4 py-10 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
                    No events have been recorded yet.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-xs" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                <span>Showing {eventStart}-{eventEnd} of {events.length} events</span>
                <div className="flex items-center gap-2">
                  <span>Page {currentEventPage} of {eventTotalPages}</span>
                  <button type="button" disabled={currentEventPage <= 1} onClick={() => setEventPage((page) => page - 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Prev</button>
                  <button type="button" disabled={currentEventPage >= eventTotalPages} onClick={() => setEventPage((page) => page + 1)} className="sw-elevated rounded-lg px-2.5 py-1 disabled:opacity-40">Next</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
