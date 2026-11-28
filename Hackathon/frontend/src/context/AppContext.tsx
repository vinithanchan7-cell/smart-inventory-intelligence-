import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from '../api';

export type DemoRole = 'Production Planner' | 'Procurement Manager' | 'Factory Manager';

export interface RoleIdentity {
  role: DemoRole;
  name: string;
  title: string;
  initials: string;
}

export const ROLE_IDENTITIES: Record<DemoRole, RoleIdentity> = {
  'Production Planner': {
    role: 'Production Planner',
    name: 'Varun Raj',
    title: 'Lead Production Planner',
    initials: 'VR',
  },
  'Procurement Manager': {
    role: 'Procurement Manager',
    name: 'Marcus Chen',
    title: 'Strategic Procurement Lead',
    initials: 'MC',
  },
  'Factory Manager': {
    role: 'Factory Manager',
    name: 'Sarah Jenkins',
    title: 'VP Plant Operations',
    initials: 'SJ',
  },
};

interface AppContextValue {
  role: DemoRole;
  setRole: (r: DemoRole) => void;
  identity: RoleIdentity;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  globalSearch: string;
  setGlobalSearch: (s: string) => void;
  activeAlertCount: number;
  feedStatus: string;
  refreshHeaderStatus: () => Promise<void>;
  toast: { message: string; type: 'success' | 'error' | 'info' } | null;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const AppContext = createContext<AppContextValue | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [role, setRole] = useState<DemoRole>('Production Planner');
  const [theme, setTheme] = useState<'dark' | 'light'>('light');
  const [globalSearch, setGlobalSearch] = useState('');
  const [activeAlertCount, setActiveAlertCount] = useState(0);
  const [feedStatus, setFeedStatus] = useState('HEALTHY');
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  }, []);

  const refreshHeaderStatus = useCallback(async () => {
    try {
      const [alertsRes, eventsRes] = await Promise.all([
        api.get<{ alerts: any[] }>('/alerts?status=ACTIVE'),
        api.get<{ feed_health: { status: string } }>('/events'),
      ]);
      setActiveAlertCount(alertsRes.alerts.length);
      setFeedStatus(eventsRes.feed_health.status);
    } catch {
      // backend may still be starting
    }
  }, []);

  useEffect(() => {
    void refreshHeaderStatus();
    const t = setInterval(refreshHeaderStatus, 25000);
    return () => clearInterval(t);
  }, [refreshHeaderStatus]);

  return (
    <AppContext.Provider
      value={{
        role,
        setRole,
        identity: ROLE_IDENTITIES[role],
        theme,
        toggleTheme: () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark')),
        globalSearch,
        setGlobalSearch,
        activeAlertCount,
        feedStatus,
        refreshHeaderStatus,
        toast,
        showToast,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
