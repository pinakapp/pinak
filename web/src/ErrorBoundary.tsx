import { Component, createRef, type ErrorInfo, type ReactNode } from 'react';
import { t } from './texts';

// Fehlergrenze: stürzt eine Komponente beim Zeichnen ab, bleibt die App nicht weiß, sondern zeigt einen Hinweis mit „Neu laden“
// und meldet den Fehler ans Server-Protokoll (POST /api/client-errors). Bereiche: app = ganze Oberfläche, view = Board/Zeiten/Startseite,
// card = Kartendialog (schließen führt zurück ins Board). Fehler in Ereignis-Handlern und Promises fängt React hier nicht.
export type CrashArea = 'app' | 'view' | 'card';
const sent = new Set<string>(); // je Seitenaufruf jeden Fehler nur einmal melden (StrictMode, Neuversuch)

export function reportCrash(area: CrashArea, e: unknown, component?: string | null) {
  const err = e instanceof Error ? e : new Error(String(e)), key = `${area}|${err.message}`;
  if (sent.has(key)) return; sent.add(key);
  fetch('/api/client-errors', {
    method: 'POST', credentials: 'same-origin', keepalive: true,
    headers: { 'content-type': 'application/json', 'x-requested-with': 'pinak' },
    body: JSON.stringify({ area, message: err.message || err.name, stack: err.stack, component: component ?? undefined, path: location.pathname, version: __APP_VERSION__ }),
  }).catch(() => {});
}

type Props = { area: CrashArea; children: ReactNode; onClose?: () => void; onHome?: () => void };
export class ErrorBoundary extends Component<Props, { error: boolean }> {
  state = { error: false };
  btn = createRef<HTMLButtonElement>();
  static getDerivedStateFromError() { return { error: true }; }
  componentDidCatch(e: unknown, info: ErrorInfo) { console.error(e); reportCrash(this.props.area, e, info.componentStack); }
  // Esc schließt beim Kartendialog wie dort üblich, auch wenn der Fokus noch außerhalb liegt (abgebauter Dialog)
  esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); this.props.onClose?.(); } };
  componentDidUpdate(_: Props, prev: { error: boolean }) {
    if (!this.state.error || prev.error) return;
    this.btn.current?.focus();
    if (this.props.area === 'card') addEventListener('keydown', this.esc, true);
  }
  componentWillUnmount() { removeEventListener('keydown', this.esc, true); }
  render() {
    if (!this.state.error) return this.props.children;
    const { area, onClose, onHome } = this.props;
    const H = area === 'card' ? 'h2' : 'h1'; // ohne Board fehlt sonst eine Überschrift erster Ebene
    const box = (
      <div role="alert" className="w-full max-w-md rounded-2xl bg-white p-6 text-zinc-900 shadow-xl ring-1 ring-black/5 dark:bg-zinc-900 dark:text-zinc-100 dark:ring-white/10">
        <H className="text-lg font-semibold">{t('crash.title')}</H>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{t('crash.text')}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <button ref={this.btn} type="button" autoFocus className="min-h-11 rounded-lg bg-brand-600 px-4 py-2 sm:min-h-0 text-sm font-medium text-white hover:bg-brand-700" onClick={() => location.reload()}>{t('common.reload')}</button>
          {onClose && <button type="button" className="min-h-11 rounded-lg px-4 py-2 text-sm font-medium ring-1 sm:min-h-0 ring-zinc-300 hover:bg-zinc-100 dark:ring-zinc-600 dark:hover:bg-zinc-800" onClick={onClose}>{t('crash.closeCard')}</button>}
          {onHome && <button type="button" className="min-h-11 rounded-lg px-4 py-2 text-sm font-medium ring-1 sm:min-h-0 ring-zinc-300 hover:bg-zinc-100 dark:ring-zinc-600 dark:hover:bg-zinc-800" onClick={onHome}>{t('crash.home')}</button>}
        </div>
      </div>
    );
    // Kartendialog: als Ebene über dem Board (Klick daneben und Esc schließen wie beim Dialog); sonst die ganze Fläche
    return area === 'card'
      ? <div data-crash={area} className="fixed inset-0 z-50 grid place-items-center bg-black/55 p-4" onMouseDown={e => e.target === e.currentTarget && onClose?.()}>{box}</div>
      : <div data-crash={area} className={`grid place-items-center bg-zinc-100 p-4 dark:bg-zinc-950 ${area === 'app' ? 'min-h-dvh' : 'h-full min-h-dvh'}`}>{box}</div>;
  }
}
