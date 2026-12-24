// Mehrfachauswahl: Leiste unten mit den Aktionen für die ausgewählten Karten
// (Desktop schwebend, Handy im Daumenbereich), Dialog „Zuordnen“. Auswahl in selection.ts, Server POST /api/boards/:id/cards/bulk über ops.bulk.
import { useEffect, useRef, useState } from 'react';
import { choiceDialog, toast } from './dialogs';
import { Picker } from './DateTimeField';
import { useBackLayer } from './layers';
import { ops, useSync, type BulkBody } from './offline';
import { clearSel, keepSel, useSelection } from './selection';
import { Avatar, Card, CloseBtn, Ico, List, Member, Modal, closeSafely, fail } from './ui';
import { t } from './texts';

type Bulk = BulkBody extends infer B ? (B extends { ids: string[] } ? Omit<B, 'ids'> : never) : never;

export function SelectionBar({ boardId, cards, lists, members, mobile }: { boardId: string; cards: Card[]; lists: List[]; members: Member[]; mobile: boolean }) {
  const { ids, mode } = useSelection(), online = useSync(s => s.online);
  const [assign, setAssign] = useState(false), [due, setDue] = useState(false), dueBtn = useRef<HTMLButtonElement>(null);
  const li = (id: string) => lists.findIndex(l => l.id === id);
  const sel = cards.filter(c => ids.has(c.id)).sort((a, b) => li(a.listId) - li(b.listId) || a.pos - b.pos), n = sel.length, on = mode || n > 0;
  useBackLayer(on, () => clearSel()); // Zurück-Taste beendet die Auswahl (Handy)
  useEffect(() => { keepSel(new Set(cards.map(c => c.id))); }, [cards]);
  useEffect(() => { if (!on) return; const r = document.documentElement.style; r.setProperty('--toast-bottom', mobile ? '9.5rem' : '5.75rem'); return () => { r.removeProperty('--toast-bottom'); }; }, [on, mobile]); // Toasts über der Leiste // Karten, die verschwinden (gelöscht, archiviert, ausgeblendet), fallen aus der Auswahl
  // Esc hebt die Auswahl auf, solange kein Dialog offen ist (Modal und Rückfragen haben Vorrang)
  useEffect(() => {
    if (!on) return;
    const f = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || assign || due || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault(); clearSel();
    };
    addEventListener('keydown', f); return () => removeEventListener('keydown', f);
  }, [on, assign, due]);
  if (!on) return null;
  const go = (b: Bulk, snaps: Card[] = []) => ops.bulk(boardId, { ...b, ids: sel.map(c => c.id) } as BulkBody, snaps);
  const move = async () => {
    const to = await choiceDialog(t('select.moveTitle', { n }), t('select.moveText'), lists.map(l => ({ label: l.name, value: l.id })));
    if (!to) return;
    go({ action: 'move', list: to }).catch(fail); toast(t('select.moved', { n, list: lists.find(l => l.id === to)?.name ?? '' }));
  };
  // Archivieren und Löschen ohne Rückfrage, „Rückgängig“ im Toast holt genau diese Karten an ihre Stelle zurück (auch offline über die Warteschlange)
  const gone = (action: 'archive' | 'delete') => {
    const snaps = sel.map(c => ({ ...c })), back = sel.map(c => c.id), m = n;
    clearSel();
    go({ action }).catch(fail);
    toast(t(action === 'archive' ? 'select.archived' : 'select.deleted', { n: m }), { label: t('common.undo'), run: () => { ops.bulk(boardId, { action: action === 'archive' ? 'unarchive' : 'restore', ids: back }, snaps).catch(fail); } });
  };
  const dues = [...new Set(sel.map(c => c.due ?? ''))], common = dues.length === 1 && dues[0] ? dues[0] : null;
  const setDueAll = (v: string | null) => { setDue(false); go({ action: 'due', due: v }).catch(fail); toast(t(v ? 'select.dueSet' : 'select.dueRemoved', { n })); };
  const acts: { k: string; icon: string; label: string; short: string; run: () => void; red?: boolean; ref?: typeof dueBtn }[] = [
    { k: 'move', icon: 'move', label: t('select.move'), short: t('select.moveShort'), run: move },
    { k: 'assign', icon: 'userPlus', label: t('select.assign'), short: t('select.assignShort'), run: () => (online ? setAssign(true) : toast(t('select.onlineOnly'))) },
    { k: 'due', icon: 'clock', label: t('select.due'), short: t('select.dueShort'), run: () => setDue(!due), ref: dueBtn },
    { k: 'archive', icon: 'archive', label: t('select.archive'), short: t('select.archive'), run: () => gone('archive') },
    { k: 'delete', icon: 'trash', label: t('select.delete'), short: t('select.delete'), run: () => gone('delete'), red: true },
  ];
  const count = n ? t('select.count', { n }) : t('select.none');
  const red = 'text-red-600 dark:text-red-400';
  return <>
    {mobile ? (
      <div role="toolbar" aria-label={t('select.toolbar')} className="anim-sheet fixed inset-x-0 bottom-0 z-40 rounded-t-2xl border-t border-black/10 bg-white px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 text-zinc-900 shadow-[0_-8px_24px_rgba(0,0,0,.2)] dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100">
        <div className="flex items-center justify-between pl-3">
          <b aria-live="polite" className="text-base">{count}</b>
          <button type="button" onClick={() => clearSel()} className="h-11 rounded-lg px-3 text-base font-semibold text-brand-700 dark:text-brand-300">{t('select.finish')}</button>
        </div>
        <div className="grid grid-cols-5">
          {acts.map(a => <button key={a.k} ref={a.ref} type="button" disabled={!n} onClick={a.run} aria-label={a.label} className={`flex min-h-14 flex-col items-center justify-center gap-1 rounded-lg py-1.5 text-xs disabled:opacity-40 ${a.red ? red : ''}`}><Ico n={a.icon} size={22} />{a.short}</button>)}
        </div>
      </div>
    ) : (
      <div role="toolbar" aria-label={t('select.toolbar')} className="anim-pop fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-0.5 whitespace-nowrap rounded-2xl border border-black/10 bg-white py-1.5 pl-4 pr-1.5 text-sm text-zinc-900 shadow-[0_12px_32px_rgba(0,0,0,.25)] dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100">
        <b aria-live="polite" className="mr-2.5">{count}</b>
        <span aria-hidden="true" className="mr-1.5 h-6 w-px bg-black/10 dark:bg-white/10" />
        {acts.map(a => <button key={a.k} ref={a.ref} type="button" disabled={!n} onClick={a.run} className={`flex h-9 items-center gap-1.5 rounded-lg px-2.5 font-medium transition hover:bg-black/5 disabled:opacity-40 disabled:hover:bg-transparent dark:hover:bg-white/10 ${a.red ? red : ''}`}><Ico n={a.icon} size={18} />{a.label}</button>)}
        <span aria-hidden="true" className="mx-1.5 h-6 w-px bg-black/10 dark:bg-white/10" />
        <button type="button" aria-label={t('select.clear')} title={`${t('select.clear')} (Esc)`} onClick={() => clearSel()} className="grid h-9 w-9 place-items-center rounded-lg text-zinc-600 transition hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10"><Ico n="x" size={18} /></button>
      </div>
    )}
    {due && <Picker label={t('select.dueLabel')} value={common} clearable={sel.some(c => c.due) ? 'always' : false} anchor={dueBtn} onClose={refocus => { setDue(false); if (refocus !== false) dueBtn.current?.focus(); }} onPick={setDueAll} />}
    {assign && <AssignDialog boardId={boardId} sel={sel} members={members} onClose={() => setAssign(false)} />}
  </>;
}

// Zuordnen: je Person, bei wie vielen der gewählten Karten sie zugeordnet ist; ein Klick ordnet sie allen zu bzw. entfernt sie bei allen (wenn schon bei allen)
function AssignDialog({ boardId, sel, members, onClose }: { boardId: string; sel: Card[]; members: Member[]; onClose: () => void }) {
  const n = sel.length, ids = sel.map(c => c.id);
  const toggle = (m: Member, all: boolean) => ops.bulk(boardId, { action: 'member', ids, user: m.userId, on: !all }).catch(fail);
  return (
    <Modal onClose={onClose} label={t('select.assignTitle', { n })} head={
      <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">{t('select.assignTitle', { n })}</h2><CloseBtn onClick={() => closeSafely(onClose)} /></div>}>
      <p className="text-sm text-zinc-600 dark:text-zinc-300">{t('select.assignHint')}</p>
      <ul className="mt-3 space-y-1">
        {members.map(m => {
          const k = sel.filter(c => c.memberIds.includes(m.userId)).length, all = k === n;
          const state = all ? t('select.assignAll') : k ? t('select.assignSome', { n: k, total: n }) : t('select.assignNone');
          return <li key={m.userId}><button type="button" aria-pressed={all ? true : k ? 'mixed' : false} onClick={() => toggle(m, all)}
            className={`flex min-h-12 w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${all ? 'bg-brand-50 ring-1 ring-brand-600 dark:bg-brand-500/15 dark:ring-brand-400' : 'hover:bg-black/5 dark:hover:bg-white/10'}`}>
            <Avatar name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={32} />
            <span className="min-w-0 flex-1"><span className="block truncate font-medium">{m.name}</span><span className="block text-xs text-zinc-600 dark:text-zinc-300">{state}</span></span>
            <span aria-hidden="true" className={`grid h-6 w-6 shrink-0 place-items-center rounded-md ${all ? 'bg-brand-600 text-white dark:bg-brand-500' : k ? 'bg-brand-600/20 text-brand-800 dark:bg-brand-400/25 dark:text-brand-100' : 'border-2 border-zinc-400 dark:border-zinc-500'}`}>
              {all ? <Ico n="check" size={14} sw={3} /> : k ? <span className="h-0.5 w-3 rounded bg-current" /> : null}</span>
          </button></li>;
        })}
      </ul>
    </Modal>
  );
}
