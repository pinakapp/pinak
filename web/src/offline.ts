import { create } from 'zustand';
import { serverText, t } from './texts';
import { queryClient as qc } from './client';
import { resolveConflict } from './conflict';

// ---------- IndexedDB: Daten-Cache + Warteschlange ----------
let dbp: Promise<IDBDatabase> | null = null;
const db = () => (dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open('pinak', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('cache'); r.result.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true }); };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
}));
const run = async <T,>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>) => {
  const d = await db();
  return new Promise<T>((res, rej) => { const q = f(d.transaction(store, mode).objectStore(store)); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
};
type Op = { seq?: number; method: string; path: string; body?: unknown; owner?: string }; // owner: Person, die die Änderung gemacht hat
const outbox = () => run<Op[]>('outbox', 'readonly', s => s.getAll()).catch(() => [] as Op[]);

export const useSync = create<{ online: boolean; pending: number; syncing: boolean; failed: number }>(() => ({ online: navigator.onLine, pending: 0, syncing: false, failed: 0 }));
const set = useSync.setState;
const refreshPending = async () => set({ pending: (await outbox()).length });

// ---------- Verbindung erkennen ----------
// navigator.onLine meldet nur, ob ein Netz da ist, nicht ob der Server erreichbar ist (Zug-WLAN im Tunnel: verbunden, aber nichts kommt an, Anfragen hängen minutenlang).
// Darum: jede Anfrage mit Zeitgrenze; ohne Antwort gilt Pinak als offline, Änderungen gehen in die Warteschlange, und ein kurzer Test (/healthz) prüft regelmäßig, ob es wieder geht.
export const TIMEOUT = 8000;
// fetch mit Zeitgrenze bis zur Antwort (Kopfzeilen; der Inhalt großer Boards darf bei langsamem Netz länger brauchen);
// Netzfehler und Zeitüberschreitung kommen einheitlich als TypeError und schalten auf offline
export async function net(url: string, init: RequestInit = {}, ms = TIMEOUT): Promise<Response> {
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { ...init, signal: ac.signal }); }
  catch { setOnline(false); throw new TypeError('offline'); }
  finally { clearTimeout(timer); }
}
let probing: ReturnType<typeof setInterval> | null = null, checking: Promise<boolean> | null = null;
export function setOnline(on: boolean) {
  if (useSync.getState().online !== on) set({ online: on });
  if (on && probing) { clearInterval(probing); probing = null; }
  if (!on && !probing) probing = setInterval(() => { void checkOnline(); }, 15000);
}
// Ist der Server erreichbar? Bei Erfolg online und die Warteschlange senden (danach lädt flush den Serverstand)
export const checkOnline = () => (checking ??= (async () => {
  let ok = false;
  try { ok = (await fetch('/healthz', { cache: 'no-store', signal: AbortSignal.timeout(5000) })).ok; } catch { /* keine Verbindung */ }
  const was = useSync.getState().online;
  setOnline(ok);
  if (ok && !was) void flush(); // lädt danach auch den Serverstand
  return ok;
})().finally(() => { checking = null; }));

let wiped = false;
export async function restoreCache() {
  try {
    const keys = await run<IDBValidKey[]>('cache', 'readonly', s => s.getAllKeys()), vals = await run<any[]>('cache', 'readonly', s => s.getAll());
    keys.forEach((k, i) => { if (k !== '__owner') qc.setQueryData(JSON.parse(String(k)), vals[i]); });
  } catch { /* IndexedDB nicht verfügbar */ }
}
export function persistCache() {
  qc.getQueryCache().subscribe(e => {
    if (wiped || e.type !== 'updated' || e.action.type !== 'success' || e.query.state.data === undefined) return;
    if (e.query.queryKey[0] === 'refs') return; // Erwähnungen im Wiki: Titel nur live für die ansehende Person, nicht auf dem Gerät speichern (offline ohnehin nicht zu öffnen)
    run('cache', 'readwrite', s => s.put(e.query.state.data, JSON.stringify(e.query.queryKey))).catch(() => {});
    // frische Boardliste vom Server (nicht aus dem Gerätespeicher wiederhergestellt): Boards, die nicht mehr darin stehen, vom Gerät entfernen
    if (e.query.queryKey.length === 1 && e.query.queryKey[0] === 'boards' && !(e.action as { manual?: boolean }).manual && Array.isArray(e.query.state.data)) void pruneBoards(e.query.state.data);
  });
}
// Kein Zugriff mehr (aus dem Board genommen, Board gelöscht): Board, seine Karten und deren Vorschaubilder aus Arbeitsspeicher, IndexedDB und dem Bilder-Cache entfernen,
// damit die Inhalte nicht weiter offline auf dem Gerät liegen. Die Warteschlange bleibt (ihre Änderungen scheitern dann mit 404 wie bisher).
export async function pruneBoards(list: { id: string }[]) {
  const keep = new Set(list.map(b => b.id)), shown = new Set<string>(), boards: (readonly unknown[])[] = [], cards = new Set<string>();
  for (const q of qc.getQueryCache().findAll({ queryKey: ['board'] })) {
    const bid = q.queryKey[1]; if (typeof bid !== 'string' || keep.has(bid)) continue;
    if (q.getObserversCount() > 0) { shown.add(bid); continue; } // gerade angezeigt: das klärt die Ansicht selbst (404 → Startseite, Boardliste neu, dann hier)
    boards.push(q.queryKey);
    for (const c of (q.state.data as { cards?: { id: string }[] } | undefined)?.cards ?? []) cards.add(c.id);
  }
  // Karten, die nicht in der Board-Antwort stehen (archivierte, einzeln im Kartendialog geöffnet): über ihr Board in den Details
  for (const q of qc.getQueryCache().findAll({ queryKey: ['card'] })) {
    const bid = (q.state.data as { card?: { boardId?: unknown } } | undefined)?.card?.boardId;
    if (q.queryKey.length === 2 && typeof bid === 'string' && !keep.has(bid) && !shown.has(bid) && q.getObserversCount() === 0) cards.add(String(q.queryKey[1]));
  }
  if (!boards.length && !cards.size) return;
  const thumbs = [...cards].flatMap(c => ((qc.getQueryData(['card', c]) as { attachments?: { id: string }[] } | undefined)?.attachments ?? []).map(a => `/api/attachments/${a.id}/thumb`));
  const keys = [...boards, ...[...cards].flatMap(c => [['card', c], ['card', c, 'history']])]; // Verlauf liegt unter eigenem Schlüssel
  for (const k of keys) qc.removeQueries({ queryKey: k, exact: true });
  await run('cache', 'readwrite', s => { let r!: IDBRequest; for (const k of keys) r = s.delete(JSON.stringify(k)); return r; }).catch(() => {});
  if (thumbs.length) await caches.open('thumbs-v1').then(c => Promise.all(thumbs.map(u => c.delete(u)))).catch(() => {});
}
export async function wipe() {
  wiped = true;
  try { await run('cache', 'readwrite', s => s.clear()); await run('outbox', 'readwrite', s => s.clear()); } catch { /* ignorieren */ }
  try { await caches.delete('thumbs-v1'); await caches.delete('share-v1'); } catch { /* ignorieren */ } // share-v1: noch nicht abgelegte geteilte Inhalte
}
// gehören die lokalen Daten einem anderen Benutzer, werden sie verworfen
let me: string | null = null; // geprüfte Person dieser Seite: erst danach wird die Warteschlange gesendet
let claiming: Promise<void> = Promise.resolve();
// nacheinander (App und Warteschlange prüfen gleichzeitig): sonst sähe der zweite Aufruf den schon geleerten Speicher als „ohne Eigentümer“ und übernähme ihn
export const claimDevice = (userId: string) => (claiming = claiming.then(() => claim(userId)));
async function claim(userId: string) {
  if (wiped) return; // Speicher gehörte einer anderen Person: die Seite lädt gerade neu
  try {
    const cur = await run<string | undefined>('cache', 'readonly', s => s.get('__owner'));
    if (cur && cur !== userId) { me = null; await wipe(); location.reload(); return; }
    if (!cur) await run('cache', 'readwrite', s => s.put(userId, '__owner'));
  } catch { /* ignorieren */ }
  me = userId;
}
// Wer ist angemeldet? Eigener Aufruf, nicht über api() (das sendete bei GET zuerst die Warteschlange – mit dem Cookie einer womöglich anderen Person)
async function whoami() {
  if (me) return true;
  const r = await net('/api/me', { credentials: 'same-origin' });
  if (!r.ok) return false;
  const id = (await r.json().catch(() => ({})))?.id;
  if (typeof id !== 'string') return false;
  await claimDevice(id);
  return me === id;
}

// ---------- Synchronisierung ----------
const raw = (op: Op) => net('/api' + op.path, {
  method: op.method, credentials: 'same-origin',
  headers: { 'x-requested-with': 'pinak', ...(op.body ? { 'content-type': 'application/json' } : {}) },
  body: op.body ? JSON.stringify(op.body) : undefined,
});

// Senden mit Konfliktklärung: Meldet der Server 409 (Titel/Beschreibung wurden inzwischen geändert), wird zusammengeführt bzw. nachgefragt und mit dem neuen Stand erneut gesendet.
// null = es gibt nichts mehr zu senden (der aktuelle Stand gilt)
async function rawResolving(op: Op): Promise<{ r: Response; op: Op } | null> {
  for (let i = 0; i < 4; i++) {
    const r = await raw(op), base = (op.body as { base?: Record<string, string> } | undefined)?.base;
    if (r.status !== 409 || !base) return { r, op };
    const j = await r.clone().json().catch(() => ({}));
    if (j.error !== 'conflict') return { r, op };
    const field = j.field as 'title' | 'description', body = op.body as Record<string, any>;
    const resolved = await resolveConflict(field, base[field] ?? '', body[field] ?? '', j.current ?? '');
    if (resolved === null) return null;
    op = { ...op, body: { ...body, [field]: resolved, base: { ...base, [field]: j.current } } };
  }
  return { r: new Response(JSON.stringify({ error: t('errors.busyCard') }), { status: 409 }), op };
}

let notBefore = 0; // nach 429: frühester nächster Versuch (Retry-After, höchstens 10 Minuten)
const backoff = (r: Response) => { notBefore = Date.now() + Math.min(Number(r.headers.get('retry-after')) || 30, 600) * 1000; };
async function doFlush() {
  if (Date.now() < notBefore) return;
  set({ syncing: true });
  try {
    if (!(await outbox()).length) return;
    try { if (!(await whoami())) return; } catch { return; } // 401: bleibt bis zur Anmeldung liegen
    if (wiped) return;
    for (const op of await outbox()) { // erst nach der Prüfung lesen (ein wipe kann dazwischen liegen)
      if (direct.has(op.seq!)) return; // wird gerade von send() direkt gesendet (Reihenfolge: alles Weitere danach)
      if (op.owner && op.owner !== me) { await run('outbox', 'readwrite', s => s.delete(op.seq!)); continue; } // Änderung einer anderen Person: nie mit dieser Anmeldung senden
      let r: Response;
      try { const out = await rawResolving(op); if (out) r = out.r; else { await run('outbox', 'readwrite', s => s.delete(op.seq!)); continue; } } catch { return; }
      setOnline(true);
      if (r.status === 429) { backoff(r); return; } // zu viele Anfragen: bleibt liegen
      if (r.status === 401 || r.status >= 500) return; // später erneut versuchen
      await run('outbox', 'readwrite', s => s.delete(op.seq!));
      if (!r.ok && !(op.method === 'DELETE' && r.status === 404)) set(s => ({ failed: s.failed + 1 }));
    }
  } finally {
    set({ syncing: false });
    await refreshPending();
    if (useSync.getState().pending === 0) qc.invalidateQueries(); // Serverstand holen
  }
}
let inflight: Promise<void> | null = null;
export const flush = () => (inflight ??= doFlush().finally(() => { inflight = null; }));

export function startSync() {
  refreshPending().then(() => flush());
  if (navigator.onLine === false) setOnline(false);
  addEventListener('online', () => { void checkOnline(); }); // verbunden heißt noch nicht erreichbar: erst prüfen
  addEventListener('offline', () => setOnline(false));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !useSync.getState().online) void checkOnline(); });
  setInterval(() => { if (useSync.getState().pending > 0 && useSync.getState().online) flush(); }, 15000);
}

// Änderung sofort lokal anzeigen, dann senden – ohne Verbindung landet sie in der Warteschlange (Reihenfolge bleibt erhalten).
// Sie steht schon vor dem Senden in der Warteschlange und wird erst nach der Antwort entfernt: hängt die Anfrage und wird die App geschlossen, geht sie nicht verloren.
// Liefert die tatsächlich gesendete Anfrage (nach einer Zusammenführung mit geändertem Inhalt) oder null, wenn der aktuelle Stand gilt
const GONE = () => t('errors.gone');
const direct = new Set<number>(); // Einträge, die send() gerade selbst sendet (flush überspringt sie)
async function send(op: Op, local: () => void): Promise<Op | null> {
  local();
  const queued = me ? { ...op, owner: me } : op;
  const seq = await run<IDBValidKey>('outbox', 'readwrite', s => s.add(queued)).then(Number).catch(() => -1); // -1: IndexedDB nicht verfügbar, nur direkt senden
  const drop = () => run('outbox', 'readwrite', s => s.delete(seq)).then(() => {}, () => {});
  if (seq >= 0 && (useSync.getState().pending > 0 || !useSync.getState().online)) { await refreshPending(); return op; } // offline oder ältere Änderungen warten: hinten anstellen
  direct.add(seq);
  try {
    const out = await rawResolving(op);
    setOnline(true);
    if (!out) { await drop(); qc.invalidateQueries(); return null; }
    const { r } = out;
    if (r.ok || (op.method === 'DELETE' && r.status === 404)) { await drop(); return out.op; }
    if (r.status === 429) backoff(r); // zu viele Anfragen: bleibt in der Warteschlange
    else if (r.status < 500 && r.status !== 401) {
      await drop(); qc.invalidateQueries();
      const j = await r.json().catch(() => ({}));
      throw Object.assign(new Error(serverText(j, r.status === 404 ? GONE() : r.statusText)), { status: r.status });
    }
  } catch (e) { if (!(e instanceof TypeError)) throw e; } // keine Antwort: bleibt in der Warteschlange
  finally { direct.delete(seq); await refreshPending(); }
  return op;
}

// Endlisten: Vorwegnahme der Regel des Servers (doneRule in server/routes/cards.ts), damit die Karte sofort springt; gesendet wird nur die Absicht
// (listId bzw. dueDone), der Server entscheidet mit dem aktuellen Stand
export function doneRule(d: any, id: string, p: { listId?: unknown; dueDone?: unknown }): Record<string, unknown> {
  const c = d?.cards.find((x: any) => x.id === id), ls: { id: string; done?: boolean }[] = d?.lists ?? [];
  if (!c || (p.listId === undefined && p.dueDone === undefined)) return {};
  const at = (done: boolean) => (done === c.dueDone ? {} : { doneAt: done ? new Date().toISOString() : null });
  if (!ls.some(l => l.done)) return p.dueDone === undefined ? {} : at(!!p.dueDone);
  const curDone = !!ls.find(l => l.id === c.listId)?.done;
  if (p.listId !== undefined) {
    if (p.listId === c.listId) return {}; // Umsortieren ändert das Häkchen nicht
    const done = !!ls.find(l => l.id === p.listId)?.done;
    return { dueDone: done, doneFrom: done ? (curDone ? c.doneFrom : c.listId) : null, ...at(done) };
  }
  const done = !!p.dueDone;
  const to = done && !curDone ? ls.find(l => l.done)!.id : !done && curDone ? (ls.find(l => l.id === c.doneFrom && !l.done) ?? ls.find(l => !l.done))?.id ?? c.listId : c.listId;
  const top = Math.min(1024, ...d.cards.filter((x: any) => x.listId === to && x.id !== id).map((x: any) => x.pos)) - 1024;
  return { dueDone: done, ...(to !== c.listId ? { listId: to, pos: top, doneFrom: done ? c.listId : null } : {}), ...at(done) };
}

// ---------- Offline-fähige Aktionen (mit lokaler Vorwegnahme im Cache) ----------
export type CardSnap = { card?: any; detail?: unknown };
type Card = { id: string; listId: string; [k: string]: unknown };
export type BulkBody = { ids: string[] } & ({ action: 'move'; list: string } | { action: 'archive' | 'delete' | 'unarchive' | 'restore' } | { action: 'member'; user: string; on: boolean } | { action: 'due'; due: string | null });
const board = (b: string, f: (d: any) => any) => qc.setQueryData(['board', b], (d: any) => (d ? f(d) : d));
const maxPos = (xs: { pos: number }[]) => xs.reduce((a, x) => Math.max(a, x.pos), 0);
const byPos = (a: { pos: number }, b: { pos: number }) => a.pos - b.pos;
const uid = () => crypto.randomUUID(); // Client-IDs: Karten/Listen können offline angelegt und später verlässlich angesprochen werden

const txt = (html: string) => (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);

export const ops = {
  addCard: (b: string, listId: string, title: string, id: string = uid(), top = false) => {
    const dueDone = !!(qc.getQueryData(['board', b]) as any)?.lists.find((l: any) => l.id === listId)?.done; // in einer Endliste gleich erledigt (wie der Server)
    qc.setQueryData(['card', id], { card: { id, listId, title, description: '', due: null, dueDone, doneAt: dueDone ? new Date().toISOString() : null }, labelIds: [], memberIds: [], checklists: [], attachments: [], timeEntries: [], comments: [] }); // Details auch für offline angelegte Karten
    // top: oben in der Liste (wie der Server: kleinste Position − 1024)
    const at = (xs: { pos: number }[]) => (top ? (xs.length ? Math.min(...xs.map(x => x.pos)) : 1024) - 1024 : maxPos(xs) + 1024);
    return send({ method: 'POST', path: `/lists/${listId}/cards`, body: { id, title, ...(top ? { top } : {}) } }, () => board(b, d => ({
      ...d, cards: [...d.cards, { id, listId, title, pos: at(d.cards.filter((c: any) => c.listId === listId)), due: null, dueDone, labelIds: [], chkTotal: 0, chkDone: 0, atts: 0, tasks: [], memberIds: [], timeSec: 0, running: [], images: [], nimg: 0, files: 0, hasDesc: false, excerpt: '', comments: 0 }],
    })));
  },
  // p.base = Wert von Titel/Beschreibung, auf dem die Änderung beruht (Konflikterkennung). Ergebnis: gespeicherter Titel/Beschreibung (nach einer Zusammenführung evtl. anders als gesendet) oder null (der aktuelle Stand gilt)
  patchCard: async (b: string, id: string, p: Record<string, unknown>): Promise<{ title?: string; description?: string } | null> => {
    const apply = (p: Record<string, unknown>) => {
      const fields = { ...Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'base')), ...doneRule(qc.getQueryData(['board', b]), id, p) };
      const face: Record<string, unknown> = Object.fromEntries(Object.entries(fields).filter(([k, v]) => ['title', 'due', 'dueDone', 'doneFrom', 'listId', 'pos'].includes(k) && v !== undefined));
      if (typeof fields.description === 'string') { face.hasDesc = fields.description !== ''; face.excerpt = txt(fields.description); }
      board(b, d => ({ ...d, cards: d.cards.map((c: any) => (c.id === id ? { ...c, ...face } : c)) }));
      qc.setQueryData(['card', id], (d: any) => d && { ...d, card: { ...d.card, ...fields } });
    };
    const sent = await send({ method: 'PATCH', path: `/cards/${id}`, body: p }, () => apply(p));
    if (!sent) return null;
    const body = sent.body as Record<string, any>;
    if (body !== p) apply(body); // zusammengeführtes Ergebnis anzeigen
    return { title: body.title, description: body.description };
  },
  // Löschen legt die Karte in den Papierkorb des Boards; snap() hält vorher fest, was „Rückgängig“ lokal wieder einsetzt
  snapCard: (b: string, id: string): CardSnap => ({ card: (qc.getQueryData(['board', b]) as any)?.cards.find((c: any) => c.id === id), detail: qc.getQueryData(['card', id]) }),
  deleteCard: (b: string, id: string) => send({ method: 'DELETE', path: `/cards/${id}` }, () => {
    board(b, d => ({ ...d, cards: d.cards.filter((c: any) => c.id !== id) }));
    qc.removeQueries({ queryKey: ['card', id] });
  }),
  // Rückgängig (auch offline: läuft in der Warteschlange nach dem Löschen); der Server legt die Karte oben in ihre Liste, so auch die Vorwegnahme
  restoreCard: (b: string, id: string, snap?: CardSnap) => send({ method: 'POST', path: `/cards/${id}/restore` }, () => {
    if (!snap?.card) return;
    board(b, d => d.cards.some((c: any) => c.id === id) || !d.lists.some((l: any) => l.id === snap.card.listId) ? d
      : { ...d, cards: [...d.cards, { ...snap.card, pos: Math.min(1024, ...d.cards.filter((c: any) => c.listId === snap.card.listId).map((c: any) => c.pos)) - 1024 }] });
    if (snap.detail) qc.setQueryData(['card', id], snap.detail);
  }),
  // Archiv: Archivieren geht auch offline (Warteschlange), die Karte verschwindet sofort aus dem Board (Zahl im Filter und an der Liste +1).
  // Zurückholen mit snap („Rückgängig“ direkt danach): an die alte Stelle (keepPos), sonst setzt der Server sie oben in die Liste (die Vorwegnahme entfällt, SSE lädt nach)
  archiveCard: (b: string, id: string) => send({ method: 'POST', path: `/cards/${id}/archive` }, () => {
    const c = (qc.getQueryData(['board', b]) as any)?.cards.find((x: any) => x.id === id);
    board(b, d => ({ ...d, cards: d.cards.filter((x: any) => x.id !== id), archived: (d.archived ?? 0) + (c ? 1 : 0), lists: d.lists.map((l: any) => (c && l.id === c.listId ? { ...l, archived: (l.archived ?? 0) + 1 } : l)) }));
    qc.setQueryData(['card', id], (d: any) => d && { ...d, card: { ...d.card, archivedAt: new Date().toISOString() } });
  }),
  unarchiveCard: (b: string, id: string, snap?: CardSnap) => send({ method: 'POST', path: `/cards/${id}/unarchive`, body: { keepPos: !!snap?.card } }, () => {
    if (!snap?.card) return;
    board(b, d => d.cards.some((c: any) => c.id === id) || !d.lists.some((l: any) => l.id === snap.card.listId) ? d
      : { ...d, cards: [...d.cards, snap.card], archived: Math.max(0, (d.archived ?? 1) - 1), lists: d.lists.map((l: any) => (l.id === snap.card.listId ? { ...l, archived: Math.max(0, (l.archived ?? 1) - 1) } : l)) });
    if (snap.detail) qc.setQueryData(['card', id], snap.detail);
  }),
  // Mehrere Karten auf einmal (Server routes/bulk.ts): ein Eintrag in der Warteschlange, Vorwegnahme wie bei den Einzelaktionen (Endliste über doneRule).
  // Offline gehen Verschieben, Archivieren, Löschen, Fälligkeit und deren „Rückgängig“; Zuordnen nur online (prüft die Leiste). snaps: Karten vor der Aktion (für „Rückgängig“)
  bulk: (b: string, body: BulkBody, snaps: Card[] = []) => send({ method: 'POST', path: `/boards/${b}/cards/bulk`, body }, () => {
    const ids = new Set(body.ids);
    if (body.action === 'move') board(b, d => {
      const li = (id: string) => d.lists.findIndex((l: any) => l.id === id);
      const sel = d.cards.filter((c: any) => ids.has(c.id)).sort((x: any, y: any) => li(x.listId) - li(y.listId) || x.pos - y.pos);
      let pos = maxPos(d.cards.filter((c: any) => c.listId === body.list && !ids.has(c.id)));
      const next = new Map(sel.map((c: any) => [c.id, { ...doneRule(d, c.id, { listId: body.list }), listId: body.list, pos: (pos += 1024) }]));
      return { ...d, cards: d.cards.map((c: any) => (next.has(c.id) ? { ...c, ...(next.get(c.id) as object) } : c)) };
    });
    else if (body.action === 'archive' || body.action === 'delete') {
      board(b, d => {
        const gone = d.cards.filter((c: any) => ids.has(c.id)), per = new Map<string, number>();
        for (const c of gone) per.set(c.listId, (per.get(c.listId) ?? 0) + 1);
        const rest = { ...d, cards: d.cards.filter((c: any) => !ids.has(c.id)) };
        return body.action === 'delete' ? rest : { ...rest, archived: (d.archived ?? 0) + gone.length, lists: d.lists.map((l: any) => (per.has(l.id) ? { ...l, archived: (l.archived ?? 0) + per.get(l.id)! } : l)) };
      });
      for (const id of ids) if (body.action === 'delete') qc.removeQueries({ queryKey: ['card', id], exact: true }); else qc.setQueryData(['card', id], (x: any) => x && { ...x, card: { ...x.card, archivedAt: new Date().toISOString() } });
    } else if (body.action === 'unarchive' || body.action === 'restore') board(b, d => {
      const back = snaps.filter(c => ids.has(c.id) && !d.cards.some((x: any) => x.id === c.id) && d.lists.some((l: any) => l.id === c.listId)), per = new Map<string, number>();
      for (const c of back) per.set(c.listId, (per.get(c.listId) ?? 0) + 1);
      const more = { ...d, cards: [...d.cards, ...back] };
      return body.action === 'restore' ? more : { ...more, archived: Math.max(0, (d.archived ?? 0) - back.length), lists: d.lists.map((l: any) => (per.has(l.id) ? { ...l, archived: Math.max(0, (l.archived ?? 0) - per.get(l.id)!) } : l)) };
    });
    else if (body.action === 'due') {
      board(b, d => ({ ...d, cards: d.cards.map((c: any) => (ids.has(c.id) ? { ...c, due: body.due } : c)) }));
      for (const id of ids) qc.setQueryData(['card', id], (x: any) => x?.card ? { ...x, card: { ...x.card, due: body.due } } : x);
    } else if (body.action === 'member') {
      const on = (m: string[]) => (body.on ? (m.includes(body.user) ? m : [...m, body.user]) : m.filter(u => u !== body.user));
      board(b, d => ({ ...d, cards: d.cards.map((c: any) => (ids.has(c.id) ? { ...c, memberIds: on(c.memberIds) } : c)) }));
      for (const id of ids) qc.setQueryData(['card', id], (x: any) => x?.memberIds ? { ...x, memberIds: on(x.memberIds) } : x);
    }
  }),
  // Kommentar schreiben (auch offline: die Id vom Gerät macht ein erneutes Senden harmlos, at = Zeitpunkt des Schreibens); bis zum Serverstand mit „wird gesendet“
  addComment: (b: string, cardId: string, c: { id: string; body: string; createdAt: string; [k: string]: unknown }) => send({ method: 'POST', path: `/cards/${cardId}/comments`, body: { id: c.id, body: c.body, at: c.createdAt, ...(Array.isArray(c.mentions) && c.mentions.length ? { mentions: c.mentions } : {}) } }, () => {
    qc.setQueryData(['card', cardId], (d: any) => d && { ...d, comments: [{ ...c, pending: true }, ...(d.comments ?? [])] });
    board(b, d => ({ ...d, cards: d.cards.map((x: any) => (x.id === cardId ? { ...x, comments: (x.comments ?? 0) + 1 } : x)) }));
  }),
  toggleTask: (b: string, itemId: string, done: boolean) => send({ method: 'PATCH', path: `/items/${itemId}`, body: { done } }, () => {
    board(b, d => ({ ...d, cards: d.cards.map((c: any) => ({ ...c, tasks: c.tasks.map((t: any) => (t.id === itemId ? { ...t, done } : t)) })) }));
    // nur Kartendetails ändern: ['card', id, 'history'] (Verlauf) liegt unter demselben Präfix und hat keine Checklisten
    qc.setQueriesData({ queryKey: ['card'] }, (d: any) => (d?.checklists ? { ...d, checklists: d.checklists.map((k: any) => ({ ...k, items: k.items.map((i: any) => (i.id === itemId ? { ...i, done } : i)) })) } : d));
  }),
  // persönliche Ansicht (Listenbreite, eigene Farben: Schlüssel, 'none' = Standard, null = wie das Board); nur die übergebenen Felder
  setPrefs: (b: string, p: { listWidth?: number | null; bg?: string | null; cardBg?: string | null; scroll?: 'list' | 'board' | null; listStyle?: 'solid' | 'glass' | null }) => send({ method: 'PUT', path: `/boards/${b}/prefs`, body: p }, () => board(b, d => ({ ...d, prefs: { ...d.prefs, ...p } }))),
  // Sortierung einer Liste nur für mich (null = eigene Reihenfolge)
  setListSort: (b: string, list: string, sort: 'due_asc' | 'due_desc' | null) => send({ method: 'PUT', path: `/lists/${list}/prefs`, body: { sort } }, () => board(b, d => {
    const listSort = { ...(d.prefs?.listSort ?? {}) }; if (sort) listSort[list] = sort; else delete listSort[list];
    return { ...d, prefs: { ...d.prefs, listSort } };
  })),
  addList: (b: string, name: string) => {
    const id = uid();
    return send({ method: 'POST', path: `/boards/${b}/lists`, body: { id, name } }, () => board(b, d => ({ ...d, lists: [...d.lists, { id, name, pos: maxPos(d.lists) + 1024 }] })));
  },
  // Endliste ein/aus; Einschalten hakt die Karten der Liste ab (wie der Server)
  setListDone: (b: string, id: string, done: boolean) => send({ method: 'PATCH', path: `/lists/${id}`, body: { done } }, () => board(b, d => ({
    ...d, lists: d.lists.map((l: any) => (l.id === id ? { ...l, done } : l)), cards: done ? d.cards.map((c: any) => (c.listId === id ? { ...c, dueDone: true } : c)) : d.cards,
  }))),
  renameList: (b: string, id: string, name: string) => send({ method: 'PATCH', path: `/lists/${id}`, body: { name } }, () => board(b, d => ({ ...d, lists: d.lists.map((l: any) => (l.id === id ? { ...l, name } : l)) }))),
  moveList: (b: string, id: string, pos: number) => send({ method: 'PATCH', path: `/lists/${id}`, body: { pos } }, () => board(b, d => ({ ...d, lists: d.lists.map((l: any) => (l.id === id ? { ...l, pos } : l)).sort(byPos) }))),
  deleteList: (b: string, id: string) => send({ method: 'DELETE', path: `/lists/${id}` }, () => board(b, d => ({ ...d, lists: d.lists.filter((l: any) => l.id !== id), cards: d.cards.filter((c: any) => c.listId !== id) }))),
};
