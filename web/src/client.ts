import { QueryClient } from '@tanstack/react-query';
// offlineFirst: Abfragen werden auch ohne Netz versucht und schlagen dann sauber fehl, vorhandene Daten bleiben sichtbar
export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5000, networkMode: 'offlineFirst' } } });
