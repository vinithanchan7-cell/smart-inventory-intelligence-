import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppProvider } from './context/AppContext';
import { Layout } from './components/Layout';

const ExecutiveOverview = lazy(() =>
  import('./pages/ExecutiveOverview').then((module) => ({ default: module.ExecutiveOverview })),
);
const InventoryIntelligence = lazy(() =>
  import('./pages/InventoryIntelligence').then((module) => ({ default: module.InventoryIntelligence })),
);
const OrdersBacklog = lazy(() =>
  import('./pages/OrdersBacklog').then((module) => ({ default: module.OrdersBacklog })),
);
const AllocationCenter = lazy(() =>
  import('./pages/AllocationCenter').then((module) => ({ default: module.AllocationCenter })),
);
const AIAgentPage = lazy(() =>
  import('./pages/AIAgentPage').then((module) => ({ default: module.AIAgentPage })),
);
const PurchaseOrders = lazy(() =>
  import('./pages/PurchaseOrders').then((module) => ({ default: module.PurchaseOrders })),
);
const AlertsEvents = lazy(() =>
  import('./pages/AlertsEvents').then((module) => ({ default: module.AlertsEvents })),
);
const SuppliersPage = lazy(() =>
  import('./pages/SuppliersPage').then((module) => ({ default: module.SuppliersPage })),
);
const SimulatorPage = lazy(() =>
  import('./pages/SimulatorPage').then((module) => ({ default: module.SimulatorPage })),
);
const AuditTrailPage = lazy(() =>
  import('./pages/AuditTrailPage').then((module) => ({ default: module.AuditTrailPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })),
);

export function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <Layout>
          <Suspense
            fallback={
              <div role="status" className="flex min-h-[50vh] items-center justify-center text-sm text-slate-500">
                Loading page...
              </div>
            }
          >
            <Routes>
              <Route path="/" element={<ExecutiveOverview />} />
              <Route path="/inventory" element={<InventoryIntelligence />} />
              <Route path="/orders" element={<OrdersBacklog />} />
              <Route path="/allocations" element={<AllocationCenter />} />
              <Route path="/agent" element={<AIAgentPage />} />
              <Route path="/purchase-orders" element={<PurchaseOrders />} />
              <Route path="/alerts-events" element={<AlertsEvents />} />
              <Route path="/suppliers" element={<SuppliersPage />} />
              <Route path="/simulator" element={<SimulatorPage />} />
              <Route path="/audit" element={<AuditTrailPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Routes>
          </Suspense>
        </Layout>
      </BrowserRouter>
    </AppProvider>
  );
}

export default App;
