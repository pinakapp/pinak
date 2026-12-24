import { useEffect, useSyncExternalStore } from 'react';

export type Theme = 'system' | 'light' | 'dark';
const KEY = 'pinak:theme', listeners = new Set<() => void>();
const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

export const getTheme = (): Theme => { try { const t = localStorage.getItem(KEY); return t === 'light' || t === 'dark' ? t : 'system'; } catch { return 'system'; } };
export const isDark = (t: Theme = getTheme()) => t === 'dark' || (t === 'system' && !!mq?.matches);

function apply() {
  const dark = isDark(), r = document.documentElement;
  r.classList.toggle('dark', dark); r.style.colorScheme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#18181b' : '#2563eb');
  listeners.forEach(f => f());
}
export function setTheme(t: Theme) { try { t === 'system' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, t); } catch { /* ignorieren */ } apply(); }

/** Aktuelles Theme und ob es gerade dunkel dargestellt wird; reagiert auch auf Änderungen der Systemeinstellung. */
export function useTheme() {
  const theme = useSyncExternalStore(f => { listeners.add(f); return () => { listeners.delete(f); }; }, getTheme);
  const dark = useSyncExternalStore(f => { listeners.add(f); return () => { listeners.delete(f); }; }, () => isDark());
  useEffect(() => { const f = () => theme === 'system' && apply(); mq?.addEventListener('change', f); return () => mq?.removeEventListener('change', f); }, [theme]);
  return { theme, dark, setTheme };
}
// Nur „dunkel ja/nein“ ohne eigenen Listener auf die Systemeinstellung (für viele Instanzen, zum Beispiel Avatare und Label-Chips auf jeder Karte)
export const useDark = () => useSyncExternalStore(f => { listeners.add(f); return () => { listeners.delete(f); }; }, () => isDark());
export const THEME_LABEL = { system: 'account.themeSystem', light: 'account.themeLight', dark: 'account.themeDark' } as const satisfies Record<Theme, string>; // Schlüssel in texts/de.ts
export const THEME_ICON: Record<Theme, string> = { system: 'monitor', light: 'sun', dark: 'moon' };
