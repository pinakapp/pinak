import { KeyboardEvent as RKeyboardEvent, ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { confirmDialog, confirmOpen, toast } from './dialogs';
import { useBackLayer } from './layers';
import { AddItem, Avatar, byGroup, CloseBtn, Editable, Ico, tintColors, fmtDate, useMedia, Label, LabelGroup, Member, Modal, btn, closeSafely, danger, fail, h3, inp } from './ui';
import { DateTimeField } from './DateTimeField';
import { RichText } from './RichText';
import { type EditId, TimeEntries, TimeSum, TimerPanel, useTimeOpen } from './TimeTracker';
import { doneRule, ops, useSync } from './offline';
import { iosApp, isImgType, named, shareAttachment, uploadFile, useUploadLimits, fileLimitText } from './upload';
import { rememberCard } from './ShareDialog';
import { type Comment, Comments } from './Comments';
import { HistoryPanel } from './History';
import { CopyDialog } from './CopyDialog';
import { RepeatBand, RepeatDialog, useRepeat } from './Repeat';
import { LOCALE, t } from './texts';
import { useDensity } from './density';

const size = (n: number) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

export function CardDialog({ id, boardId, labels, groups, members, meId, lead, canEdit: mayEdit, time = true, onClose, onOpenCard }: { id: string; boardId: string; labels: Label[]; groups: LabelGroup[]; members: Member[]; meId: string; lead: boolean; canEdit: boolean; time?: boolean; onClose: () => void; onOpenCard?: (boardId: string, cardId: string) => void }) {
  const qc = useQueryClient(), uid = useId(), wide = useMedia('(min-width: 860px)'), phone = useMedia('(max-width: 639px)');
  const { maxFileBytes } = useUploadLimits();
  const meData = useQuery<any>({ queryKey: ['me'], queryFn: () => api('/me') }).data, online = useSync(s => s.online);
  const historyOn = (meData?.historyDays ?? 0) > 0; // Verlauf ausgeschaltet (CARD_HISTORY_DAYS=0): nur Kommentare
  const [light, setLight] = useState<string | null>(null); // Id des Bildes in der Großansicht
  const q = useQuery({ queryKey: ['card', id], queryFn: () => api(`/cards/${id}`) });
  // Archivierte Karte: nur lesbar (wie für Betrachter); Zurückholen und Löschen im Band oben, ab Bearbeiter (mayEdit)
  const archived = !!q.data?.card?.archivedAt, canEdit = mayEdit && !archived;
  // Beobachten: eigener Schlüssel, nicht unter ['card'] und nicht unter ['notifications'] (beide werden per SSE neu geladen und überschrieben sonst die gerade getroffene Wahl) (Kartendaten kommen oft aus dem vorgeladenen Board und ändern sich per SSE)
  const repeatQ = useRepeat(id); // ohne Regel: Knopf „Wiederholen …“ unten, mit Regel ein Band unter „in Liste …“
  const watchQ = useQuery<{ watching: boolean }>({ queryKey: ['watch', id], queryFn: () => api(`/cards/${id}/watch`), enabled: !!meData?.notifications && online });
  const watching = watchQ.data?.watching;
  useEffect(() => { if (canEdit) rememberCard(id, boardId); }, [id]); // „Zuletzt geöffnet“ beim Teilen aus anderen Apps
  useEffect(() => {
    if (!q.isError) return;
    // Ein fehlgeschlagener Hintergrund-Abruf (z. B. offline) darf den Dialog nicht schließen, solange gespeicherte Daten vorliegen
    const st = (q.error as any)?.status;
    if (st === 404 || !q.data) { if (st === 0) toast(t('cardDialog.offlineNotSaved')); if (st === 404) toast(t('cardDialog.gone')); onClose(); }
  }, [q.isError]);
  const [density] = useDensity(boardId); // Kompakt zeigt nie Bilder auf der Karte (BoardCard), gilt nur auf diesem Gerät
  const inv = () => { qc.invalidateQueries({ queryKey: ['card', id] }); qc.invalidateQueries({ queryKey: ['board', boardId] }); qc.invalidateQueries({ queryKey: ['watch', id] }); };
  const run = (p: Promise<any>) => p.then(inv).catch(fail);
  const patch = (b: object) => run(ops.patchCard(boardId, id, b as Record<string, unknown>));
  // Bild auf der Karte im Board zeigen (höchstens MAX_ON_CARD): Kästchen sofort umstellen, bei Fehler vom Server neu laden
  const pin = (aid: string, onCard: boolean) => {
    qc.setQueryData(['card', id], (d: any) => d && { ...d, attachments: d.attachments.map((x: any) => x.id === aid ? { ...x, onCard } : x) });
    api(`/attachments/${aid}`, 'PATCH', { onCard }).then(inv).catch(e => { inv(); fail(e); });
  };
  const [busy, setBusy] = useState(0), [drag, setDrag] = useState(false), [copying, setCopying] = useState(false), [repeating, setRepeating] = useState(false); // „Karte kopieren“ und „Wiederholung einrichten“ ersetzen den Dialog
  const [editId, setEditIdRaw] = useState<EditId>(null), [fixTimer, setFixTimer] = useState(false); // Zeiteintrag in Bearbeitung (links) und „Ende festlegen“ aus dem Hinweis (rechts)
  const setEditId = (v: EditId) => { setEditIdRaw(v); setFixTimer(false); };
  const dragDepth = useRef(0);
  const timeOpen = useTimeOpen(); // Zeiteinträge links (Desktop) auf- und zugeklappt
  // Desktop: die rechte Spalte läuft beim Scrollen mit, solange sie ganz in den Dialog passt (sonst wäre ihr unteres Ende erst am Schluss erreichbar)
  const side = useRef<HTMLDivElement>(null), [stick, setStick] = useState(false);
  useEffect(() => {
    const el = side.current, box = el?.closest<HTMLElement>('[data-scroll]'); // scrollender Bereich unter dem festen Kopf
    if (!el || !box) return;
    const f = () => setStick(el.offsetHeight + 32 <= box.clientHeight);
    const ro = new ResizeObserver(f); ro.observe(el); ro.observe(box);
    return () => ro.disconnect();
  }, [wide, !!q.data]);
  async function uploadFiles(list: File[]) {
    if (!canEdit || !list.length) return;
    setBusy(n => n + list.length);
    for (const f of list) {
      try { const err = await uploadFile(id, f); if (err) toast(err); } catch { toast(t('cardDialog.uploadOffline')); }
      setBusy(n => n - 1);
    }
    inv();
  }
  useEffect(() => { // Bilder aus der Zwischenablage (Strg/⌘ + V) als Anhang hinzufügen
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []).filter(f => f.type.startsWith('image/'));
      if (!files.length || !canEdit) return;
      // in Textfeldern bleibt normales Einfügen von Text erhalten (z. B. Zellen aus Tabellen, die auch ein Bild mitliefern)
      if ((e.target as HTMLElement).closest?.('input, textarea, [contenteditable="true"]') && e.clipboardData?.getData('text/plain')) return;
      e.preventDefault(); e.stopPropagation();
      uploadFiles(files.map(named));
    };
    addEventListener('paste', onPaste, true);
    return () => removeEventListener('paste', onPaste, true);
  }, [canEdit, id]);
  if (!q.data) return <Modal onClose={onClose} label={t('cardDialog.label')} back={false}><p className="text-zinc-500 dark:text-zinc-400">{t('common.loading')}</p></Modal>;
  const { card, labelIds, checklists, attachments, memberIds, timeEntries, myTimer } = q.data;
  const comments: Comment[] = q.data.comments ?? []; // ältere Offline-Daten haben noch keine
  // Verweise auf Anhänge (att:<Id>) in Beschreibung und Kommentaren: Bild der Karte → Großansicht, sonst Download (iPhone-App: Teilen).
  // Ein Verweis auf einen Anhang einer anderen Karte (Kopie ohne Anhänge, wiederkehrende Karte → Vorlage) wird vorher am Server geprüft.
  const atts = attachments.map((a: any) => ({ id: a.id as string, name: a.name as string }));
  const openAtt = async (aid: string, text: string) => {
    const a = attachments.find((x: any) => x.id === aid);
    if (a && isImgType(a.mime)) { setLight(a.id); return; }
    if (!online) { toast(t('cardDialog.attOffline')); return; }
    if (!a) { const r = await fetch(`/api/attachments/${aid}/download`, { method: 'HEAD' }).catch(() => null); if (!r?.ok) { toast(t(r ? 'cardDialog.attGone' : 'cardDialog.attOffline')); return; } }
    if (iosApp()) { void shareAttachment(a ?? { id: aid, name: text.trim() || 'file' }); return; }
    const l = document.createElement('a'); l.href = `/api/attachments/${aid}/download`; l.click();
  };
  // Link, der dieses Board öffnet und die Karte gleich dazu (nur für Personen mit Zugang zum Board)
  const narrow = !wide;
  const doneBox = (
    <label className={`flex min-h-11 items-center gap-2 text-sm sm:min-h-9 ${wide ? 'mt-2' : 'shrink-0'} ${canEdit ? 'cursor-pointer' : ''}`}>
      <input type="checkbox" checked={!!card.dueDone} disabled={!canEdit} onChange={e => setDone(e.target.checked)} />{t('common.done')}
      {card.dueDone && card.doneAt && <span className="text-zinc-500 dark:text-zinc-400">{t('cardDialog.doneAt', { date: fmtDate(card.doneAt) })}</span>}
    </label>
  );
  const items = checklists.flatMap((k: any) => k.items), itemsDone = items.filter((i: any) => i.done).length;
  const myLabels = labels.filter(l => labelIds.includes(l.id)), myMembers = members.filter(m => memberIds.includes(m.userId));
  const copyLink = () => { const u = `${location.origin}/b/${boardId}?karte=${id}`; navigator.clipboard?.writeText(u).then(() => toast(t('cardDialog.linkCopied')), () => toast(u)) ?? toast(u); };
  const board: any = qc.getQueryData(['board', boardId]), lists: { id: string; name: string }[] = board?.lists ?? [];
  // Erledigt: in Boards mit Endliste verschiebt das Häkchen die Karte (Server entscheidet, die Vorwegnahme kennt das Ziel für den Hinweis)
  const setDone = (dueDone: boolean) => { const to = doneRule(board, id, { dueDone }).listId; patch({ dueDone }); if (to) toast(t('cardDialog.movedTo', { name: lists.find(l => l.id === to)?.name ?? '' })); };
  const moveTo = (listId: string) => { if (listId === card.listId) return; const last = Math.max(0, ...(board?.cards ?? []).filter((c: any) => c.listId === listId && c.id !== id).map((c: any) => c.pos)); patch({ listId, pos: last + 1024 }); };
  // Unter 860 px eine Spalte mit eigener Reihenfolge (auch für Tastatur und Screenreader, darum keine CSS-Reihenfolge) und einklappbaren Bereichen.
  // Wechselt die Breite über die Grenze (Tablet drehen), baut sich der Inhalt neu auf; die Beschreibung speichert dabei (RichText beim Abbau).
  // Liste unter dem Titel: zeigt, wo die Karte liegt, und verschiebt sie (zuverlässiger als Ziehen, besonders auf dem Handy)
  const listName = lists.find(l => l.id === card.listId)?.name;
  const s_list = listName && (canEdit && lists.length > 1
    ? <label className="relative -ml-1.5 mt-1 inline-flex min-h-11 max-w-full items-center gap-1 rounded-lg px-1.5 text-sm text-zinc-600 hover:bg-black/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-500 sm:min-h-9 dark:text-zinc-300 dark:hover:bg-white/10">
        {/* sichtbar nur der Name der Liste, das Auswahlfeld liegt unsichtbar darüber (sonst wäre es so breit wie der längste Name) */}
        <span className="shrink-0">{t('cardDialog.inList')}</span><b aria-hidden="true" className="truncate font-medium text-zinc-900 dark:text-zinc-100">{listName}</b><span aria-hidden="true" className="shrink-0"><Ico n="chevron" size={16} /></span>
        <select value={card.listId} onChange={e => moveTo(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0">
          {lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>
    : <p className="mt-1 flex min-h-9 items-center text-sm text-zinc-600 dark:text-zinc-300">{t('cardDialog.inList')} <b className="ml-1 font-medium text-zinc-900 dark:text-zinc-100">{listName}</b></p>);
  // Kennung aus einem anderen System (Schnittstelle v1, Vorfälle): erklärt, warum eine erneute Meldung keine neue Karte anlegt; nur lesbar
  const s_ext = card.externalId && <p className="-mt-0.5 mb-1 truncate text-xs text-zinc-500 dark:text-zinc-400" title={card.externalId}>{t('cardDialog.externalId', { id: card.externalId })}</p>;
  // Ohne Labels im Board entfällt der Bereich ganz (wo man sie anlegt, steht in der Doku)
  const s_labels = labels.length > 0 && (
      <Fold k="labels" title={groups.length ? t('common.traits') : t('common.labels')} fold={narrow}
        sum={myLabels.length ? <span className="flex min-w-0 flex-wrap gap-1">{myLabels.map(l => { const k = tintColors(l.color); return <span key={l.id} style={{ background: k.bg, color: k.fg }} className="rounded-md px-1.5 py-0.5 text-[11px] font-medium">{l.name || '•'}</span>; })}</span> : t('common.none')}>
      {/* Gruppen mit Überschrift; alle Chips sind Umschaltknöpfe (nochmal tippen = entfernen). In einer exklusiven Gruppe ersetzt das Setzen
          das bisherige Label (serverseitig); erkennbar am Kreis ○/● statt ✓, für Screenreader „(nur ein Label)“ im Gruppennamen */}
      <div className="space-y-2.5">{byGroup(labels, groups).map(({ g, ls }) => {
        if (!ls.length) return null;
        const x = !!g?.exclusive, gid = `${uid}-g${g?.id ?? ''}`;
        const chip = (l: Label) => {
          // neutrale Knöpfe, die Farbe steckt im Punkt (exklusive Gruppe: ○/● in der Label-Farbe); gewählt = graue Fläche, dunklere Schrift und ✓ am Ende
          const on = labelIds.includes(l.id);
          return <button key={l.id} disabled={!canEdit} aria-pressed={on} onClick={() => run(api(`/cards/${id}/labels/${l.id}`, on ? 'DELETE' : 'PUT'))}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition ${on ? 'border-black/20 bg-black/[.06] font-medium text-zinc-900 dark:border-white/25 dark:bg-white/10 dark:text-zinc-100' : 'border-black/15 text-zinc-600 dark:border-white/20 dark:text-zinc-300'}`}>
            {x ? <span className="inline-flex" style={{ color: l.color }}><ChipMark one on={on} /></span> : <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: l.color }} />}{l.name || '•'}{!x && <ChipMark one={false} on={on} />}</button>;
        };
        return <div key={g?.id ?? ''}>
          {groups.length > 0 && <p id={gid} className="mb-1 text-xs text-zinc-600 dark:text-zinc-300">{g ? g.name : t('common.moreLabels')}{x && <span className="sr-only"> {t('cardDialog.exclusiveSr')}</span>}</p>}
          <div className="flex flex-wrap gap-2" {...(groups.length > 0 ? { role: 'group', 'aria-labelledby': gid } : {})}>
            {ls.map(chip)}
          </div>
        </div>;
      })}</div>
      </Fold>
  );
  const s_members = (
      <Fold k="members" title={t('common.members')} fold={narrow}
        sum={myMembers.length ? <span className="flex items-center -space-x-1.5"><span className="sr-only">{myMembers.map(m => m.name).join(', ')}</span>{myMembers.map(m => <span key={m.userId} aria-hidden="true" className="inline-flex"><Avatar name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={22} /></span>)}</span> : t('common.nobody')}>
      <div className="flex flex-wrap gap-2">
        {[...members].sort((a, b) => (a.userId === meId ? -1 : b.userId === meId ? 1 : 0)).map(m => {
          const on = memberIds.includes(m.userId);
          return <button key={m.userId} disabled={!canEdit} onClick={() => run(api(`/cards/${id}/members/${m.userId}`, on ? 'DELETE' : 'PUT'))}
            className={`flex items-center gap-2 rounded-md border py-1 pl-1 pr-2.5 text-xs transition ${on ? 'border-black/20 bg-black/[.06] font-medium text-zinc-900 dark:border-white/25 dark:bg-white/10 dark:text-zinc-100' : 'border-black/15 text-zinc-600 dark:border-white/20 dark:text-zinc-300'}`}>
            <Avatar name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={20} />{m.name}{m.userId === meId ? ` ${t('common.meMark')}` : ''}{on && <Ico n="check" size={14} sw={2.5} />}</button>;
        })}
      </div>
      </Fold>
  );
  // Erwähnungen im Wiki: nur mit eingeschalteter Verbindung und online; ohne Erwähnungen entfällt der Bereich
  const s_refs = meData?.connectedApps && online && <WikiRefs cardId={id} fold={narrow} />;
  const s_due = (
      <div>
      <h3 className={h3}>{t('common.due')}</h3>
      {wide ? <><DueField due={card.due} disabled={!canEdit} onCommit={iso => patch({ due: iso })} />{doneBox}</>
        : <div className="flex flex-wrap items-center gap-3"><div className="min-w-0 flex-1 basis-44"><DueField due={card.due} disabled={!canEdit} onCommit={iso => patch({ due: iso })} /></div>{doneBox}</div>}
      </div>
  );
  const s_repeat = <RepeatBand cardId={id} boardId={boardId} mayEdit={mayEdit} archived={archived} onEdit={() => setRepeating(true)} />;
  // Zeiterfassung im Projekt ausgeschaltet (time = false): beide Bereiche fehlen ganz
  // Nachtragen öffnet das Formular in den Einträgen (Desktop links, Handy im selben Bereich) und scrollt dorthin
  const toEntries = () => setTimeout(() => document.getElementById('zeiteintraege')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 150);
  const panel = <TimerPanel elsewhere={myTimer} cardId={id} entries={timeEntries} meId={meId} canEdit={canEdit} lead={lead} run={run}
    onFix={eid => { setEditId(eid); setFixTimer(true); toEntries(); }} onAdd={() => { setEditId('new'); toEntries(); }}
    onShow={wide && !timeOpen[0] ? () => { timeOpen[1](true); toEntries(); } : undefined} />; // nur, solange die Einträge links zu sind
  const entriesOf = (embedded: boolean) => <TimeEntries cardId={id} entries={timeEntries} meId={meId} canEdit={canEdit} lead={lead} run={run} editId={editId} setEditId={setEditId} fix={fixTimer} toggle={timeOpen} embedded={embedded} />;
  // Am Handy ein Bereich „Zeit“ (Timer und Einträge), am Desktop rechts der Timer, links die Einträge
  const s_timer = time && (wide
    ? <div><h3 className={h3}>{t('cardDialog.timeTracking')}</h3>{panel}</div>
    : <Fold k="timer" title={t('cardDialog.time')} fold sum={<TimeSum entries={timeEntries} meId={meId} />}>{panel}{entriesOf(true)}</Fold>);
  const s_desc = (
      <div>
      <h3 className={h3}>{t('card.description')}</h3>
      <RichText key={id} value={card.description} editable={canEdit} atts={atts} onAtt={openAtt} onSave={(description, base) => ops.patchCard(boardId, id, { description, base: { description: base } }).then(r => { inv(); return r; }).catch(e => { fail(e); throw e; })} />
      </div>
  );
  const imgs = attachments.filter((a: any) => isImgType(a.mime)), full = imgs.filter((a: any) => a.onCard).length >= MAX_ON_CARD;
  const lightA = imgs.find((a: any) => a.id === light);
  const s_att = (
      <div>
      <h3 className={h3}>{t('common.attachments')}{busy > 0 && <span className="ml-2 font-normal normal-case text-brand-500">{t('cardDialog.uploading')}</span>}</h3>
      {imgs.length > 0 && (
        <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {imgs.map((a: any) => (
            <div key={a.id} className="group overflow-hidden rounded-lg bg-black/5 dark:bg-white/5">
              <button type="button" onClick={() => setLight(a.id)} className="block w-full overflow-hidden"><img src={`/api/attachments/${a.id}/thumb`} alt={a.name} loading="lazy" className="h-28 w-full object-cover transition group-hover:scale-105" /></button>
              <div className="flex items-center justify-between gap-1 px-2 pt-1 text-[11px]"><span className="truncate">{a.name}</span>
                {canEdit && <button aria-label={t('cardDialog.deleteAttachment')} className="grid h-11 w-11 shrink-0 place-items-center text-zinc-500 hover:text-red-500 sm:h-auto sm:w-auto dark:text-zinc-400" onClick={async () => (await confirmDialog(t('cardDialog.deleteAttachmentConfirm'))) && run(api(`/attachments/${a.id}`, 'DELETE'))}><Ico n="x" size={16} /></button>}</div>
              <OnCard a={a} full={full} canEdit={canEdit} onPin={pin} />
            </div>
          ))}
        </div>
      )}
      {full && canEdit && <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-300">{t('cardDialog.maxOnCard', { max: MAX_ON_CARD })}</p>}
      {density === 'compact' && imgs.some((a: any) => a.onCard) && <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-300">{t('cardDialog.onCardCompact')}</p>}
      <ul className="space-y-1 text-sm">
        {attachments.filter((a: any) => !isImgType(a.mime)).map((a: any) => (
          <li key={a.id} className="flex items-center justify-between gap-2 rounded-lg bg-black/5 px-3 py-2 dark:bg-white/5">
            <a href={`/api/attachments/${a.id}/download`} onClick={e => { if (iosApp()) { e.preventDefault(); shareAttachment(a); } }} className="truncate text-brand-600 hover:underline dark:text-brand-400">{a.name}</a>
            <span className="shrink-0 text-xs text-zinc-600 dark:text-zinc-300">{size(a.size)}</span>
            {canEdit && <button className="text-zinc-500 dark:text-zinc-400 hover:text-red-500" aria-label={t('cardDialog.deleteAttachment')} onClick={async () => (await confirmDialog(t('cardDialog.deleteAttachmentConfirm'))) && run(api(`/attachments/${a.id}`, 'DELETE'))}><Ico n="x" size={16} /></button>}
          </li>
        ))}
      </ul>
      {canEdit && <label className={`${btn} mt-2 inline-block cursor-pointer`}>{t('cardDialog.upload', { limit: fileLimitText(maxFileBytes) })}<input type="file" multiple hidden onChange={e => { uploadFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} /></label>}
      </div>
  );
  const s_check = (
      <Fold k="checklists" title={t('cardDialog.checklists')} fold={narrow}
        sum={items.length ? `${itemsDone}/${items.length}` : checklists.length ? t('cardDialog.checklistsEmpty') : t('common.none')}>
      <div className="space-y-4">
        {checklists.map((k: any) => {
          const done = k.items.filter((i: any) => i.done).length, pct = k.items.length ? (done / k.items.length) * 100 : 0;
          return (
            <div key={k.id}>
              <div className="flex items-center justify-between"><b className="text-sm">{k.title} <span className="font-normal text-zinc-500 dark:text-zinc-400">{done}/{k.items.length}</span></b>
                {canEdit && <button className={danger} onClick={async () => (await confirmDialog(t('cardDialog.deleteChecklistConfirm'))) && run(api(`/checklists/${k.id}`, 'DELETE'))}>{t('common.delete')}</button>}</div>
              <div className="my-1.5 h-1.5 rounded-full bg-black/10 dark:bg-white/10"><div className="h-full rounded-full bg-brand-500 transition-all" style={{ width: `${pct}%` }} /></div>
              {k.items.map((i: any) => (
                <div key={i.id} className="group flex items-center gap-2 py-1 text-sm">
                  <input type="checkbox" aria-label={i.text} checked={i.done} disabled={!canEdit} onChange={e => run(ops.toggleTask(boardId, i.id, e.target.checked))} />
                  <Editable value={i.text} disabled={!canEdit} onSave={text => run(api(`/items/${i.id}`, 'PATCH', { text }))} className={`flex-1 ${i.done ? 'text-zinc-600 dark:text-zinc-400 line-through' : ''}`} />
                  {canEdit && <button aria-label={t('cardDialog.deleteItem')} className="text-zinc-500 dark:text-zinc-400 opacity-0 hover:text-red-500 group-hover:opacity-100" onClick={() => run(api(`/items/${i.id}`, 'DELETE'))}><Ico n="x" size={16} /></button>}
                </div>
              ))}
              {canEdit && <AddItem label={t('cardDialog.item')} placeholder={t('cardDialog.newItem')} onSubmit={text => run(api(`/checklists/${k.id}/items`, 'POST', { text }))} />}
            </div>
          );
        })}
        {canEdit && <AddItem label={t('cardDialog.newChecklist')} placeholder={t('cardDialog.checklistTitle')} onSubmit={title => run(api(`/cards/${id}/checklists`, 'POST', { title }))} />}
      </div>
      </Fold>
  );
  const s_entries = time && wide && entriesOf(false);
  // Kommentare und Verlauf: eigener Abschnitt am Ende der Karte mit zwei Reitern, am Desktop über die ganze Breite
  const s_talk = <Talk key={id} cardId={id} count={comments.length} history={historyOn}>
      <Comments key={id} cardId={id} boardId={boardId} comments={comments} members={members} me={members.find(m => m.userId === meId)} canEdit={canEdit} lead={lead && !archived} closed={archived} inv={inv} atts={atts} onAtt={openAtt} />
    </Talk>;
  // ohne Rückfrage: die Karte kommt in den Papierkorb (aus dem Archiv gelöscht: Wiederherstellen legt sie zurück ins Archiv), der Hinweis bietet „Rückgängig“
  const del = () => { const snap = ops.snapCard(boardId, id), title = card.title; onClose(); ops.deleteCard(boardId, id).then(() => toast(t('cardDialog.deleted', { title }), { label: t('common.undo'), run: () => { ops.restoreCard(boardId, id, snap).catch(fail); } })).catch(fail); };
  // Archivieren: ohne Rückfrage, „Rückgängig“ holt sie an die alte Stelle zurück; geht auch offline
  const archive = () => { const snap = ops.snapCard(boardId, id); onClose(); ops.archiveCard(boardId, id).then(() => toast(t('archive.done'), { label: t('common.undo'), run: () => { ops.unarchiveCard(boardId, id, snap).catch(fail); } })).catch(fail); };
  const unarchive = () => api<{ list: string; moved: boolean }>(`/cards/${id}/unarchive`, 'POST', {}).then(r => { inv(); toast(t(r.moved ? 'archive.restoredMoved' : 'archive.restored', { title: card.title, list: r.list })); }).catch(e => { inv(); fail(e); });
  const s_del = canEdit && <div className="mt-8 flex flex-wrap items-center gap-2 border-t border-black/5 pt-4 dark:border-white/10">
        <button type="button" disabled={!online} title={online ? undefined : t('common.onlineOnly')} onClick={() => setCopying(true)} className={`${btn} flex min-h-11 items-center gap-1.5 disabled:opacity-40 sm:min-h-9`}><Ico n="copy" size={16} />{t('copy.open')}</button>
        {repeatQ.data && !repeatQ.data.repeat && <button type="button" disabled={!online} title={online ? undefined : t('common.onlineOnly')} onClick={() => setRepeating(true)} className={`${btn} flex min-h-11 items-center gap-1.5 disabled:opacity-40 sm:min-h-9`}><Ico n="repeat" size={16} />{t('repeat.setup')}</button>}
        {/* Archivieren und Löschen am Desktop rechts, getrennt von Kopieren/Wiederholen; am Handy links, sonst entsteht eine Treppe und „Karte löschen“ liegt unter dem Daumen */}
        <span className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <button className={`${btn} flex min-h-11 items-center gap-1.5 sm:min-h-9`} onClick={archive}><Ico n="archive" size={16} />{t('archive.archive')}</button>
          <button className={danger} onClick={del}>{t('cardDialog.deleteCard')}</button>
        </span>
      </div>;
  const at = (iso: string) => new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
  const s_band = archived && (
    <div role="status" className="mb-1 mt-1 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-black/5 px-3 py-2 text-sm text-zinc-600 dark:bg-white/5 dark:text-zinc-300">
      <Ico n="archive" size={18} />
      <span className="min-w-0 flex-1 basis-48">{card.archivedAuto ? t('archive.bandAuto', { date: at(card.archivedAt) }) : card.archivedById
        ? t('archive.bandBy', { date: at(card.archivedAt), who: card.archivedById === meId ? t('archive.byMe') : card.archivedBy ?? t('common.formerPerson') })
        : t('archive.band', { date: at(card.archivedAt) })}</span>
      {mayEdit && <span className="flex gap-2">
        <button type="button" disabled={!online} title={online ? undefined : t('common.onlineOnly')} onClick={unarchive}
          className="flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-3 font-medium text-zinc-900 ring-1 ring-(--field-ring) transition hover:bg-zinc-50 disabled:opacity-40 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:min-h-9"><Ico n="archiveRestore" size={16} />{t('archive.restore')}</button>
        <button type="button" disabled={!online} title={online ? undefined : t('common.onlineOnly')} onClick={() => setCopying(true)} className="flex min-h-11 items-center gap-1.5 rounded-lg px-3 transition hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10 sm:min-h-9"><Ico n="copy" size={16} />{t('copy.open')}</button>
        <button type="button" onClick={del} className="min-h-11 rounded-lg px-3 text-red-700 transition hover:bg-red-500/10 dark:text-red-400 sm:min-h-9">{t('archive.delete')}</button>
      </span>}
    </div>
  );
  // Fester Kopf (wie die Dialoge mit Reitern): Titelzeile überall, „in Liste …“ nur ab 640 px (am Handy kostet sie mit Tastatur zu viel Platz);
  // beim Scrollen höchstens zwei Zeilen Titel, oben ganz
  const head = <>
      <div className="flex items-start justify-between gap-3">
        <Editable value={card.title} disabled={!canEdit} onSave={(title, base) => run(ops.patchCard(boardId, id, { title, base: { title: base } }))} className="text-xl font-semibold" view="min-w-0 break-words group-data-scrolled/head:line-clamp-2" />
        <div className="flex shrink-0 items-center gap-1">
          {typeof watching === 'boolean' && (
            <button type="button" aria-pressed={watching} aria-label={t('cardDialog.watch')} disabled={!online}
              title={!online ? t('common.onlineOnly') : watching ? t('cardDialog.watchingHint') : t('cardDialog.watchHint')}
              onClick={() => { const on = !watching; qc.setQueryData(['watch', id], { watching: on }); api(`/cards/${id}/watch`, 'PUT', { on }).then(() => toast(on ? t('cardDialog.watchOn') : t('cardDialog.watchOff'))).catch(e => { watchQ.refetch(); fail(e); }); }}
              className={`relative top-1 -my-2 grid h-11 w-11 place-items-center rounded-full transition hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10 ${watching ? 'text-brand-700 dark:text-brand-300' : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100'}`}><Ico n={watching ? 'eye' : 'eyeOff'} size={18} /></button>
          )}
          <button type="button" aria-label={t('cardDialog.copyLink')} title={t('cardDialog.copyLink')} onClick={copyLink} className="relative top-1 -my-2 grid h-11 w-11 place-items-center rounded-full text-zinc-500 transition hover:bg-black/5 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100"><Ico n="link" size={18} /></button>
          <CloseBtn onClick={() => closeSafely(onClose)} className="mt-0.5" />
        </div>
      </div>
      {!phone && s_list}
    </>;
  if (repeating) return <RepeatDialog cardId={id} cardTitle={card.title} boardId={boardId} lists={board?.lists ?? []} cardList={card.listId} onClose={() => setRepeating(false)} />;
  if (copying) return <CopyDialog cardId={id} boardId={boardId} src={q.data} labels={labels} groups={groups} onClose={() => setCopying(false)} onDone={(b, c) => onOpenCard ? onOpenCard(b, c) : onClose()} />;
  return (
    <Modal onClose={onClose} label={card.title} wide head={head} back={false} on={{
        onDragEnter: e => { if (canEdit && e.dataTransfer.types.includes('Files')) { dragDepth.current++; setDrag(true); } },
        onDragOver: e => { if (canEdit && e.dataTransfer.types.includes('Files')) e.preventDefault(); },
        onDragLeave: () => { if (--dragDepth.current <= 0) { dragDepth.current = 0; setDrag(false); } },
        onDrop: e => { if (!canEdit || !e.dataTransfer.files.length) return; e.preventDefault(); dragDepth.current = 0; setDrag(false); uploadFiles(Array.from(e.dataTransfer.files).map(named)); } }}>
      <div className="relative">
      {drag && <div className="pointer-events-none fixed inset-4 z-[55] grid place-items-center rounded-2xl border-2 border-dashed border-brand-500 bg-brand-500/10 text-base font-medium text-brand-600 backdrop-blur-[1px]">{t('cardDialog.dropFiles')}</div>}
      {phone && s_list}{s_ext}{s_band}{s_repeat}
      {wide
        ? <div className="mt-3 grid grid-cols-[minmax(0,1fr)_16.5rem] gap-x-8">
            <div ref={side} className={`col-start-2 row-start-1 self-start [&>:first-child>:first-child]:mt-0 ${stick ? 'sticky top-4' : ''}`}>{s_due}{s_labels}{s_members}{s_refs}{s_timer}</div>
            <div className="col-start-1 row-start-1 min-w-0 [&>:first-child>:first-child]:mt-0">{s_desc}{s_att}{s_check}{s_entries}</div>
          </div>
        : <div>{s_desc}{s_due}{s_att}{s_check}{s_labels}{s_members}{s_refs}{s_timer}</div>}
      {s_talk}{s_del}
      {lightA && <Lightbox a={lightA} onClose={() => setLight(null)} pin={<OnCard a={lightA} full={full} canEdit={canEdit} onPin={pin} dark />} />}
      </div>
    </Modal>
  );
}

// Am Handy (eine Spalte) einklappbarer Bereich, standardmäßig zu (open: zuerst offen). Der Zustand gilt je Bereich für alle Karten und wird im Browser gemerkt;
// zugeklappt zeigt die Überschrift, was drinsteht. Am Desktop (fold = false) immer offen.
// Abschnitt „Kommentare | Verlauf“: Reiter nach dem ARIA-Muster (Pfeiltasten, Pos1/Ende), startet immer mit Kommentaren.
// Ohne Verlauf (CARD_HISTORY_DAYS=0) nur die Überschrift „Kommentare“ wie bisher.
function Talk({ cardId, count, history, children }: { cardId: string; count: number; history: boolean; children: ReactNode }) {
  const uid = useId(), [tab, setTab] = useState<'comments' | 'history'>('comments');
  // Zahl sichtbar als Marke; Screenreader hören „Kommentare (2)“ in einem Stück (sonst liest Chromium „Kommentare ( 2 )“)
  const label = <><span>{t('common.comments')}{count > 0 && <span className="sr-only">{` (${count})`}</span>}</span>{count > 0 && <span aria-hidden="true" className="rounded-full bg-black/10 px-1.5 text-xs font-semibold leading-5 dark:bg-white/15">{count}</span>}</>;
  if (!history) return <section className="mt-8"><h3 className={`${h3} flex items-center gap-2`}>{label}</h3>{children}</section>;
  const tabs = [['comments', label], ['history', t('common.history')]] as const;
  const go = (k: 'comments' | 'history') => { setTab(k); document.getElementById(`${uid}-${k}`)?.focus(); };
  const onKey = (e: RKeyboardEvent) => {
    const i = tabs.findIndex(x => x[0] === tab), n = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (n === null) return; e.preventDefault(); go(tabs[(n + tabs.length) % tabs.length][0]);
  };
  return (
    <section className="mt-8" aria-label={t('cardDialog.talk')}>
      <div role="tablist" aria-label={t('cardDialog.talk')} onKeyDown={onKey} className="flex border-b border-black/10 dark:border-white/10">
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" id={`${uid}-${k}`} aria-selected={tab === k} aria-controls={`${uid}-panel`} tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}
            className={`relative -mb-px flex min-h-11 flex-1 items-center justify-center gap-2 border-b-2 px-3 text-sm font-medium sm:flex-none ${tab === k ? 'border-brand-600 text-zinc-900 dark:border-brand-400 dark:text-white' : 'border-transparent text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-white'}`}>{label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-${tab}`} className="pt-4">
        {tab === 'comments' ? children : <HistoryPanel cardId={cardId} />}
      </div>
    </section>
  );
}

// Zeichen im Label-Chip: exklusive Gruppe ○/● (wie ein Optionsfeld), sonst ✓ nur, wenn gewählt; in der Schriftfarbe des Chips
function ChipMark({ one, on }: { one: boolean; on: boolean }) {
  if (one) return <svg aria-hidden="true" viewBox="0 0 12 12" width="12" height="12" className="shrink-0"><circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" strokeWidth="1.5" />{on && <circle cx="6" cy="6" r="2.5" fill="currentColor" />}</svg>;
  return on ? <svg aria-hidden="true" viewBox="0 0 12 12" width="12" height="12" className="shrink-0"><path d="M2 6.5 5 9.2 10 3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg> : null;
}
function Fold({ k, title, sum, fold, open: first = false, children }: { k: string; title: ReactNode; sum: ReactNode; fold: boolean; open?: boolean; children: ReactNode }) {
  const key = `pinak.fold.${k}`, cid = useId();
  const [open, setOpenRaw] = useState(() => { try { const v = localStorage.getItem(key); return v === null ? first : v === '1'; } catch { return first; } });
  const setOpen = (v: boolean) => { setOpenRaw(v); try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* privater Modus */ } };
  const show = !fold || open;
  return (
    <div>
      <h3 className={fold ? `${h3} !mb-0 !mt-3` : h3}>{fold
        ? <button type="button" aria-expanded={open} aria-controls={cid} onClick={() => setOpen(!open)} className="relative -ml-1 flex min-h-11 w-full items-center gap-1.5 rounded-lg px-1 text-left hover:bg-black/5 dark:hover:bg-white/10">
            <span className={`shrink-0 transition-transform ${open ? '' : '-rotate-90'}`}><Ico n="chevron" size={16} /></span>
            <span className="shrink-0">{title}</span>
            {!open && <span className="ml-1 flex min-w-0 items-center font-normal normal-case tracking-normal text-zinc-600 dark:text-zinc-300">{sum}</span>}
          </button>
        : title}</h3>
      {show && <div id={cid} className={fold ? 'mt-2' : ''}>{children}</div>}
    </div>
  );
}

// „Im Wiki erwähnt“: Seiten im Wiki, die die Karte erwähnen. Titel nur für Seiten, die ich im Wiki öffnen darf (fragt der Server mit meinem Schlüssel des Wikis nach),
// sonst „Wiki-Seite“; der Link öffnet die Seite im Wiki (neuer Tab), dort entscheidet das Wiki über den Zugriff
type Ref = { ref: string; url: string; visible: boolean; title: string | null; space: string | null };
function WikiRefs({ cardId, fold }: { cardId: string; fold: boolean }) {
  const q = useQuery<{ titles: 'ok' | 'notConnected' | 'unavailable'; refs: Ref[] }>({ queryKey: ['refs', cardId], queryFn: () => api(`/cards/${cardId}/refs`) });
  if (q.isError) return <Fold k="refs" title={t('cardDialog.refs')} fold={fold} sum=""><p className="text-xs text-zinc-600 dark:text-zinc-300">{t('cardDialog.refsLoadError')}</p></Fold>;
  const refs = q.data?.refs ?? [];
  if (!refs.length) return null;
  const hint = q.data!.titles === 'notConnected' ? t('cardDialog.refsNotConnected') : q.data!.titles === 'unavailable' ? t('cardDialog.refsUnavailable') : refs.some(r => !r.visible) ? t('cardDialog.refsNoAccess') : null;
  return (
    <Fold k="refs" title={t('cardDialog.refs')} fold={fold} sum={String(refs.length)}>
      <ul className="space-y-1 text-sm">
        {refs.map(r => (
          <li key={r.ref} className="min-w-0">
            <a href={r.url} target="_blank" rel="noopener noreferrer" className="flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-1 hover:bg-black/5 sm:min-h-9 dark:hover:bg-white/10">
              <span className="shrink-0 text-zinc-500 dark:text-zinc-400"><Ico n="book" size={16} /></span>
              <span className="min-w-0">
                <span className={`block truncate ${r.visible ? 'text-brand-600 dark:text-brand-400' : 'text-zinc-600 dark:text-zinc-300'}`}>{r.visible ? r.title || t('cardDialog.refsUntitled') : t('cardDialog.refsPage')}</span>
                {r.space && <span className="block truncate text-xs text-zinc-500 dark:text-zinc-400">{r.space}</span>}
              </span>
              <span className="sr-only"> {t('cardDialog.refsNewTab')}</span>
            </a>
          </li>
        ))}
      </ul>
      {hint && <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">{hint}</p>}
    </Fold>
  );
}

const MAX_ON_CARD = 4; // wie im Server

// Kästchen „Auf der Karte“ unter einem Bild (und in der Großansicht): zeigt das Bild auf der Karte im Board, für alle; Betrachter sehen nur den Stand.
// Name per aria-label (beginnt mit dem sichtbaren Text, WCAG 2.5.3); ein sr-only-Zusatz ergäbe „Auf der Karte : …“
function OnCard({ a, full, canEdit, onPin, dark }: { a: { id: string; name: string; onCard?: boolean }; full: boolean; canEdit: boolean; onPin: (id: string, on: boolean) => void; dark?: boolean }) {
  const [on, setOn] = useState(!!a.onCard); // sofort umschalten (die Query meldet erst im nächsten Takt), Stand vom Server übernehmen
  useEffect(() => setOn(!!a.onCard), [a.onCard]);
  const locked = !canEdit || (full && !on);
  if (!canEdit && !on) return dark ? null : <div className="h-1" />;
  return (
    <label title={full && !on ? t('cardDialog.maxOnCardShort', { max: MAX_ON_CARD }) : undefined}
      className={`flex min-h-11 items-center gap-2 text-xs sm:min-h-8 ${dark ? 'rounded-full bg-white/15 px-4 text-sm text-white ring-1 ring-white/40' : 'px-2 pb-1'} ${locked ? (canEdit ? 'cursor-not-allowed opacity-60' : '') : 'cursor-pointer'}`}>
      <input type="checkbox" aria-label={t('cardDialog.onCardNamed', { name: a.name })} checked={on} disabled={locked} onChange={e => { setOn(e.target.checked); onPin(a.id, e.target.checked); }} className="h-4 w-4 accent-brand-600" />
      {t('cardDialog.onCard')}
    </label>
  );
}

function Lightbox({ a, onClose, pin }: { a: { id: string; name: string; mime?: string }; onClose: () => void; pin?: ReactNode }) {
  useBackLayer(true, onClose);
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (e.key === 'Escape' && !confirmOpen()) { e.stopPropagation(); onClose(); } };
    addEventListener('keydown', f, true); return () => removeEventListener('keydown', f, true);
  }, []);
  return (
    <div className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-3 bg-black/80 p-6" onMouseDown={e => { e.stopPropagation(); onClose(); }}>
      <img src={`/api/attachments/${a.id}/preview`} alt={a.name} onError={e => { const th = `/api/attachments/${a.id}/thumb`; if (!e.currentTarget.src.endsWith('/thumb')) e.currentTarget.src = th; }} className="max-h-[82vh] max-w-full rounded-lg shadow-2xl" onMouseDown={e => e.stopPropagation()} />
      {pin && <div onMouseDown={e => e.stopPropagation()}>{pin}</div>}
      <div className="text-sm text-white/80" onMouseDown={e => e.stopPropagation()}>{a.name} · <a className="underline" href={`/api/attachments/${a.id}/download`} onClick={e => { if (iosApp()) { e.preventDefault(); shareAttachment(a); } }}>{iosApp() ? t('cardDialog.share') : t('cardDialog.download')}</a></div>
    </div>
  );
}

// Fälligkeit über die eigene Auswahl (DateTimeField, gespeichert mit „Übernehmen“); × im Feld entfernt sie sofort (nur mit Datum, kein Kind des Knopfs)
function DueField({ due, disabled, onCommit }: { due: string | null; disabled: boolean; onCommit: (iso: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const clear = () => { onCommit(null); box.current?.querySelector<HTMLElement>('[aria-haspopup=dialog]')?.focus(); };
  const x = due && !disabled && <button type="button" aria-label={t('cardDialog.dueClear')} title={t('cardDialog.dueClear')} onClick={clear}
    className="absolute right-0 top-1/2 z-10 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full text-zinc-500 transition hover:bg-black/5 hover:text-zinc-800 sm:h-9 sm:w-9 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100"><Ico n="x" size={16} /></button>;
  return <div ref={box} className="relative w-full max-w-xs"><DateTimeField label={t('common.due')} value={due} disabled={disabled} clearable pad={!!x} onChange={iso => { if (iso !== due) onCommit(iso); }} />{x}</div>;
}
