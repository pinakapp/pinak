import { ReactNode, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useSync } from './offline';
import { dayKey, dayLabel, hm } from './TimeTracker';
import { Ico, btn, tintColors } from './ui';
import { LOCALE, t, tx, type PlainKey } from './texts';

// Verlauf je Karte: nur Änderungen, keine Kommentare. Neueste oben, nach Tagen; mehrere Änderungen derselben Person
// kurz hintereinander als eine aufklappbare Zeile. Lädt erst, wenn der Reiter offen ist (GET /api/cards/:id/history), offline nur, was schon geladen war.
export type CardEvent = { id: string; at: string; kind: string; cause: string | null; data: Record<string, any>; userId: string | null; name: string; keyName: string | null };
type History = { days: number; since: string | null; created: string | null; more: boolean; events: CardEvent[] };
const FIRST = 30, GROUP_MIN = 15;

const muted = 'text-zinc-600 dark:text-zinc-300', small = 'text-xs text-zinc-500 dark:text-zinc-400', strong = 'font-medium text-zinc-900 dark:text-zinc-100';
const Q = ({ children }: { children: ReactNode }) => <span className={strong}>{children}</span>; // Anführungszeichen stehen im Text (je Sprache anders)
const Who = ({ children }: { children: ReactNode }) => <b className="font-semibold text-zinc-900 dark:text-zinc-100">{children}</b>;
const dueText = (iso: string) => new Date(iso).toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const Chip = ({ name, color }: { name: string; color?: string }) => { const c = tintColors(color || '#71717a'); return <span className="rounded px-1.5 py-px text-xs font-medium" style={{ background: c.bg, color: c.fg }}>{name || t('history.label')}</span>; };
// Teile einer geänderten Wiederholung (Server routes/repeats.ts, data.parts)
const REPEAT_PART: Record<string, PlainKey> = { rule: 'history.repeatPart.rule', start: 'history.repeatPart.start', list: 'history.repeatPart.list', due: 'history.repeatPart.due', whenOpen: 'history.repeatPart.whenOpen', end: 'history.repeatPart.end', restart: 'history.repeatPart.restart', resume: 'history.repeatPart.resume' };
const ICON: Record<string, string> = { created: 'plus', title: 'pencil', desc: 'pencil', text: 'pencil', due: 'calendar', done: 'checkSquare', move: 'arrowRight', label: 'tag', member: 'user', checklist: 'checkSquare', item: 'check', file: 'paperclip', oncard: 'image', deleted: 'trash', restored: 'undo', imported: 'undo', copied: 'copy', repeat: 'repeat', repeated: 'repeat', archived: 'archive', unarchived: 'archiveRestore' };

// Satz zu einem Eintrag: full = „hat …“ (nach dem Namen), sonst kurz für die Zeilen einer Zusammenfassung
export function says(e: CardEvent, full: boolean): ReactNode {
  const bulk = e.cause === 'bulk' && Number(e.data.bulk) > 1 ? ` (${t('history.bulk', { n: Number(e.data.bulk) - 1 })})` : ''; // Mehrfachauswahl
  return bulk ? <>{saysOne(e, full)}{bulk}</> : saysOne(e, full);
}
function saysOne(e: CardEvent, full: boolean): ReactNode {
  const d = e.data, self = d.id && d.id === e.userId, f = full ? 'full' : 'short';
  const was = d.from && <> {tx('history.dueWas', { date: dueText(d.from) })}</>, end = e.cause === 'endlist' && ` ${t('history.byEndlist')}`;
  switch (e.kind) {
    case 'created': return tx(`history.created.${f}`, { list: <Q>{d.list}</Q> });
    case 'title': return tx(`history.title.${f}`, { before: <span className="sr-only">{t('history.before')} </span>, from: <s className="opacity-80">{d.from}</s>, now: <span className="sr-only">{t('history.now')} </span>, to: <Q>{d.to}</Q> });
    case 'desc': return t(`history.desc.${f}`);
    case 'text': return t(`history.text.${f}`);
    case 'due': return !d.to ? <>{t(`history.dueRemoved.${f}`)}{was}</>
      : <>{tx(d.from ? `history.dueChanged.${f}` : `history.dueSet.${f}`, { date: <span className={strong}>{dueText(d.to)}</span> })}{was}</>;
    case 'done': return e.cause === 'endlist' && d.list ? tx('history.endlist', { list: <Q>{d.list}</Q> })
      : <>{t(d.to ? `history.done.${f}` : `history.undone.${f}`)}{end}</>;
    case 'move': return <>{tx(`history.move.${f}`, { from: <Q>{d.from?.name}</Q>, to: <Q>{d.to?.name}</Q> })}{end}</>;
    case 'label': return tx(d.to ? `history.labelAdded.${f}` : `history.labelRemoved.${f}`, { label: <Chip name={d.name} color={d.color} /> });
    case 'member': return self ? t(d.to ? `history.selfAssigned.${f}` : `history.selfLeft.${f}`)
      : tx(d.to ? `history.assigned.${f}` : `history.unassigned.${f}`, { who: <Who>{d.name || t('common.formerPerson')}</Who> });
    case 'checklist': return tx(d.on ? `history.checklistAdded.${f}` : `history.checklistDeleted.${f}`, { title: <Q>{d.title}</Q> });
    case 'item': return d.to ? tx(`history.ticked.${f}`, { text: <Q>{d.text}</Q>, list: <Q>{d.list}</Q> }) : tx(`history.unticked.${f}`, { text: <Q>{d.text}</Q> });
    case 'file': return tx(d.on ? `history.fileAdded.${f}` : `history.fileRemoved.${f}`, { name: <Q>{d.name}</Q> });
    case 'oncard': return tx(d.on ? `history.onCardOn.${f}` : `history.onCardOff.${f}`, { name: <Q>{d.name}</Q> });
    case 'deleted': return e.cause === 'list' ? tx('history.listDeleted', { list: <Q>{d.list}</Q> }) : t(`history.deleted.${f}`);
    case 'imported': return t(`history.imported.${f}`);
    case 'repeat': { // mit den geänderten Teilen (parts)
      const parts = Array.isArray(d.parts) ? (d.parts as string[]).filter(k => k in REPEAT_PART).map(k => t(REPEAT_PART[k])) : [];
      return d.on && d.changed && parts.length ? t(`history.repeatChangedParts.${f}`, { parts: new Intl.ListFormat(LOCALE).format(parts) })
        : t(d.on ? (d.changed ? `history.repeatChanged.${f}` : `history.repeatOn.${f}`) : `history.repeatOff.${f}`); }
    case 'repeated': return tx('history.repeated', { from: <Q>{d.from}</Q>, list: <Q>{d.list}</Q> });
    case 'copied': return tx(`history.copied.${f}`, { from: <Q>{d.from}</Q>, list: <Q>{d.list}</Q> });
    case 'restored': return <>{t(`history.restored.${f}`)}{d.moved && <> {tx('history.restoredMoved', { list: <Q>{d.list}</Q> })}</>}{d.archive && ` ${t('history.restoredToArchive')}`}</>;
    // Archiv: einzeln, mit der ganzen Liste (cause list) oder deren Rückgängig
    case 'archived': if (e.cause === 'auto') return t('history.autoArchived', { n: d.days ?? 0 }); return e.cause === 'list' ? tx('history.listArchived', { list: <Q>{d.list}</Q> }) : t(`history.archived.${f}`);
    case 'unarchived': return <>{e.cause === 'list' ? t('history.listUnarchived') : t(`history.unarchived.${f}`)}{d.moved && <> {tx('history.restoredMoved', { list: <Q>{d.list}</Q> })}</>}</>;
    default: return t(`history.changed.${f}`);
  }
}

// Zusammenfassen: aufeinanderfolgende Einträge derselben Person (und desselben Schlüssels) am selben Tag innerhalb von GROUP_MIN Minuten, ohne Regel-Folgen und ohne Anlegen/Löschen
type Row = { key: string; items: CardEvent[] };
const solo = (e: CardEvent) => !!e.cause || ['created', 'copied', 'repeated', 'deleted', 'restored', 'imported', 'archived', 'unarchived'].includes(e.kind);
function rowsOf(evs: CardEvent[]): Row[] {
  const out: Row[] = [];
  for (const e of evs) {
    const r = out[out.length - 1], first = r?.items[0];
    if (r && !solo(e) && !solo(first) && first.userId === e.userId && first.keyName === e.keyName && dayKey(first.at) === dayKey(e.at)
      && new Date(first.at).getTime() - new Date(e.at).getTime() <= GROUP_MIN * 60_000) r.items.push(e);
    else out.push({ key: e.id, items: [e] });
  }
  return out;
}

const line = (n: number) => <span aria-hidden="true" className="absolute left-[13px] top-0 w-0.5 bg-black/10 dark:bg-white/10" style={n ? { bottom: 0 } : { height: 28 }} />;
const Dot = ({ ic }: { ic: string }) => <span className="relative z-[1] grid h-7 w-7 shrink-0 place-items-center rounded-full bg-zinc-100 text-zinc-600 ring-2 ring-white dark:bg-zinc-700 dark:text-zinc-300 dark:ring-zinc-900"><Ico n={ic} size={14} sw={2} /></span>;
const When = ({ at, to }: { at: string; to?: string }) => <time dateTime={at} title={new Date(at).toLocaleString(LOCALE)} className={`${small} whitespace-nowrap`}> · {to && to !== hm(at) ? `${to}–` : ''}{hm(at)}</time>;
const Via = ({ k }: { k: string | null }) => k ? <span className={`mt-0.5 block ${small}`}>{t('history.viaKey', { name: k })}</span> : null;

function Entry({ r, last }: { r: Row; last: boolean }) {
  const [open, setOpen] = useState(false), e = r.items[0];
  if (r.items.length === 1) return (
    <li className="relative flex gap-3 pb-3">{line(last ? 0 : 1)}<Dot ic={ICON[e.kind] ?? 'pencil'} />
      <div className={`min-w-0 flex-1 pt-1 text-sm leading-snug ${muted}`}>{e.cause !== 'auto' && <><Who>{e.name}</Who> </>}{says(e, true)}<When at={e.at} /><Via k={e.keyName} /></div>{/* auto: vom Lauf, ohne Person */}
    </li>
  );
  const oldest = r.items[r.items.length - 1], ticks = r.items.every(x => x.kind === 'item' && x.data.to && x.data.list === e.data.list);
  return (
    <li className="relative flex gap-3 pb-3">{line(last ? 0 : 1)}<Dot ic={ticks ? 'check' : 'pencil'} />
      <div className={`min-w-0 flex-1 pt-1 text-sm leading-snug ${muted}`}>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="-mx-1 -my-2 inline-flex min-h-11 items-center gap-1 rounded px-1 text-left hover:text-zinc-900 sm:min-h-8 dark:hover:text-white">
          <span><Who>{e.name}</Who> {ticks ? tx('history.ticks', { n: r.items.length, list: <Q>{e.data.list}</Q> }) : t('history.changes', { n: r.items.length })}<When at={e.at} to={hm(oldest.at)} /></span>
          <span className={`shrink-0 text-zinc-500 transition-transform dark:text-zinc-400 ${open ? '' : '-rotate-90'}`}><Ico n="chevron" size={14} /></span>
        </button>
        <Via k={e.keyName} />
        {open && <ul className="mt-1 space-y-1 border-l-2 border-black/10 pl-3 dark:border-white/10">
          {r.items.map(x => <li key={x.id}>{says(x, false)} <time dateTime={x.at} className={small}>· {hm(x.at)}</time></li>)}
        </ul>}
      </div>
    </li>
  );
}

export function HistoryPanel({ cardId }: { cardId: string }) {
  const online = useSync(s => s.online), [all, setAll] = useState(false);
  const q = useQuery<History>({ queryKey: ['card', cardId, 'history'], queryFn: () => api(`/cards/${cardId}/history`), enabled: online });
  if (!q.data) return <p className={`text-sm ${muted}`}>{!online ? t('history.onlineOnly') : q.isError ? t('history.error') : t('history.loading')}</p>;
  const { events, days, since, created, more } = q.data;
  const rows = rowsOf(events), shown = all ? rows : rows.slice(0, FIRST);
  const groups: { key: string; label: string; rows: Row[] }[] = [];
  for (const r of shown) { const k = dayKey(r.items[0].at), g = groups.find(x => x.key === k); if (g) g.rows.push(r); else groups.push({ key: k, label: dayLabel(r.items[0].at), rows: [r] }); }
  const older = !!since && !!created && new Date(created) < new Date(since);
  return (
    <div>
      {!online && <p className={`mb-2 ${small}`}>{t('history.offline')}</p>}
      {rows.length === 0 && <p className={`text-sm ${muted}`}>{t('history.empty')}</p>}
      {groups.map(g => (
        <div key={g.key} className="mt-2 first:mt-0">
          <h4 className="mb-2 px-1 text-xs font-medium text-zinc-600 dark:text-zinc-300">{g.label}</h4>
          <ol>{g.rows.map((r, i) => <Entry key={r.key} r={r} last={i === g.rows.length - 1} />)}</ol>
        </div>
      ))}
      {!all && rows.length > FIRST && <button type="button" className={`${btn} mt-1 min-h-11 sm:min-h-9`} onClick={() => setAll(true)}>{t('history.older', { n: rows.length - FIRST })}</button>}
      <p className={`mt-2 px-1 ${small}`}>
        {t('history.reach', { n: days })}{older && ` ${t('history.olderMissing')}`}{more && ` ${t('history.limited')}`}
      </p>
    </div>
  );
}
