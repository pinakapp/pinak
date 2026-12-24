import { DOMAttributes, ReactNode, useEffect, useRef, useState } from 'react';
import { confirmOpen, toast } from './dialogs';
import { useBackLayer } from './layers';
import { LOCALE, t, type PlainKey } from './texts';
import { attId, attUrl } from './attRef';
import { isDark, useDark } from './theme';
export type Label = { id: string; name: string; color: string; pos?: number | null; uses?: number; archived?: number; groupId?: string | null }; // uses zählt archivierte Karten mit
// Label-Gruppe; exclusive = höchstens ein Label je Karte (im Kartendialog mit Chip „keins“)
export type LabelGroup = { id: string; name: string; exclusive: boolean; pos: number };
// Labels nach Gruppen gegliedert (Reihenfolge wie vom Server; Labels ohne Gruppe zuletzt, Gruppe null)
export const byGroup = (labels: Label[], groups: LabelGroup[]) => [...groups.map(g => ({ g: g as LabelGroup | null, ls: labels.filter(l => l.groupId === g.id) })), { g: null, ls: labels.filter(l => !l.groupId || !groups.some(g => g.id === l.groupId)) }];
export type List = { id: string; name: string; pos: number; done?: boolean; archived?: number }; // archived: Karten dieser Liste im Archiv
// Sortierung einer Liste nur für mich (Ansicht, die gespeicherte Reihenfolge bleibt): nach Fälligkeit, Karten ohne Fälligkeit immer am Ende, sonst eigene Reihenfolge
export type ListSort = 'due_asc' | 'due_desc';
export const SORT_TEXT: Record<ListSort, PlainKey> = { due_asc: 'list.sortedAsc', due_desc: 'list.sortedDesc' }; // Schlüssel in texts/de.ts
export const sortCards = <T extends { pos: number; due: string | null }>(cs: T[], sort?: ListSort | null) => [...cs].sort((a, b) => {
  if (sort && (a.due || b.due)) { if (!a.due) return 1; if (!b.due) return -1; const d = Date.parse(a.due) - Date.parse(b.due); if (d) return sort === 'due_asc' ? d : -d; }
  return a.pos - b.pos;
});
export type Card = { id: string; listId: string; title: string; pos: number; due: string | null; dueDone: boolean; doneFrom?: string | null; labelIds: string[]; chkTotal: number; chkDone: number; atts: number; tasks: { id: string; text: string; done: boolean }[]; memberIds: string[]; timeSec: number; running: { userId: string; startedAt: string }[]; images: string[]; nimg: number; files: number; hasDesc: boolean; excerpt: string; comments?: number; repeat?: boolean; refs?: number };
// Personen im Board: Bearbeiter und Betrachter haben einen Eintrag im Board, die Projektleitung (lead) ist ohne Eintrag in allen Boards ihres Projekts
export type Member = { userId: string; name: string; email?: string | null; role: 'viewer' | 'editor' | 'lead'; color?: number | null; avatar?: string | null; service?: boolean }; // service: Dienstkonto („Anbindung“)
export const ROLES: Record<string, PlainKey> = { editor: 'project.editor', viewer: 'project.viewer' }; // wählbar beim Aufnehmen ins Board (Schlüssel in texts/de.ts)
export const ROLE_NAMES: Record<string, PlainKey> = { ...ROLES, lead: 'common.lead' };
export const inp = 'min-h-11 w-full rounded-xl bg-white px-3 py-2 text-sm text-zinc-900 outline-none ring-1 ring-(--field-ring) placeholder:text-zinc-500 focus:ring-2 focus:ring-brand-500 sm:min-h-0 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:ring-brand-400';
// Hauptknopf in Dialogen; Hover dunkler statt heller (weiß auf brand-500 hätte nur 3,7:1)
export const primary = 'min-h-11 rounded-xl bg-brand-600 px-4 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50 sm:min-h-9';
export const btn = 'rounded-lg bg-black/5 px-3 py-1.5 text-sm transition hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/20';
export const danger = 'rounded-lg px-3 py-1.5 text-sm text-red-600 transition hover:bg-red-500/10 dark:text-red-400';
// Abschnittsüberschrift in Dialogen: normale Schreibweise
export const h3 = 'mb-2 mt-5 text-[13px] font-medium text-zinc-600 dark:text-zinc-300';
export const fmtDate = (iso: string) => { const d = new Date(iso); return d.toLocaleString(LOCALE, { day: '2-digit', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), hour: '2-digit', minute: '2-digit' }); };
// Fälligkeit auf der Karte: Gestern/Heute/Morgen + Uhrzeit, sonst Wochentag + Datum + Uhrzeit, Jahr zweistellig nur außerhalb des laufenden Jahres
export const fmtDue = (iso: string, now = new Date()) => {
  const d = new Date(iso), time = d.toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 864e5);
  if (days === -1) return t('card.dueYesterday', { time });
  if (days === 0) return t('card.dueToday', { time });
  if (days === 1) return t('card.dueTomorrow', { time });
  const date = d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: '2-digit' }) });
  return t('card.dueAt', { weekday: t('date.weekdays').split(',')[(d.getDay() + 6) % 7], date, time });
};
// Fälligkeit auf der Karte: überfällig (rot), bald (gelb) = in den nächsten `hours` Stunden (0 = nie; je Board, Kontext DueSoon), sonst grau
export const dueState = (iso: string, hours: number, now = Date.now()): 'late' | 'soon' | 'plain' => {
  const d = Date.parse(iso);
  return d < now ? 'late' : d - now < hours * 36e5 ? 'soon' : 'plain';
};
// Kontrast nach WCAG: lesbare Schriftfarbe zu einem Hintergrund (weiß oder fast schwarz), Label-Farben bei Bedarf leicht abgedunkelt
const lum = (hex: string) => { const n = parseInt(hex.slice(1), 16), f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(n >> 16) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255); };
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const INK = '#18181b', INK_L = lum(INK);
const lighten = (hex: string, k: number) => '#' + [16, 8, 0].map(s => { const c = (parseInt(hex.slice(1), 16) >> s) & 255; return Math.round(c + (255 - c) * k).toString(16).padStart(2, '0'); }).join('');
const darken = (hex: string, k: number) => '#' + [16, 8, 0].map(s => Math.round(((parseInt(hex.slice(1), 16) >> s) & 255) * (1 - k)).toString(16).padStart(2, '0')).join('');
export const textOn = (hex: string) => (ratio(lum(hex), 1) >= ratio(lum(hex), INK_L) ? '#ffffff' : INK);
export function chipColors(hex: string): { bg: string; fg: string } {
  if (ratio(lum(hex), 1) >= 4.5) return { bg: hex, fg: '#ffffff' };
  for (const k of [0.05, 0.1, 0.15]) { const c = darken(hex, k); if (ratio(lum(c), 1) >= 4.5) return { bg: c, fg: '#ffffff' }; }
  if (ratio(lum(hex), INK_L) >= 4.5) return { bg: hex, fg: INK };
  for (const k of [0.2, 0.3, 0.4]) { const c = darken(hex, k); if (ratio(lum(c), 1) >= 4.5) return { bg: c, fg: '#ffffff' }; }
  return { bg: hex, fg: textOn(hex) };
}
// Getönter Chip (Labels in der Normalansicht, Verlauf, Archiv, Papierkorb, Avatare mit Initialen): helle Fläche im Farbton der Farbe,
// Schrift im selben Ton, so weit abgedunkelt (hell) bzw. aufgehellt (dunkel), bis sie ≥ 4,5:1 erreicht. Dunkel: Fläche auf zinc-800 (#27272a) gemischt
const mix = (hex: string, to: string, k: number) => '#' + [16, 8, 0].map(s => { const a = (parseInt(hex.slice(1), 16) >> s) & 255, b = (parseInt(to.slice(1), 16) >> s) & 255; return Math.round(a + (b - a) * k).toString(16).padStart(2, '0'); }).join('');
export function tintColors(hex: string, dark = isDark()): { bg: string; fg: string } {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return chipColors(hex);
  const bg = dark ? mix(hex, '#27272a', 0.7) : lighten(hex, 0.82);
  for (let k = 0.3; k <= 0.9; k += 0.05) { const fg = dark ? lighten(hex, k) : darken(hex, k); if (ratio(lum(fg), lum(bg)) >= 4.5) return { bg, fg }; }
  return { bg, fg: dark ? '#ffffff' : INK };
}
// Auf farbigen Karten verschwindet die getönte Fläche fast in der Kartenfarbe (Kontrast ~1,0): feiner Rand in der Label-Farbe
// Reiter oben in Dialogen: gewählt grau getönt mit zartem Rand und kleinen Rundungen statt blauer Pille
export const tabCls = (on: boolean) => `min-h-11 shrink-0 rounded-md px-3 text-sm transition sm:min-h-9 ${on ? 'bg-zinc-900/6 font-semibold text-zinc-900 ring-1 ring-inset ring-zinc-900/14 dark:bg-white/9 dark:text-zinc-50 dark:ring-white/16' : 'font-medium text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`;
export const tintEdge = (hex: string, dark: boolean) => /^#[0-9a-f]{6}$/i.test(hex) ? `inset 0 0 0 1px ${hex}${dark ? '99' : '73'}` : undefined;
// Board-Hintergründe: je Voreinstellung eine gedeckte helle (l; weiße Titelschrift ≥ 3,8:1) und eine dunkle (d) Variante, passend zum Theme.
// Ruhig: ein Farbton je Hintergrund, Verlauf nur ±6° Ton und wenig Helligkeit (OKLCH)
export const BG: Record<string, { name: PlainKey; l: string; d: string }> = {
  nebel: { name: 'colors.bg.nebel', l: 'linear-gradient(135deg,#65829f,#5f7292)', d: 'linear-gradient(135deg,#142332,#242e40)' },
  himmel: { name: 'colors.bg.himmel', l: 'linear-gradient(135deg,#3f89a5,#3c789d)', d: 'linear-gradient(135deg,#002936,#153447)' },
  minze: { name: 'colors.bg.minze', l: 'linear-gradient(135deg,#4d8a72,#367d6f)', d: 'linear-gradient(135deg,#07281d,#0f352e)' },
  lavendel: { name: 'colors.bg.lavendel', l: 'linear-gradient(135deg,#7a73ab,#776398)', d: 'linear-gradient(135deg,#211d38,#322843)' },
  rosa: { name: 'colors.bg.rosa', l: 'linear-gradient(135deg,#aa677d,#9f5a64)', d: 'linear-gradient(135deg,#341621,#432328)' },
  pfirsich: { name: 'colors.bg.pfirsich', l: 'linear-gradient(135deg,#b37259,#a16842)', d: 'linear-gradient(135deg,#361c12,#422a1a)' },
  sand: { name: 'colors.bg.sand', l: 'linear-gradient(135deg,#8f7e6f,#7f7261)', d: 'linear-gradient(135deg,#2a221b,#362f26)' },
  nacht: { name: 'colors.bg.nacht', l: 'linear-gradient(135deg,#47506a,#40425d)', d: 'linear-gradient(135deg,#0f1526,#1f2032)' },
  tiefsee: { name: 'colors.bg.tiefsee', l: 'linear-gradient(135deg,#30696f,#255b68)', d: 'linear-gradient(135deg,#002225,#0d2e35)' },
  pflaume: { name: 'colors.bg.pflaume', l: 'linear-gradient(135deg,#744b77,#6c3c61)', d: 'linear-gradient(135deg,#28142a,#381f32)' },
  graphit: { name: 'colors.bg.graphit', l: 'linear-gradient(135deg,#505154,#454448)', d: 'linear-gradient(135deg,#1a1a1c,#262628)' },
};
// Kartenfarben: 11 Voreinstellungen (mit „Standard“ 12 Felder wie beim Hintergrund) mit heller (l) und dunkler (d) Variante; die Schriftfarbe ergibt sich automatisch aus dem Kontrast.
// Neue Farben nur mit CIEDE2000-Abstand ≥ 7 zu allen vorhandenen (hell und dunkel) und Textkontrast ≥ 4,5:1; Schlüssel vergebener Farben nie umbenennen (stehen in boards.card_bg)
// Limette und Sand (hell) ruhiger, auf Augenhöhe der übrigen Pastelltöne; Abstand zu Grün/Gelb/Orange weiter ≥ 7
export const CARD_TINTS: Record<string, { name: PlainKey; l: string; d: string }> = {
  blau: { name: 'colors.card.blau', l: '#dbeafe', d: '#1e3a5f' },
  tuerkis: { name: 'colors.card.tuerkis', l: '#cffafe', d: '#0f3f4a' },
  gruen: { name: 'colors.card.gruen', l: '#dcfce7', d: '#17402a' },
  limette: { name: 'colors.card.limette', l: '#e1f5ca', d: '#304210' },
  gelb: { name: 'colors.card.gelb', l: '#fef9c3', d: '#4a3f12' },
  orange: { name: 'colors.card.orange', l: '#ffedd5', d: '#4a2a12' },
  rot: { name: 'colors.card.rot', l: '#fad9d2', d: '#571515' },
  rosa: { name: 'colors.card.rosa', l: '#fce7f3', d: '#4a1d38' },
  violett: { name: 'colors.card.violett', l: '#ede9fe', d: '#33225e' },
  sand: { name: 'colors.card.sand', l: '#e4dfc1', d: '#382f22' },
  grau: { name: 'colors.card.grau', l: '#e4e4e7', d: '#3f3f46' },
};
/** Karten-Hintergrund und -Schrift eines Boards für das aktuelle Theme (ältere, frei gewählte Hex-Werte gelten unverändert weiter) */
export const cardColors = (bg: string | null, fg: string | null, dark: boolean): { bg: string | null; fg: string | null; edge: string | null } => {
  if (!bg) return { bg: null, fg: null, edge: null };
  const tint = CARD_TINTS[bg], c = tint ? (dark ? tint.d : tint.l) : bg;
  return { bg: c, fg: tint ? null : fg, edge: cardEdge(c, dark) };
};
/** Dünner Rand um farbige Karten: im hellen Design dunkler, im dunklen heller als die Karte, damit sie sich von der Liste abhebt */
const cardEdge = (hex: string, dark: boolean) => /^#[0-9a-f]{6}$/i.test(hex) ? (dark ? lighten(hex, 0.22) : darken(hex, 0.16)) : null;
// Farben der Icon-Kachel: einfarbig, weiße Schrift und Symbol erreichen mindestens 4,5:1 (Schlüssel wie ICON_BG in server/index.ts; jedes Board hat eine, ohne „Automatisch“)
export const ICON_BG: Record<string, { name: PlainKey; c: string }> = {
  rot: { name: 'colors.tile.rot', c: '#b91c1c' }, orange: { name: 'colors.tile.orange', c: '#c2410c' }, bernstein: { name: 'colors.tile.bernstein', c: '#b45309' }, braun: { name: 'colors.tile.braun', c: '#7c4a1e' },
  limette: { name: 'colors.tile.limette', c: '#4d7c0f' },
  gruen: { name: 'colors.tile.gruen', c: '#15803d' }, tuerkis: { name: 'colors.tile.tuerkis', c: '#0f766e' }, cyan: { name: 'colors.tile.cyan', c: '#0e7490' }, blau: { name: 'colors.tile.blau', c: '#1d4ed8' },
  indigo: { name: 'colors.tile.indigo', c: '#4338ca' }, violett: { name: 'colors.tile.violett', c: '#6d28d9' }, pink: { name: 'colors.tile.pink', c: '#be185d' }, schiefer: { name: 'colors.tile.schiefer', c: '#475569' },
};
// 'image' = hochgeladenes Bild (img = Id), leicht abgedunkelt, damit die weiße Schrift von Kopf- und Filterzeile auch auf hellen, unruhigen Fotos lesbar bleibt
export const bgOf = (k: string | null, dark: boolean, img?: string | null) => {
  if (k === 'image') return img ? `linear-gradient(rgb(0 0 0/.3),rgb(0 0 0/.3)), url("/api/backgrounds/${img}") center / cover no-repeat` : undefined;
  const v = k ? BG[k] : undefined; return v ? (dark ? v.d : v.l) : undefined;
};
export const fail = (e: Error) => toast(e.message);

export function AddInput({ placeholder, onSubmit }: { placeholder: string; onSubmit: (v: string) => void }) {
  const [v, setV] = useState('');
  return <input value={v} onChange={e => setV(e.target.value)} placeholder={placeholder} className={inp}
    onKeyDown={e => { if (e.key === 'Enter' && v.trim()) { onSubmit(v.trim()); setV(''); } }} />;
}

// `base` (zweites Argument von onSave) = Wert beim Beginn der Eingabe; Änderungen von außen überschreiben das Feld nicht, solange man tippt
// view: Klassen nur für die Anzeige (nicht für das Eingabefeld), zum Beispiel zwei Zeilen im festen Kopf des Kartendialogs
export function Editable({ value, onSave, disabled, className = '', view = '' }: { value: string; onSave: (v: string, base: string) => void; disabled?: boolean; className?: string; view?: string }) {
  const [edit, setEdit] = useState(false), [v, setV] = useState(value), start = useRef(value);
  useEffect(() => { if (!edit) setV(value); }, [value, edit]);
  const begin = () => { start.current = value; setV(value); setEdit(true); };
  const commit = () => { if (v.trim() && v.trim() !== start.current) onSave(v.trim(), start.current); else setV(value); setEdit(false); };
  useBackLayer(edit && !disabled, () => { setV(value); setEdit(false); }); // Zurück bricht ab wie Esc
  if (!edit || disabled) return <span onClick={() => !disabled && begin()} className={`${className} ${view} ${disabled ? '' : 'cursor-text rounded hover:bg-black/5 dark:hover:bg-white/10'}`}>{value || '—'}</span>;
  return <input autoFocus value={v} onChange={e => setV(e.target.value)} onBlur={commit}
    onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setV(value); setEdit(false); } }} className={`${inp} ${className}`} />;
}

// Esc schließt den Dialog, außer ein Element darin (z. B. die Vorschlagsliste) hat es schon verbraucht (defaultPrevented)
// head: fester Kopf (Titel, Schließen, Reiter), nur der Bereich darunter scrollt; scrollKey (zum Beispiel der Reiter) setzt den Inhalt beim Wechsel nach oben.
// Beim Scrollen trägt der Kopf data-scrolled (Gruppe head, etwa group-data-scrolled/head:line-clamp-2); der scrollende Bereich trägt data-scroll.
// on: Ereignisse für den ganzen Dialog samt Kopf (Dateien hineinziehen im Kartendialog)
// Zurück-Taste schließt den Dialog (sonst schließt sich die Android-App); back={false}, wo die Ebene woanders liegt (Kartendialog: BoardView) oder Zurück die Seite verlassen soll (Teilen), keep solange er nicht schließen darf (läuft gerade)
export function Modal({ onClose, children, label = t('common.dialog'), wide, head, scrollKey, on, back = true, keep }: { onClose: () => void; children: ReactNode; label?: string; wide?: boolean; head?: ReactNode; scrollKey?: unknown; on?: DOMAttributes<HTMLDivElement>; back?: boolean; keep?: boolean }) {
  useBackLayer(back, () => keep ? false : closeSafely(onClose));
  useEffect(() => { const f = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !confirmOpen() && closeSafely(onClose); addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, []);
  const body = useRef<HTMLDivElement>(null), [scrolled, setScrolled] = useState(false);
  useEffect(() => { body.current?.scrollTo(0, 0); }, [scrollKey]);
  // ohne backdrop-blur (Messung mit dev/e2e/ff-perf.mjs): Firefox rechnete die Unschärfe über Hintergrundbild und Glas-Listen bei jeder Änderung im Dialog neu (Reiterwechsel 150–270 ms statt ca. 30 ms); dafür 55 % statt 40 % Abdunklung
  const box = `anim-sheet sm:anim-pop h-dvh w-full bg-white sm:h-auto sm:max-h-[86vh] sm:max-w-2xl sm:rounded-2xl ${wide ? 'min-[860px]:max-w-4xl!' : ''} sm:shadow-2xl dark:bg-zinc-900`;
  return (
    <div className="anim-fade fixed inset-0 z-50 grid bg-black/55 sm:place-items-start sm:justify-items-center sm:p-4 sm:pt-[7vh]" onMouseDown={e => e.target === e.currentTarget && closeSafely(onClose)}>
      {head
        ? <div role="dialog" aria-modal="true" aria-label={label} {...on} className={`${box} flex flex-col overflow-hidden`}>
            <div data-scrolled={scrolled || undefined} className={`group/head shrink-0 border-b px-4 pb-2 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6 sm:pt-6 ${scrolled ? 'border-black/10 dark:border-white/10' : 'border-transparent'}`}>{head}</div>
            <div ref={body} data-scroll onScroll={e => setScrolled(e.currentTarget.scrollTop > 0)} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-6">{children}</div>
          </div>
        : <div role="dialog" aria-modal="true" aria-label={label} {...on} data-scroll className={`${box} overflow-y-auto overscroll-contain`}><div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] sm:p-6">{children}</div></div>}
    </div>
  );
}

// 16 Farben, nach größtem Abstand geordnet (CIEDE2000): die ersten n Farben sind für jedes n die am besten unterscheidbaren.
// Jede Person hat eine feste Position (users.color, vergeben bei der ersten Anmeldung), die in allen Projekten und Boards gilt; die Schriftfarbe ergibt sich aus dem Kontrast (≥ 4,7:1).
const AV = ['#548bde', '#d8d831', '#9a1d1d', '#35824c', '#e59776', '#5c1d9a', '#76e5e5', '#e576cf', '#826435', '#31d874', '#9f4170', '#357b82', '#29528e', '#b89951', '#b731d8', '#d1616c'];
const fnv = (s: string) => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };
// service: Dienstkonto mit Stecker statt Initialen
export function Avatar({ name, id, color, photo, size = 24, service }: { name: string; id: string; color?: number | null; photo?: string | null; size?: number; service?: boolean }) {
  const c = AV[color != null ? color % AV.length : fnv(id) % AV.length]; // ohne Position vom Server: stabiler Hash
  const tint = tintColors(c, useDark()); // Initialen getönt
  const ini = name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  const [bad, setBad] = useState<string | null>(null); // Foto nicht ladbar (offline, entfernt): Initialen
  const img = photo && bad !== photo;
  if (service) return <span title={name} style={{ width: size, height: size }} className="inline-grid shrink-0 place-items-center rounded-full bg-zinc-200 text-zinc-700 ring-1 ring-white dark:bg-zinc-700 dark:text-zinc-100 dark:ring-zinc-800"><Ico n="plug" size={Math.round(size * 0.6)} /></span>;
  return <span title={name} style={{ width: size, height: size, background: tint.bg, color: tint.fg, fontSize: size * 0.42 }} className="relative inline-grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold ring-1 ring-white dark:ring-zinc-800">{ini}{img && <img src={`/api/users/${id}/avatar?v=${photo}`} alt="" loading="lazy" draggable={false} onError={() => setBad(photo)} className="absolute inset-0 h-full w-full object-cover" />}</span>;
}
export const fmtDur = (sec: number) => {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
export function useNow(active: boolean) {
  const [n, setN] = useState(Date.now());
  useEffect(() => { if (!active) return; setN(Date.now()); const t = setInterval(() => setN(Date.now()), 1000); return () => clearInterval(t); }, [active]);
  return n;
}

// Fokus zuerst verlassen, damit Felder (Titel, Beschreibung, …) per onBlur noch speichern, bevor der Dialog verschwindet
export const closeSafely = (fn: () => void) => { (document.activeElement as HTMLElement | null)?.blur?.(); setTimeout(fn, 0); };
const ICO: Record<string, string> = {
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  plug: 'M12 22v-5 M9 8V2 M15 8V2 M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z',
  folderKanban: 'M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z M8 10v4 M12 10v2 M16 10v6',
  sliders: 'M21 4h-7 M10 4H3 M21 12h-9 M8 12H3 M21 20h-5 M12 20H3 M14 2v4 M8 10v4 M16 18v4',
  pencil: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z M15 5l4 4',
  message: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  trash: 'M3 6h18 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M10 11v6 M14 11v6',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z M7 11V7a5 5 0 0 1 10 0v4',
  unlock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z M7 11V7a5 5 0 0 1 9.9-1',
  grip: 'M9 5h.01 M9 12h.01 M9 19h.01 M15 5h.01 M15 12h.01 M15 19h.01',
  star: 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z',
  filter: 'M22 3H2l8 9.46V19l4 2v-8.54L22 3z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.3-4.3',
  reset: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8 M3 3v5h5',
  archive: 'M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8 M10 12h4',
  archiveRestore: 'M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M4 8v11a2 2 0 0 0 2 2h2 M20 8v11a2 2 0 0 1-2 2h-2 M9 15l3-3 3 3 M12 12v9',
  chevron: 'M6 9l6 6 6-6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  chevronRight: 'M9 6l6 6-6 6',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v2 M12 20v2 M4.93 4.93l1.41 1.41 M17.66 17.66l1.41 1.41 M2 12h2 M20 12h2 M6.34 17.66l-1.41 1.41 M19.07 4.93l-1.41 1.41',
  moon: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z',
  x: 'M18 6 6 18 M6 6l12 12',
  columns: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M9 3v18 M15 3v18',
  calendar: 'M8 2v4 M16 2v4 M3 10h18 M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  calendarPlus: 'M8 2v4 M16 2v4 M21 13V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8 M3 10h18 M16 19h6 M19 16v6',
  clock: 'M12 6v6l4 2 M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z',
  alert: 'M12 8v4 M12 16h.01 M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z',
  timer: 'M10 2h4 M12 14l3-3 M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
  paperclip: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48',
  check: 'M20 6 9 17l-5-5',
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  flag: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z M4 22v-7',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  checkSquare: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M8 12l3 3 5-6',
  image: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M21 15l-5-5L5 21',
  sortAsc: 'm3 16 4 4 4-4 M7 20V4 M11 4h4 M11 8h7 M11 12h10',
  sortDesc: 'm3 8 4-4 4 4 M7 4v16 M11 12h4 M11 16h7 M11 20h10',
  folderIn: 'M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1 M2 13h10 M9 16l3-3-3-3',
  plus: 'M12 5v14 M5 12h14',
  key: 'm21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4',
  keyboard: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M6 9h.01 M10 9h.01 M14 9h.01 M18 9h.01 M8 13h.01 M12 13h.01 M16 13h.01 M7 16h10',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  monitor: 'M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M8 21h8 M12 17v4',
  arrowRight: 'M5 12h14 M12 5l7 7-7 7',
  tag: 'M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z M7.5 7.5h.01',
  user: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2 M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  userPlus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8z M19 8v6 M22 11h-6', // Mehrfachauswahl
  move: 'M5 9l-3 3 3 3 M9 5l3-3 3 3 M15 19l-3 3-3-3 M19 9l3 3-3 3 M2 12h20 M12 2v20',
  squareCheck: 'M21 10.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.5 M9 11l3 3L22 4',
  undo: 'M3 7v6h6 M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13',
  bell: 'M10.268 21a2 2 0 0 0 3.464 0 M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326',
  eye: 'M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0 M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  eyeOff: 'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49 M14.084 14.158a3 3 0 0 1-4.242-4.242 M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143 M2 2l20 20',
  at: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8',
  chevronLeft: 'm15 18-6-6 6-6',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3',
  printer: 'M6 9V2h12v7 M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2 M6 14h12v8H6z',
  file: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4',
  book: 'M12 7v14 M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z',
  repeat: 'm17 2 4 4-4 4 M3 11v-1a4 4 0 0 1 4-4h14 M7 22l-4-4 4-4 M21 13v1a4 4 0 0 1-4 4H3',
  copy: 'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2',
  list: 'M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01',
};
export const Ico = ({ n, size = 20, sw = 1.75, fill = 'none' }: { n: string; size?: number; sw?: number; fill?: string }) => <svg viewBox="0 0 24 24" width={size} height={size} fill={fill} stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICO[n]} /></svg>;

// Beschreibungs-HTML für die Anzeige auf eine Whitelist reduzieren (zusätzlich zur Bereinigung auf dem Server)
const OK_TAGS = new Set(['P', 'BR', 'STRONG', 'EM', 'S', 'CODE', 'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'H2', 'H3', 'H4', 'H5', 'A', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'SVG', 'MATH', 'TEMPLATE']);
export function safeHtml(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walk = (n: Element) => {
    for (const c of Array.from(n.children)) {
      if (DROP_TAGS.has(c.tagName.toUpperCase())) { c.remove(); continue; }
      walk(c);
      if (!OK_TAGS.has(c.tagName)) { c.replaceWith(...Array.from(c.childNodes)); continue; }
      // Verweis auf einen Anhang (att:<Id>): für die Anzeige die Adresse des Downloads, data-att für den Klick (onAtt im Kartendialog)
      const att = c.tagName === 'A' ? attId(c.getAttribute('href')) : null;
      for (const a of Array.from(c.attributes)) {
        const ok = (c.tagName === 'A' && a.name === 'href' && /^(https?:|mailto:)/i.test(a.value)) || ((c.tagName === 'TH' || c.tagName === 'TD') && (a.name === 'colspan' || a.name === 'rowspan'));
        if (!ok) c.removeAttribute(a.name);
      }
      if (att) { c.setAttribute('href', attUrl(att)); c.setAttribute('data-att', att); }
      if (c.tagName === 'A') { c.setAttribute('target', '_blank'); c.setAttribute('rel', 'noopener noreferrer nofollow'); }
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}

// Kopf der Dialoge, die den Kartendialog ersetzen (Kopieren, Wiederholen): Symbol des auslösenden Knopfs, Titel, darunter die Karte; ohne close kein Schließen-Knopf (busy)
export const CardSubHead = ({ icon, title, card, close }: { icon: string; title: string; card: string; close?: () => void }) => (
  <div className="flex items-center justify-between gap-3">
    <div className="flex min-w-0 items-center gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-black/5 text-zinc-700 dark:bg-white/10 dark:text-zinc-200"><Ico n={icon} /></span>
      <div className="min-w-0"><h2 className="truncate text-xl font-semibold">{title}</h2><p className="truncate text-sm text-zinc-500 dark:text-zinc-400">{card}</p></div>
    </div>
    {close && <CloseBtn onClick={close} />}
  </div>
);

// Schließen-Knopf mit großer Touch-Fläche (44 px)
export const CloseBtn = ({ onClick, className = '' }: { onClick: () => void; className?: string }) => (
  <button onClick={onClick} aria-label={t('common.close')} className={`-m-2 grid h-11 w-11 shrink-0 place-items-center rounded-full text-zinc-500 transition hover:bg-black/5 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100 ${className}`}><Ico n="x" /></button>
);

/** true, solange die Media-Query zutrifft (z. B. '(max-width: 639px)' für Handys); reagiert auf Drehen/Größenänderung */
export function useMedia(query: string) {
  const [m, setM] = useState(() => matchMedia(query).matches);
  useEffect(() => { const q = matchMedia(query), f = () => setM(q.matches); f(); q.addEventListener('change', f); return () => q.removeEventListener('change', f); }, [query]);
  return m;
}

// Hinzufügen-Knopf: zuerst nur ein Knopf, nach dem Tippen ein Eingabefeld (Enter fügt ein und bleibt offen, Esc schließt)
// start: gleich als Eingabefeld (geöffnet von außen, z. B. „+“ im Listenkopf); beim Schließen onClose statt des Knopfs
// strong: Listen als Glas (das Foto scheint durch): eigene Fläche, hell weiß mit dunkler Schrift, dunkel abgedunkelt
// Enter im leeren Feld schließt wie Esc/× (mehrere Einträge tippen, mit einem zweiten Enter aufhören); per Tastatur geschlossen geht der Fokus
// zurück auf den Knopf (bei start an den Auslöser über onClose(true))
export function AddItem({ label, placeholder, onSubmit, tone, start, onClose, strong }: { label: string; placeholder: string; onSubmit: (v: string) => void; tone?: 'light' | 'dark' | null; start?: boolean; onClose?: (byKey: boolean) => void; strong?: boolean }) {
  const soft = strong ? 'text-zinc-900' : 'text-zinc-600';
  const [open, setOpen] = useState(!!start), [v, setV] = useState(''), ref = useRef<HTMLInputElement>(null), btn = useRef<HTMLButtonElement>(null), back = useRef(false);
  const close = (byKey = false) => { back.current = byKey; setOpen(false); setV(''); onClose?.(byKey); };
  useEffect(() => { if (!open && back.current) { back.current = false; btn.current?.focus(); } }, [open]);
  useBackLayer(open, () => close()); // Zurück-Taste schließt das offene Feld (Liste hinzufügen, Checkliste …), statt die Android-App zu verlassen
  const submit = () => { const x = v.trim(); if (!x) return; onSubmit(x); setV(''); ref.current?.focus(); };
  if (!open) return start ? null : (
    <button ref={btn} onClick={() => setOpen(true)} className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-medium transition sm:min-h-9 ${tone === 'dark' ? 'bg-white/20 text-white hover:bg-white/30' : tone === 'light' ? 'bg-black/5 text-zinc-800 hover:bg-black/10' : strong ? 'bg-white/60 text-zinc-900 hover:bg-white/80 dark:bg-black/30 dark:text-zinc-100 dark:hover:bg-black/40' : 'text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`}>
      <Ico n="plus" size={16} />{label}
    </button>
  );
  return (
    <div className="flex flex-col gap-2" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node) && !v.trim()) close(); }}>
      <input ref={ref} autoFocus value={v} onChange={e => setV(e.target.value)} placeholder={placeholder} aria-label={placeholder} className={inp}
        onKeyDown={e => { if (e.key === 'Enter') { if (v.trim()) submit(); else { e.preventDefault(); close(true); } } if (e.key === 'Escape') close(true); }} />
      <div className="flex items-center gap-2">
        <button onClick={submit} className="min-h-11 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white transition hover:bg-brand-700 sm:min-h-9">{t('person.submit')}</button>
        <button onClick={() => close(true)} aria-label={t('common.cancel')} className={`grid h-11 w-11 place-items-center rounded-lg ${soft} transition hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10 sm:h-9 sm:w-9`}><Ico n="x" /></button>
      </div>
    </div>
  );
}
