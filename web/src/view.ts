import { useSyncExternalStore } from 'react';

// Ansicht je Board, nur auf diesem Gerät (localStorage, wie die Kartendichte): Board (Standard, kein Eintrag) oder Kalender
export type BoardViewMode = 'board' | 'calendar';
const key = (board: string) => `pinak:view:${board}`, listeners = new Set<() => void>();

export const getView = (board: string): BoardViewMode => { try { return localStorage.getItem(key(board)) === 'calendar' ? 'calendar' : 'board'; } catch { return 'board'; } };
export function setView(board: string, v: BoardViewMode) {
  try { v === 'calendar' ? localStorage.setItem(key(board), 'calendar') : localStorage.removeItem(key(board)); } catch { /* ignorieren */ }
  listeners.forEach(f => f());
}
const subscribe = (f: () => void) => { listeners.add(f); addEventListener('storage', f); return () => { listeners.delete(f); removeEventListener('storage', f); }; };

export function useView(board: string): [BoardViewMode, (v: BoardViewMode) => void] {
  const v = useSyncExternalStore(subscribe, () => getView(board));
  return [v, x => setView(board, x)];
}
