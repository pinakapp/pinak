import { create } from 'zustand';
import { afterSteps, inLayer } from './layers';

// Boards sind per URL (/b/<id>) direkt aufrufbar; die Adresszeile folgt der Auswahl, Zurück/Vor funktionieren
export const fromPath = () => location.pathname.match(/^\/b\/([0-9a-f-]{36})$/i)?.[1] ?? null;
// /teilen: Inhalt aus einer anderen App ablegen (ShareDialog); card = Karte, die das nächste Board gleich öffnen soll (auch per Link /b/<Board>?karte=<Karte>)
export const isShare = () => location.pathname === '/teilen';
export const isTimes = () => location.pathname === '/zeiten'; // Zeitauswertung
const UUID = /^[0-9a-f-]{36}$/i;
export const linkedCard = () => { const k = new URLSearchParams(location.search).get('karte'); return fromPath() && k && UUID.test(k) ? k : null; };
// iOS: Die App vom Home-Bildschirm öffnet nicht start_url, sondern die zuletzt gezeigte Adresse (oder die beim Hinzufügen). Ein Start dort mit /b/<Board> ohne Karte
// gilt deshalb als Start der App (Standard-Board), nicht als Link. Neu laden (VersionLine) und Links zu Karten (Push) bleiben, wie sie sind.
export const IOS_APP_START = (navigator as { standalone?: boolean }).standalone === true && !!fromPath() && !linkedCard()
  && (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type !== 'reload';
export const useUI = create<{ boardId: string | null; share: boolean; times: boolean; card: string | null; open: (id: string | null, replace?: boolean) => void; openTimes: () => void }>(set => ({
  boardId: fromPath(), share: isShare(), times: isTimes(), card: linkedCard(),
  open: (boardId, replace) => {
    const p = boardId ? `/b/${boardId}` : '/';
    if (location.pathname !== p) afterSteps(() => history[replace || inLayer() ? 'replaceState' : 'pushState'](null, '', p));
    set({ boardId, share: false, times: false });
  },
  openTimes: () => { if (location.pathname !== '/zeiten') afterSteps(() => history[inLayer() ? 'replaceState' : 'pushState'](null, '', '/zeiten')); set({ boardId: null, share: false, times: true }); },
}));
addEventListener('popstate', () => useUI.setState({ boardId: fromPath(), share: isShare(), times: isTimes() }));
