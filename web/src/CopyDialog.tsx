import { ReactNode, useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { toast } from './dialogs';
import { useSync } from './offline';
import { CardSubHead, Modal, btn, closeSafely, fail, fmtDate, h3, inp, primary, type Label, type LabelGroup } from './ui';
import { LOCALE, t } from './texts';
import { attIds } from './attRef';

// Karte kopieren (Server server/copy.ts): Titel, Ziel (Board, Liste, Position) und was mitkommt.
// Ziel sind alle Boards, in denen ich mindestens Bearbeiter bin, auch in anderen Projekten. Nur online. Ersetzt den Kartendialog, solange er offen ist (Esc schließt nur ihn).
type Src = { card: { title: string; description: string; due: string | null; listId: string; archivedAt?: string }; labelIds: string[]; memberIds: string[];
  checklists: { items: { done: boolean }[] }[]; attachments: { id: string; size: number }[] };
type BoardRow = { id: string; name: string; projectName: string; role: string };
type Target = { lists: { id: string; name: string; done: boolean }[]; labels: Label[]; labelGroups?: LabelGroup[]; members: { userId: string }[] };
// wie labelKey in server/copy.ts: gleicher Name in gleichnamiger Gruppe, Labels ohne Namen über die Farbe
const labelKey = (l: Label, groups: LabelGroup[]) => `${(groups.find(g => g.id === l.groupId)?.name ?? '').trim().toLowerCase()}|${l.name.trim() ? l.name.trim().toLowerCase() : l.color.toLowerCase()}`;
const size = (n: number) => n < 1024 ** 2 ? t('project.underOneMb') : n < 1024 ** 3 ? `${Math.round(n / 1024 ** 2).toLocaleString(LOCALE)} MB` : `${(n / 1024 ** 3).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} GB`;
const muted = 'text-sm text-zinc-500 dark:text-zinc-400', label = 'mb-1 block text-sm font-medium';

// locked: angehakt und nicht abwählbar, der Hinweis sagt warum (aria-disabled statt disabled, damit das Kästchen samt Hinweis erreichbar bleibt)
function Check({ on, set, children, note, locked }: { on: boolean; set: (v: boolean) => void; children: ReactNode; note?: ReactNode; locked?: ReactNode }) {
  const id = useId();
  return <div>
    <label className={`flex min-h-11 items-center gap-2 text-sm sm:min-h-9 ${locked ? '' : 'cursor-pointer'}`}><input type="checkbox" checked={on || !!locked} aria-disabled={locked ? true : undefined} aria-describedby={locked ? id : undefined}
      onChange={e => { if (!locked) set(e.target.checked); }} className={locked ? 'opacity-60' : undefined} />{children}</label>
    {locked && <p id={id} className="-mt-1 mb-1 pl-6 text-sm text-zinc-600 dark:text-zinc-300">{locked}</p>}
    {note && (on || locked) && <p className="-mt-1 mb-1 pl-6 text-sm text-zinc-600 dark:text-zinc-300">{note}</p>}
  </div>;
}

export function CopyDialog({ cardId, boardId, src, labels, groups, onClose, onDone }: { cardId: string; boardId: string; src: Src; labels: Label[]; groups: LabelGroup[]; onClose: () => void; onDone: (boardId: string, cardId: string) => void }) {
  const qc = useQueryClient(), uid = useId(), online = useSync(s => s.online), c = src.card;
  const boards = useQuery<BoardRow[]>({ queryKey: ['boards'], queryFn: () => api('/boards') });
  const mine = (boards.data ?? []).filter(b => b.role === 'editor' || b.role === 'lead');
  const [board, setBoard] = useState(boardId), [list, setList] = useState(c.listId), [title, setTitle] = useState(c.title);
  const [pos, setPos] = useState<'below' | 'top' | 'bottom'>(c.archivedAt ? 'top' : 'below'), [busy, setBusy] = useState(false);
  const hasDesc = !!c.description.replace(/<[^>]*>/g, '').trim(), done = src.checklists.some(k => k.items.some(i => i.done));
  const bytes = src.attachments.reduce((n, a) => n + a.size, 0);
  const [parts, setParts] = useState({ description: hasDesc, checklists: src.checklists.length > 0, labels: src.labelIds.length > 0, members: src.memberIds.length > 0, due: !!c.due, attachments: false });
  const [reopen, setReopen] = useState(true);
  // Verweist die mitkopierte Beschreibung auf Anhänge dieser Karte (att:<Id>), kommen die Anhänge mit
  const refs = new Set(attIds(c.description)), locked = parts.description && src.attachments.some(a => refs.has(a.id));
  const part = (k: keyof typeof parts) => (v: boolean) => setParts(p => ({ ...p, [k]: v }));
  const tq = useQuery<Target>({ queryKey: ['board', board], queryFn: () => api(`/boards/${board}`), enabled: online });
  const lists = tq.data?.lists ?? [];
  // anderes Board gewählt: erste normale Liste; Position „unter dieser Karte“ nur in ihrer eigenen Liste
  useEffect(() => { if (tq.data && !lists.some(l => l.id === list)) setList(board === boardId && lists.some(l => l.id === c.listId) ? c.listId : (lists.find(l => !l.done) ?? lists[0])?.id ?? ''); }, [tq.data, board]);
  useEffect(() => { if (pos === 'below' && list !== c.listId) setPos('top'); }, [list]);
  const other = board !== boardId && !!tq.data;
  const theirs = new Set((tq.data?.labels ?? []).map(l => labelKey(l, tq.data?.labelGroups ?? [])));
  const dropLabels = other ? labels.filter(l => src.labelIds.includes(l.id) && !theirs.has(labelKey(l, groups))).length : 0;
  const dropMembers = other ? src.memberIds.filter(u => !tq.data!.members.some(m => m.userId === u)).length : 0;
  const target = lists.find(l => l.id === list);
  const projects = [...new Set(mine.map(b => b.projectName))];
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api<{ id: string; boardId: string }>(`/cards/${cardId}/copy`, 'POST', { title: title.trim(), listId: list, position: pos, reopen, parts: { ...parts, attachments: parts.attachments || locked } });
      qc.invalidateQueries({ queryKey: ['board', r.boardId] }); toast(t('copy.done')); onDone(r.boardId, r.id);
    } catch (e) { fail(e as Error); setBusy(false); }
  };
  return (
    <Modal onClose={busy ? () => {} : onClose} keep={!!busy} label={t('copy.title')}>
      <CardSubHead icon="copy" title={t('copy.title')} card={src.card.title} close={busy ? undefined : () => closeSafely(onClose)} />
      <div className="mt-4 space-y-3">
        <div><label htmlFor={`${uid}-title`} className={label}>{t('copy.name')}</label><input id={`${uid}-title`} className={inp} value={title} maxLength={500} onChange={e => setTitle(e.target.value)} /></div>
        <div><label htmlFor={`${uid}-board`} className={label}>{t('copy.board')}</label>
          <select id={`${uid}-board`} className={inp} value={board} onChange={e => setBoard(e.target.value)}>
            {projects.length > 1 ? projects.map(p => <optgroup key={p} label={p}>{mine.filter(b => b.projectName === p).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</optgroup>)
              : mine.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label htmlFor={`${uid}-list`} className={label}>{t('copy.list')}</label>
            {!tq.data ? <p className={muted}>{online ? t('copy.loading') : t('common.onlineOnly')}</p> : !lists.length ? <p className={muted}>{t('copy.noLists')}</p>
              : <select id={`${uid}-list`} className={inp} value={list} onChange={e => setList(e.target.value)}>{lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select>}</div>
          <div><label htmlFor={`${uid}-pos`} className={label}>{t('copy.position')}</label>
            <select id={`${uid}-pos`} className={inp} value={pos} onChange={e => setPos(e.target.value as typeof pos)}>
              {list === c.listId && <option value="below">{t('copy.below')}</option>}<option value="top">{t('copy.top')}</option><option value="bottom">{t('copy.bottom')}</option>
            </select></div>
        </div>
        {target?.done && <p className="text-sm text-zinc-600 dark:text-zinc-300">{t('copy.endlist')}</p>}
      </div>
      {(hasDesc || src.checklists.length > 0 || src.labelIds.length > 0 || src.memberIds.length > 0 || !!c.due || src.attachments.length > 0) && <>
        <h3 className={h3}>{t('copy.parts')}</h3>
        {hasDesc && <Check on={parts.description} set={part('description')}>{t('copy.description')}</Check>}
        {src.checklists.length > 0 && <Check on={parts.checklists} set={part('checklists')}>{t('copy.checklists', { n: src.checklists.length })}</Check>}
        {parts.checklists && done && <div className="pl-6"><Check on={reopen} set={setReopen}>{t('copy.reopen')}</Check></div>}
        {src.labelIds.length > 0 && <Check on={parts.labels} set={part('labels')} note={dropLabels > 0 && t('copy.dropLabels', { n: dropLabels })}>{t('copy.labels', { n: src.labelIds.length })}</Check>}
        {src.memberIds.length > 0 && <Check on={parts.members} set={part('members')} note={dropMembers > 0 && t('copy.dropMembers', { n: dropMembers })}>{t('copy.members', { n: src.memberIds.length })}</Check>}
        {c.due && <Check on={parts.due} set={part('due')}>{t('copy.due', { date: fmtDate(c.due) })}</Check>}
        {src.attachments.length > 0 && <Check on={parts.attachments} set={part('attachments')} note={t('copy.filesNote')} locked={locked && t('copy.filesLocked')}>{t('copy.files', { n: src.attachments.length, size: size(bytes) })}</Check>}
      </>}
      <p className={`mt-3 ${muted}`}>{t('copy.never')}</p>
      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={!online || busy || !title.trim() || !target} onClick={() => void submit()}>{t('copy.submit')}</button>
        <button type="button" className={`${btn} min-h-11 sm:min-h-9`} disabled={busy} onClick={() => closeSafely(onClose)}>{t('common.cancel')}</button>
      </div>
      {!online && <p className="mt-2 text-sm text-amber-800 dark:text-amber-200">{t('common.onlineOnly')}</p>}
    </Modal>
  );
}
