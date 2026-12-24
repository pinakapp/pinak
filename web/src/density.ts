import { useSyncExternalStore } from 'react';

// Kartendichte je Board, nur auf diesem Gerät (localStorage, nicht auf dem Server); kein Eintrag = Normal
export type Density = 'normal' | 'compact';
const key = (board: string) => `pinak:density:${board}`, listeners = new Set<() => void>();

export const getDensity = (board: string): Density => { try { return localStorage.getItem(key(board)) === 'compact' ? 'compact' : 'normal'; } catch { return 'normal'; } };
export function setDensity(board: string, d: Density) {
  try { d === 'compact' ? localStorage.setItem(key(board), 'compact') : localStorage.removeItem(key(board)); } catch { /* ignorieren */ }
  listeners.forEach(f => f());
}
// „storage“: andere Tabs ziehen mit
const subscribe = (f: () => void) => { listeners.add(f); addEventListener('storage', f); return () => { listeners.delete(f); removeEventListener('storage', f); }; };

export function useDensity(board: string): [Density, (d: Density) => void] {
  const d = useSyncExternalStore(subscribe, () => getDensity(board));
  return [d, v => setDensity(board, v)];
}
