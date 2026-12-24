// Mehrfachauswahl: ausgewählte Karten des offenen Boards und der Auswahlmodus (Knopf „Karten auswählen“).
// Eigener kleiner Zustand statt Query; jede Karte liest nur, ob sie selbst ausgewählt ist (Selektor), so zeichnet ein Klick nur die betroffene Karte neu.
import { create } from 'zustand';
import { toast } from './dialogs';
import { t } from './texts';

export const BULK_MAX = 200; // wie der Server (routes/bulk.ts)
type S = { board: string | null; ids: Set<string>; mode: boolean };
export const useSelection = create<S>(() => ({ board: null, ids: new Set(), mode: false }));
const set = useSelection.setState;

export const selBoard = (board: string | null) => set(s => (s.board === board ? s : { board, ids: new Set(), mode: false }));
export function pick(id: string) {
  const s = useSelection.getState(), ids = new Set(s.ids);
  if (ids.has(id)) ids.delete(id);
  else { if (ids.size >= BULK_MAX) { toast(t('select.max', { n: BULK_MAX })); return; } ids.add(id); }
  set({ ids });
}
/** Auswahl leeren; keepMode: der Auswahlmodus bleibt an (Filter geändert) */
export const clearSel = (keepMode = false) => set(s => (!s.ids.size && (keepMode || !s.mode) ? s : { ids: new Set(), mode: keepMode && s.mode }));
export const setMode = (on: boolean) => set(s => ({ mode: on, ids: on ? s.ids : new Set() }));
/** nur noch Karten behalten, die es (sichtbar) gibt */
export const keepSel = (shown: Set<string>) => set(s => { if (![...s.ids].some(id => !shown.has(id))) return s; return { ids: new Set([...s.ids].filter(id => shown.has(id))) }; });
