import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { ErrorBoundary } from './ErrorBoundary';
import { queryClient } from './client';
import { persistCache, restoreCache, startSync } from './offline';
import './index.css';

(async () => {
  await restoreCache(); // zuletzt gesehene Daten sofort verfügbar, auch ohne Netz
  persistCache();
  startSync();
  createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={queryClient}><ErrorBoundary area="app"><App /></ErrorBoundary></QueryClientProvider></StrictMode>);
})();

if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  // Tippen auf eine Push-Mitteilung, wenn der Service Worker das Fenster nicht selbst umleiten kann
  navigator.serviceWorker.addEventListener('message', e => { const u = e.data?.type === 'pinak:open' && new URL(e.data.url, location.origin); if (u && u.origin === location.origin) location.href = u.href; });
}
