import { KeyboardEvent, RefObject, useEffect, useId, useMemo, useRef, useState } from 'react';
import { markdownToHtml } from './pasteMarkdown';
import { api } from './api';
import { toast } from './dialogs';
import { ops, useSync } from './offline';
import { dayKey, dayLabel, hm } from './TimeTracker';
import { Avatar, Ico, Member, btn, fail, safeHtml } from './ui';
import { LOCALE, t } from './texts';
import { MdBar, mdKey } from './MdBar';
import type { Att } from './RichText';

// Kommentare einer Karte: Klartext (Markdown, formatiert angezeigt, mit Formatleiste MdBar und bis 10.000 Zeichen) mit Zeitstempel, neueste oben, Eingabefeld darüber.
// Schreiben ab Bearbeiter (auch offline über die Warteschlange), bearbeiten nur eigene, löschen eigene oder als Projektleitung (mit „Rückgängig“).
export type Comment = { id: string; userId: string | null; name: string; color?: number | null; avatar?: string | null; service?: boolean; body: string; createdAt: string; editedAt?: string | null; pending?: boolean; mentions?: string[] };
export const COMMENT_MAX = 10000; // (vorher 5.000), gleich COMMENT_MAX im Server
const FIRST = 10; // so viele zuerst, der Rest hinter „Alle … anzeigen“

// Inhalt: Klartext mit Markdown, formatiert erst bei der Anzeige (dieselbe Umwandlung wie beim Einfügen in die Beschreibung, dann safeHtml).
// Links und E-Mail-Adressen erkennt marked (GFM), Zeilenumbrüche bleiben (breaks). Erwähnungen: „@Name“ der erwähnten Personen
// wird vorher durch eine Marke ersetzt und danach als hervorgehobener Name eingesetzt (die eigene zusätzlich hinterlegt).
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MENTION = 'font-semibold text-brand-700 dark:text-brand-300', MINE = 'rounded bg-brand-100 px-0.5 dark:bg-brand-500/20';
function bodyHtml(c: Comment, members: Member[], meId?: string): string {
  const named = (c.mentions ?? []).map(id => members.find(m => m.userId === id)).filter((m): m is Member => !!m).sort((a, b) => b.name.length - a.name.length);
  const hits: Member[] = [];
  // nur am Wortanfang (nicht mitten in einer Adresse wie https://…/@name)
  const src = !named.length ? c.body : c.body.replace(new RegExp(`(?<![^\\s([*_~"'„>])@(${named.map(m => esc(m.name)).join('|')})`, 'g'),
    (_, n: string) => { hits.push(named.find(x => x.name === n)!); return `${hits.length - 1}`; });
  const doc = new DOMParser().parseFromString(safeHtml(markdownToHtml(src)), 'text/html');
  if (hits.length) {
    const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT), texts: Text[] = [];
    while (w.nextNode()) if ((w.currentNode as Text).data.includes('')) texts.push(w.currentNode as Text);
    for (const node of texts) {
      const parts = node.data.split(/(\d+)/);
      node.replaceWith(...parts.map((p, i) => {
        if (i % 2 === 0) return doc.createTextNode(p);
        const m = hits[Number(p)], el = doc.createElement('span');
        if (!m) return doc.createTextNode('');
        el.className = m.userId === meId ? `${MENTION} ${MINE}` : MENTION; el.textContent = `@${m.name}`; return el;
      }));
    }
  }
  return doc.body.innerHTML;
}
function CommentBody({ c, members, meId, onAtt }: { c: Comment; members: Member[]; meId?: string; onAtt?: (id: string, text: string) => void }) {
  const html = useMemo(() => bodyHtml(c, members, meId), [c, members, meId]);
  // Verweis auf einen Anhang (data-att aus safeHtml): öffnet ihn im Kartendialog statt herunterzuladen; Strg/⌘/Mittelklick bleiben beim Browser
  const click = (e: React.MouseEvent) => { const a = (e.target as HTMLElement).closest('a[data-att]'), id = a?.getAttribute('data-att'); if (id && onAtt && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); onAtt(id, a!.textContent ?? ''); } };
  return <div onClick={click} className="rte rte-plain mt-0.5 rounded-xl bg-black/5 [overflow-wrap:anywhere] dark:bg-white/5" dangerouslySetInnerHTML={{ __html: html }} />;
}
// Sprung zu einem Kommentar (aus einer Benachrichtigung): die Kommentarliste scrollt beim nächsten Anzeigen dorthin
let jump: string | null = null;
export const jumpTo = (id: string | null) => { jump = id; };
// „@“ im Feld schlägt Personen des Boards vor (Combobox-Muster am Textfeld: aria-autocomplete, aria-activedescendant; Pfeile, Enter/Tab wählt, Esc schließt nur die Liste)
const norm = (s: string) => s.toLocaleLowerCase(LOCALE).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function useMention(members: Member[], meId: string | undefined, text: string, setText: (v: string) => void, ta: RefObject<HTMLTextAreaElement | null>, initial: string[] = []) {
  const uid = useId(), [ids, setIds] = useState(initial), [q, setQ] = useState<{ at: number; s: string } | null>(null), [i, setI] = useState(0);
  const opts = !q ? [] : members.filter(m => m.userId !== meId && norm(m.name).includes(norm(q.s)))
    .sort((a, b) => Number(norm(b.name).startsWith(norm(q.s))) - Number(norm(a.name).startsWith(norm(q.s))) || a.name.localeCompare(b.name, LOCALE)).slice(0, 8);
  const sync = () => {
    const el = ta.current; if (!el) return;
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(el.value.slice(0, el.selectionStart));
    setQ(m ? { at: el.selectionStart - m[2].length - 1, s: m[2] } : null); setI(0);
  };
  const pick = (m: Member) => {
    const el = ta.current; if (!el || !q) return;
    const v = `${text.slice(0, q.at)}@${m.name} ${text.slice(el.selectionStart)}`, p = q.at + m.name.length + 2;
    setText(v); setIds(x => (x.includes(m.userId) ? x : [...x, m.userId])); setQ(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(p, p); });
  };
  const onKey = (e: KeyboardEvent) => {
    if (!opts.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setI((i + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length); return true; }
    if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') { e.preventDefault(); pick(opts[i]); return true; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setQ(null); return true; }
    return false;
  };
  // gesendet werden nur Erwähnungen, deren „@Name“ noch im Text steht
  const chosen = (s: string) => ids.filter(id => { const m = members.find(x => x.userId === id); return !!m && s.includes(`@${m.name}`); });
  const field = { 'aria-autocomplete': 'list' as const, 'aria-controls': opts.length ? uid : undefined, 'aria-activedescendant': opts.length ? `${uid}-${i}` : undefined, onSelect: sync };
  const list = opts.length > 0 && (
    <ul id={uid} role="listbox" aria-label={t('comments.mention')} className="absolute left-2 top-full z-20 mt-1 w-72 max-w-[calc(100%-1rem)] rounded-xl bg-white p-1 text-zinc-900 shadow-xl ring-1 ring-black/10 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/10">
      {opts.map((m, k) => (
        <li key={m.userId} id={`${uid}-${k}`} role="option" aria-selected={k === i} onMouseDown={e => { e.preventDefault(); pick(m); }} onMouseEnter={() => setI(k)}
          className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2 sm:min-h-9 ${k === i ? 'bg-brand-50 dark:bg-white/10' : ''}`}>
          <Avatar name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={24} /><span className="min-w-0 flex-1 truncate text-sm">{m.name}</span>
        </li>
      ))}
    </ul>
  );
  return { field, list, onKey, chosen, reset: () => { setIds([]); setQ(null); } };
}
const full = (iso: string) => new Date(iso).toLocaleString(LOCALE, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
// Feld wächst mit dem Text (bis zur Höchsthöhe, dann scrollt es)
const grow = (el: HTMLTextAreaElement | null) => { if (!el) return; el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 320)}px`; };
const tooLong = (s: string) => s.trim().length > COMMENT_MAX;
const limit = () => t('comments.limit', { max: COMMENT_MAX.toLocaleString(LOCALE) });
const box = 'group/md rounded-xl bg-white ring-1 ring-(--field-ring) focus-within:ring-2 focus-within:ring-brand-500 dark:bg-zinc-800 dark:focus-within:ring-brand-400';
const area = 'block w-full resize-none rounded-xl bg-transparent px-3 pt-2 text-sm leading-relaxed text-zinc-900 outline-none placeholder:text-zinc-500 dark:text-zinc-100 dark:placeholder:text-zinc-400';
const primary = 'flex min-h-11 items-center justify-center rounded-xl bg-brand-600 px-4 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50 sm:min-h-9';
const iconBtn = 'grid h-11 w-11 shrink-0 place-items-center rounded-md text-zinc-500 transition hover:bg-black/10 hover:text-zinc-800 disabled:opacity-40 sm:h-8 sm:w-8 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100';
const send = (e: KeyboardEvent, go: () => void) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } };

// atts/onAtt: Anhänge der Karte für den Link-Knopf, Klick auf einen Verweis darauf
export function Comments({ cardId, boardId, comments, members, me, canEdit, lead, closed = false, inv, atts = [], onAtt }: { cardId: string; boardId: string; comments: Comment[]; members: Member[]; me?: Member; canEdit: boolean; lead: boolean; closed?: boolean; inv: () => void; atts?: Att[]; onAtt?: (id: string, text: string) => void }) {
  const online = useSync(s => s.online);
  const key = `pinak.comment.${cardId}`; // Entwurf je Karte bleibt beim Schließen auf dem Gerät (nur in diesem Tab)
  const [text, setTextRaw] = useState(() => { try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; } });
  const setText = (v: string) => { setTextRaw(v); try { if (v) sessionStorage.setItem(key, v); else sessionStorage.removeItem(key); } catch { /* privater Modus */ } };
  const [all, setAll] = useState(false), [edit, setEdit] = useState<string | null>(null), [said, setSaid] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => grow(ta.current), [text]);
  const meId = me?.userId, men = useMention(members, meId, text, setText, ta);
  // Sprung aus einer Benachrichtigung: alle zeigen, hinscrollen, kurz hervorheben
  const [hl, setHl] = useState<string | null>(null);
  useEffect(() => {
    if (!jump || !comments.some(c => c.id === jump)) return;
    const id = jump; jump = null; setAll(true); setHl(id);
    requestAnimationFrame(() => document.getElementById(`comment-${id}`)?.scrollIntoView({ block: 'center' }));
    const t = setTimeout(() => setHl(null), 2500); return () => clearTimeout(t);
  }, [comments]);

  const submit = () => {
    const body = text.trim(); if (!body || tooLong(text) || !me) return;
    const c: Comment = { id: crypto.randomUUID(), userId: me.userId, name: me.name, color: me.color, avatar: me.avatar, body, createdAt: new Date().toISOString(), mentions: men.chosen(body) };
    setText(''); setSaid(''); men.reset();
    ops.addComment(boardId, cardId, c)
      .then(() => { setSaid(useSync.getState().pending > 0 ? t('comments.savedQueued') : t('comments.saved')); inv(); })
      .catch(e => { setText(body); fail(e); });
  };
  const remove = (c: Comment) => api(`/comments/${c.id}`, 'DELETE').then(() => {
    inv();
    toast(t('comments.deleted', { time: hm(c.createdAt) }), { label: t('common.undo'), run: () => { api(`/comments/${c.id}/restore`, 'POST').then(inv).catch(fail); } });
  }).catch(fail);

  const shown = all ? comments : comments.slice(0, FIRST);
  const days: { key: string; label: string; items: Comment[] }[] = [];
  for (const c of shown) { const k = dayKey(c.createdAt), d = days.find(x => x.key === k); if (d) d.items.push(c); else days.push({ key: k, label: dayLabel(c.createdAt), items: [c] }); }

  return (
    <div>
      {canEdit && (
        <div className={`relative ${box}`}>
          <textarea ref={ta} rows={2} value={text} aria-label={t('comments.write')} placeholder={t('comments.placeholder')} maxLength={COMMENT_MAX + 500}
            onChange={e => setText(e.target.value)} onKeyDown={e => { if (!men.onKey(e) && !mdKey(e, setText, atts)) send(e, submit); }} {...men.field} className={area} />
          {men.list}
          <MdBar ta={ta} set={setText} show={!!text} atts={atts} />
          <div className="flex items-center justify-end gap-3 px-2 pb-2">
            <span className={`text-xs ${tooLong(text) ? 'font-medium text-red-700 dark:text-red-300' : 'text-zinc-500 dark:text-zinc-400'}`}>
              {tooLong(text) ? t('comments.tooLong', { limit: limit() }) : <>{t('comments.markdown')}<span className="hidden sm:inline"> · {t('comments.sendKey')}</span></>}
            </span>
            <button type="button" disabled={!text.trim() || tooLong(text) || !me} onClick={submit} className={primary}>{t('comments.send')}</button>
          </div>
        </div>
      )}
      <p className="sr-only" aria-live="polite">{said}</p>
      {closed && <p className="mb-3 text-sm text-zinc-600 dark:text-zinc-300">{t('archive.commentsClosed')}</p>}{/* archivierte Karte: nur lesen */}
      {comments.length === 0 && <p className={`text-sm text-zinc-600 dark:text-zinc-300 ${canEdit ? 'mt-3' : ''}`}>{t('comments.empty')}</p>}
      {days.map(d => (
        <div key={d.key} className="mt-4">
          <h4 className="mb-2 px-1 text-xs font-medium text-zinc-600 dark:text-zinc-300">{d.label}</h4>
          <ol>
            {d.items.map((c, i) => {
              const own = !!meId && c.userId === meId, mayEdit = own && canEdit && !c.pending, mayDrop = ((own && canEdit) || lead) && !c.pending;
              return (
                <li key={c.id} id={`comment-${c.id}`} className={`relative flex gap-3 rounded-xl pb-4 transition-shadow last:pb-1 ${hl === c.id ? 'ring-2 ring-brand-500 ring-offset-4 ring-offset-white dark:ring-brand-400 dark:ring-offset-zinc-900' : ''}`}>
                  {i < d.items.length - 1 && <span aria-hidden="true" className="absolute bottom-0 left-[13px] top-8 w-0.5 bg-black/10 dark:bg-white/10" />}
                  <Avatar name={c.name} id={c.userId ?? c.id} color={c.color} photo={c.avatar} size={28} service={c.service} />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-h-7 flex-wrap items-center gap-x-2 text-sm">
                      <b className="font-semibold">{c.name}{own && <span className="font-normal text-zinc-500 dark:text-zinc-400"> {t('common.meMark')}</span>}</b>
                      <time dateTime={c.createdAt} title={full(c.createdAt)} className="text-xs text-zinc-500 dark:text-zinc-400">{hm(c.createdAt)}</time>
                      {c.editedAt && <span className="text-xs text-zinc-500 dark:text-zinc-400" title={t('comments.editedAt', { date: full(c.editedAt) })}>{t('comments.edited')}</span>}
                      {c.pending && <span className="text-xs text-zinc-500 dark:text-zinc-400">{t('comments.pending')}</span>}
                      {edit !== c.id && (mayEdit || mayDrop) && (
                        <span className="ml-auto flex shrink-0 items-center">
                          {mayEdit && <button type="button" disabled={!online} title={online ? t('common.edit') : t('common.onlineOnly')} aria-label={t('comments.editNamed', { time: hm(c.createdAt) })} onClick={() => setEdit(c.id)} className={iconBtn}><Ico n="pencil" size={15} /></button>}
                          {mayDrop && <button type="button" disabled={!online} title={online ? t('common.delete') : t('common.onlineOnly')} aria-label={t('comments.deleteNamed', { time: hm(c.createdAt) })} onClick={() => remove(c)} className={`${iconBtn} hover:!text-red-600 dark:hover:!text-red-400`}><Ico n="trash" size={15} /></button>}
                        </span>
                      )}
                    </div>
                    {edit === c.id
                      ? <CommentEdit c={c} members={members} meId={meId} onDone={() => setEdit(null)} inv={inv} atts={atts} />
                      : <CommentBody c={c} members={members} meId={meId} onAtt={onAtt} />}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
      {!all && comments.length > FIRST && <button type="button" className={`${btn} mt-2 min-h-11 sm:min-h-9`} onClick={() => setAll(true)}>{t('comments.showAll', { n: comments.length })}</button>}
    </div>
  );
}

// eigener Kommentar im Bearbeiten-Modus: Strg/⌘ + Enter speichert, Esc bricht ab (ohne den Dialog zu schließen)
function CommentEdit({ c, members, meId, onDone, inv, atts }: { c: Comment; members: Member[]; meId?: string; onDone: () => void; inv: () => void; atts: Att[] }) {
  const [v, setV] = useState(c.body), [busy, setBusy] = useState(false), ta = useRef<HTMLTextAreaElement>(null);
  const men = useMention(members, meId, v, setV, ta, c.mentions ?? []);
  useEffect(() => { grow(ta.current); }, [v]);
  useEffect(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, []);
  const save = () => {
    const body = v.trim(); if (!body || tooLong(v) || busy) return;
    const mentions = men.chosen(body);
    if (body === c.body && mentions.length === (c.mentions ?? []).length) { onDone(); return; }
    setBusy(true);
    api(`/comments/${c.id}`, 'PATCH', { body, mentions }).then(() => { inv(); onDone(); }).catch(e => { setBusy(false); fail(e); });
  };
  return (
    <div className={`relative mt-0.5 ${box}`}>
      <textarea ref={ta} rows={2} value={v} aria-label={t('comments.editNamed', { time: hm(c.createdAt) })} maxLength={COMMENT_MAX + 500} onChange={e => setV(e.target.value)} className={area} {...men.field}
        onKeyDown={e => { if (men.onKey(e) || mdKey(e, setV, atts)) return; if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onDone(); } else send(e, save); }} />
      {men.list}
      <MdBar ta={ta} set={setV} show atts={atts} />
      <div className="flex items-center justify-end gap-2 px-2 pb-2">
        {tooLong(v) && <span className="mr-auto text-xs font-medium text-red-700 dark:text-red-300">{t('comments.tooLong', { limit: limit() })}</span>}
        <button type="button" className={`${btn} min-h-11 sm:min-h-9`} onClick={onDone}>{t('common.cancel')}</button>
        <button type="button" className={primary} disabled={!v.trim() || tooLong(v) || busy} onClick={save}>{t('common.save')}</button>
      </div>
    </div>
  );
}
