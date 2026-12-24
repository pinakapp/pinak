import { useEffect, useId, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { toast } from './dialogs';
import { flush, ops, useSync } from './offline';
import { CloseBtn, Ico, Modal, btn, closeSafely, fail, h3, inp } from './ui';
import { t, tx } from './texts';
import { useUploadLimits, fileLimitText, isImgType, named, previewOf, uploadFile } from './upload';

// Teilen aus anderen Apps (Android/Desktop, share_target im Manifest): Der Service Worker legt Text und Dateien unter share-v1 ab
// und öffnet /teilen. Hier wählt die Person eine neue oder eine bestehende Karte; danach wird der Inhalt gelöscht.
type Shared = { title: string; text: string; files: File[] };
type BoardRef = { id: string; name: string; projectName: string; role: string };
type Hit = { id: string; title: string; boardId: string; board: string; list?: string; inComment?: boolean }; // inComment: Suchwort nur in einem Kommentar gefunden
type ShareBoard = { lists: { id: string; name: string; done?: boolean }[]; cards: { id: string; title: string; listId: string }[] };

const SHARE = 'share-v1', ITEM = '/teilen/inhalt', RECENT = 'pinak.recentCards', TARGET = 'pinak.shareTarget';
const muted = 'text-zinc-500 dark:text-zinc-400', sub = 'text-zinc-600 dark:text-zinc-300'; // sub: in Zeilen mit getönter Hover-Fläche
const size = (n: number) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

async function readShared(): Promise<Shared | null> {
  try {
    const r = await (await caches.open(SHARE)).match(ITEM); if (!r) return null;
    const fd = await r.formData(), str = (k: string) => String(fd.get(k) ?? '').replace(/\r\n?/g, '\n').trim(); // Formulare senden Zeilenumbrüche als CRLF
    const url = str('url'), text = str('text'); // Android legt den Link meist schon in den Text
    const files = fd.getAll('files').filter((f): f is File => f instanceof File && f.size > 0).map(named);
    return { title: str('title'), text: url && !text.includes(url) ? [text, url].filter(Boolean).join('\n') : text, files };
  } catch { return null; }
}
export const dropShared = () => caches.delete(SHARE).catch(() => false);

// zuletzt geöffnete Karten (nur die, die man bearbeiten darf), für „Zu bestehender Karte“
export function rememberCard(id: string, boardId: string) {
  try { const xs = JSON.parse(localStorage.getItem(RECENT) ?? '[]').filter((x: any) => x.id !== id); localStorage.setItem(RECENT, JSON.stringify([{ id, boardId }, ...xs].slice(0, 8))); } catch { /* ignorieren */ }
}

// Vorschlag für eine neue Karte: geteilter Titel, sonst die erste Zeile (lange Zeilen gekürzt, dann bleibt der ganze Text in der Beschreibung)
function suggest(s: Shared) {
  if (s.title) return { title: s.title.slice(0, 500), desc: s.text };
  const lines = s.text.split('\n'), i = lines.findIndex(l => l.trim());
  if (i >= 0) {
    const l = lines[i].trim();
    if (l.length <= 120) return { title: l, desc: lines.slice(i + 1).join('\n').trim() };
    return { title: l.slice(0, 80).replace(/\s+\S*$/, '') + ' …', desc: s.text };
  }
  return { title: s.files[0]?.name.replace(/\.[^.]+$/, '') ?? '', desc: '' };
}

// Klartext → HTML für die Beschreibung: Leerzeile = neuer Absatz, Zeilenumbruch bleibt, Links werden klickbar (der Server bereinigt mit clean())
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const linked = (s: string) => esc(s).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, u => `<a href="${u}">${u}</a>`);
export const toHtml = (t: string) => t.trim().split(/\n\s*\n/).map(p => `<p>${p.split('\n').map(linked).join('<br>')}</p>`).join('');

function FileRow({ f, on, onToggle, maxFileBytes }: { f: File; on: boolean; onToggle: (v: boolean) => void; maxFileBytes: number }) {
  const big = f.size > maxFileBytes, [src, setSrc] = useState<string | null>(null);
  useEffect(() => { if (isImgType(f.type)) previewOf(f).then(setSrc); }, [f]);
  return (
    <label className={`flex min-h-11 items-center gap-3 rounded-xl px-2 py-1.5 ${big ? '' : 'cursor-pointer hover:bg-black/5 dark:hover:bg-white/5'}`}>
      <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-600" checked={on && !big} disabled={big} onChange={e => onToggle(e.target.checked)} />
      {src ? <img src={src} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" /> : <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-black/5 dark:bg-white/10"><Ico n="paperclip" size={18} /></span>}
      <span className="min-w-0 flex-1"><span className="block truncate text-sm">{f.name}</span><span className={`block text-xs ${big ? 'text-red-600 dark:text-red-400' : sub}`}>{big ? t('share.tooBig', { size: size(f.size), limit: fileLimitText(maxFileBytes) }) : size(f.size)}</span></span>
    </label>
  );
}

export function ShareDialog({ boards, defaultBoard, onDone, onClose }: { boards: BoardRef[] | undefined; defaultBoard?: string | null; onDone: (boardId: string, cardId: string) => void; onClose: () => void }) {
  const { maxFileBytes } = useUploadLimits();
  const qc = useQueryClient(), uid = useId(), online = useSync(s => s.online);
  const [shared, setShared] = useState<Shared | null | undefined>(undefined);
  const editable = useMemo(() => (boards ?? []).filter(b => b.role === 'editor' || b.role === 'lead'), [boards]);
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [title, setTitle] = useState(''), [desc, setDesc] = useState(''), [text, setText] = useState('');
  const [skip, setSkip] = useState<Set<File>>(new Set()), [sent, setSent] = useState<Set<File>>(new Set()); // abgewählt bzw. schon hochgeladen
  const [target, setTarget] = useState<{ boardId: string; listId: string }>(() => { try { return JSON.parse(localStorage.getItem(TARGET) ?? ''); } catch { return { boardId: '', listId: '' }; } });
  const [q, setQ] = useState(''), [hits, setHits] = useState<Hit[] | null>(null), [picked, setPicked] = useState<Hit | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => { readShared().then(s => {
    setShared(s);
    if (!s) return;
    const g = suggest(s); setTitle(g.title); setDesc(g.desc);
    setText([s.title && !s.text.includes(s.title) ? s.title : '', s.text].filter(Boolean).join('\n'));
  }); }, []);

  // Ziel für neue Karten: zuletzt benutztes Board, sonst das Standard-Board, sonst das erste; Liste: zuletzt benutzte, sonst die erste offene
  const boardId = editable.some(b => b.id === target.boardId) ? target.boardId : editable.find(b => b.id === defaultBoard)?.id ?? editable[0]?.id ?? '';
  const bq = useQuery<ShareBoard>({ queryKey: ['board', boardId], queryFn: () => api(`/boards/${boardId}`), enabled: !!boardId });
  const lists = bq.data?.lists ?? [];
  const listId = lists.some(l => l.id === target.listId) ? target.listId : (lists.find(l => !l.done) ?? lists[0])?.id ?? '';

  const cached = (bid: string) => qc.getQueryData<ShareBoard>(['board', bid]);
  const hitOf = (id: string, b: BoardRef): Hit | null => { const d = cached(b.id), c = d?.cards.find(x => x.id === id); return c ? { id, title: c.title, boardId: b.id, board: b.name, list: d!.lists.find(l => l.id === c.listId)?.name } : null; };
  const recent = useMemo(() => {
    let xs: { id: string; boardId: string }[] = []; try { xs = JSON.parse(localStorage.getItem(RECENT) ?? '[]'); } catch { /* leer */ }
    return xs.map(x => { const b = editable.find(e => e.id === x.boardId); return b ? hitOf(x.id, b) : null; }).filter((h): h is Hit => !!h);
  }, [editable]);
  // Suche: online über den Server (Titel, Beschreibung und Kommentare), ohne Verbindung in den gespeicherten Boards (nur Titel)
  useEffect(() => {
    const s = q.trim(); if (s.length < 2) { setHits(null); return; }
    let stop = false;
    const h = setTimeout(async () => {
      let r: Hit[];
      try { r = await api(`/search?q=${encodeURIComponent(s)}&archived=exclude`); } catch { // an archivierte Karten lässt sich nichts anhängen
        const ws = s.toLowerCase().split(/\s+/);
        r = editable.flatMap(b => (cached(b.id)?.cards ?? []).filter(c => ws.every(w => c.title.toLowerCase().includes(w))).map(c => hitOf(c.id, b)!)).slice(0, 25);
      }
      if (!stop) setHits(r.filter(x => editable.some(b => b.id === x.boardId)));
    }, 250);
    return () => { stop = true; clearTimeout(h); };
  }, [q, editable]);

  const left = (shared?.files ?? []).filter(f => !sent.has(f)), files = left.filter(f => f.size <= maxFileBytes && !skip.has(f));
  const shown = hits ?? recent;
  const ready = !busy && (!files.length || online) && (mode === 'new' ? !!title.trim() && !!listId : !!picked && (!!text.trim() || files.length > 0));

  async function submit() {
    if (!ready) return;
    setBusy(t('share.saving'));
    try {
      let cardId: string, bid: string;
      if (mode === 'new') {
        bid = boardId; cardId = crypto.randomUUID();
        await ops.addCard(bid, listId, title.trim().slice(0, 500), cardId);
        if (desc.trim()) await ops.patchCard(bid, cardId, { description: toHtml(desc) });
        localStorage.setItem(TARGET, JSON.stringify({ boardId: bid, listId }));
      } else {
        cardId = picked!.id; bid = picked!.boardId;
        if (text.trim()) {
          const cur: string | undefined = (await api(`/cards/${cardId}`).catch(e => { if (e.status) throw e; return qc.getQueryData(['card', cardId]); }) as any)?.card?.description;
          if (cur === undefined) throw new Error(t('share.cardOffline'));
          await ops.patchCard(bid, cardId, { description: cur + toHtml(text), base: { description: cur } }); // Basis-Prüfung: schreibt jemand gleichzeitig, wird zusammengeführt
        }
      }
      rememberCard(cardId, bid);
      if (files.length) {
        await flush(); // die Karte muss auf dem Server sein, bevor Anhänge kommen
        for (const [i, f] of files.entries()) {
          setBusy(t('share.uploading', { i: i + 1, n: files.length }));
          try { const err = await uploadFile(cardId, f); if (err) toast(err); } catch {
            // Verbindung weg: Karte bleibt, die restlichen Dateien lassen sich zur selben Karte erneut senden
            setSent(new Set([...sent, ...files.slice(0, i)])); setText(''); setMode('existing'); setPicked({ id: cardId, title: mode === 'new' ? title : picked!.title, boardId: bid, board: editable.find(b => b.id === bid)?.name ?? '' });
            qc.invalidateQueries({ queryKey: ['board', bid] });
            toast(t('share.partial'));
            return;
          }
        }
        qc.invalidateQueries({ queryKey: ['board', bid] }); qc.invalidateQueries({ queryKey: ['card', cardId] });
      }
      await dropShared();
      toast(mode === 'new' ? t('share.created') : t('share.added'));
      onDone(bid, cardId);
    } catch (e) { fail(e as Error); } finally { setBusy(null); }
  }

  const close = () => closeSafely(onClose);
  const head = <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">{t('share.title')}</h2><CloseBtn onClick={close} /></div>;
  if (shared === undefined || !boards) return <Modal onClose={onClose} label={t('share.title')} back={false}>{head}<p className={`mt-4 ${muted}`}>{t('common.loading')}</p></Modal>;
  if (!shared || (!shared.text && !shared.title && !shared.files.length)) return (
    <Modal onClose={onClose} label={t('share.title')} back={false}>{head}
      <p className="mt-4">{t('share.nothing')}</p>
      <div className="mt-6 flex justify-end"><button type="button" className={`${btn} min-h-11 sm:min-h-9`} onClick={close}>{t('common.close')}</button></div>
    </Modal>
  );
  if (!editable.length) return (
    <Modal onClose={onClose} label={t('share.title')} back={false}>{head}
      <p className="mt-4">{t('share.noBoard')}</p>
      <div className="mt-6 flex justify-end"><button type="button" className={`${btn} min-h-11 sm:min-h-9`} onClick={close}>{t('common.close')}</button></div>
    </Modal>
  );
  const projects = [...new Set(editable.map(b => b.projectName))];
  const opt = (b: BoardRef) => <option key={b.id} value={b.id}>{b.name}</option>;
  return (
    <Modal onClose={onClose} label={t('share.title')} back={false}>
      {head}
      <div role="radiogroup" aria-label={t('share.target')} className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-black/5 p-1 dark:bg-white/10">
        {([['new', t('share.newCard')], ['existing', t('share.existing')]] as const).map(([k, label]) => (
          <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => setMode(k)}
            className={`min-h-11 rounded-lg px-2 text-sm transition sm:min-h-10 ${mode === k ? 'bg-white font-medium shadow-sm dark:bg-zinc-700' : 'text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`}>{label}</button>
        ))}
      </div>

      {mode === 'new' ? (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-medium" htmlFor={`${uid}-b`}>{t('share.board')}
              <select id={`${uid}-b`} className={`${inp} mt-1 font-normal`} value={boardId} onChange={e => setTarget({ boardId: e.target.value, listId: '' })}>
                {projects.length > 1 ? projects.map(p => <optgroup key={p} label={p}>{editable.filter(b => b.projectName === p).map(opt)}</optgroup>) : editable.map(opt)}
              </select>
            </label>
            <label className="block text-sm font-medium" htmlFor={`${uid}-l`}>{t('share.list')}
              <select id={`${uid}-l`} className={`${inp} mt-1 font-normal`} value={listId} disabled={!lists.length} onChange={e => setTarget({ boardId, listId: e.target.value })}>
                {!lists.length && <option value="">{bq.isError ? t('share.boardMissing') : t('common.loading')}</option>}
                {lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
          </div>
          <label className="mt-3 block text-sm font-medium" htmlFor={`${uid}-t`}>{t('share.cardTitle')}</label>
          <input id={`${uid}-t`} className={`${inp} mt-1`} value={title} maxLength={500} onChange={e => setTitle(e.target.value)} />
          <label className="mt-3 block text-sm font-medium" htmlFor={`${uid}-d`}>{t('card.description')}</label>
          <textarea id={`${uid}-d`} className={`${inp} mt-1 min-h-28`} value={desc} onChange={e => setDesc(e.target.value)} />
        </>
      ) : (
        <>
          <label className="mt-4 block text-sm font-medium" htmlFor={`${uid}-q`}>{t('share.search')}</label>
          <input id={`${uid}-q`} type="search" className={`${inp} mt-1`} value={q} placeholder={t('share.searchPlaceholder')} onChange={e => setQ(e.target.value)} />
          <h3 className={h3} id={`${uid}-h`}>{hits ? t('share.hits') : t('share.recent')}</h3>
          {picked && !shown.some(h => h.id === picked.id) && <p className="mb-1 text-sm">{tx('share.picked', { title: <strong>{picked.title}</strong> })}</p>}
          {shown.length ? (
            <div role="radiogroup" aria-labelledby={`${uid}-h`} className="max-h-64 overflow-y-auto">
              {shown.map(h => (
                <label key={h.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-black/5 dark:hover:bg-white/5">
                  <input type="radio" name={`${uid}-card`} className="h-5 w-5 shrink-0 accent-brand-600" checked={picked?.id === h.id} onChange={() => setPicked(h)} />
                  <span className="min-w-0"><span className="block truncate text-sm">{h.title}</span><span className={`block truncate text-xs ${sub}`}>{h.board}{h.list ? ` · ${h.list}` : ''}{h.inComment ? t('share.inComment') : ''}</span></span>
                </label>
              ))}
            </div>
          ) : <p className={`text-sm ${muted}`}>{hits ? t('share.noHits') : t('share.noRecent')}</p>}
          {(shared.text || shared.title) && <>
            <label className="mt-3 block text-sm font-medium" htmlFor={`${uid}-x`}>{t('share.append')}</label>
            <textarea id={`${uid}-x`} className={`${inp} mt-1 min-h-28`} value={text} onChange={e => setText(e.target.value)} />
          </>}
        </>
      )}

      {left.length > 0 && <>
        <h3 className={h3}>{t('common.attachments')}</h3>
        {left.map(f => <FileRow key={shared.files.indexOf(f)} f={f} maxFileBytes={maxFileBytes} on={!skip.has(f)} onToggle={v => { const s = new Set(skip); if (v) s.delete(f); else s.add(f); setSkip(s); }} />)}
        {!online && files.length > 0 && <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">{t('share.offline')}</p>}
      </>}

      <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
        {busy && <span role="status" className={`mr-auto text-sm ${muted}`}>{busy}</span>}
        <button type="button" className={`${btn} min-h-11 sm:min-h-9`} onClick={close}>{t('common.cancel')}</button>
        <button type="button" disabled={!ready} onClick={submit} className="min-h-11 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50 sm:min-h-9">{mode === 'new' ? t('share.createCard') : t('person.submit')}</button>
      </div>
    </Modal>
  );
}
