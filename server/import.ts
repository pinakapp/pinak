// Projekt aus Export wiederherstellen: liest eine ZIP-Datei aus dem Export (Format „pinak-export“) und legt daraus ein NEUES Projekt an.
// Gemeinsam für die Route (routes/imports.ts, Upload im Browser) und den Befehl im Container (import-cli.ts → dist/import.js); deshalb ohne Routen, nur mit Bausteinen aus core/app.
// Ablauf: ZIP öffnen (yauzl, ZIP64), projekt.json mit Größengrenze lesen und mit zod prüfen, Personen zuordnen (Kennung, sonst eindeutige E-Mail), Grenzen prüfen (inspect = Vorschau);
// restore entpackt zuerst die Dateien unter neuen Namen in UPLOADS und schreibt dann alles in EINER Transaktion (neue Kennungen überall, Stapel über json_to_recordset).
// Schlägt etwas fehl, bleibt nichts zurück (ROLLBACK, entpackte Dateien gelöscht). Keine Benachrichtigungen; jede Karte bekommt im Verlauf „aus einem Export wiederhergestellt“.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PoolClient } from 'pg';
import yauzl from 'yauzl';
import { z } from 'zod';
import { pool } from './db';
import { type Code, err } from './texts';
import { clean } from './app';
import { HISTORY_DAYS, MAX_ATT_PER_CARD, MAX_BOARDS, MIN_FREE, QUOTA, UPLOADS } from './config';
import { COMMENT_MAX, COMMENTS_PER_CARD, ICON_BG, MAX_PROJECTS, color, diskFree, iso, mimeOf, rmFiles, COLOR_SQL, HEAP_BYTES } from './core';
import { RULE } from './repeat';
import { remapAtt } from '../web/src/attRef';

// Formatversion des Exports: steigt, wenn sich die Bedeutung eines Feldes ändert; der Import liest alle Versionen bis einschließlich dieser
// 2: Listen mit deleted (gelöschte Liste, die noch archivierte Karten hält); Format 1 liest sich weiter (deleted fehlt = false)
export const EXPORT_FORMAT = 2;
// projekt.json braucht beim Lesen ein Vielfaches ihrer Größe im Heap (ein Export mit 75 MB brachte einen Container mit 512 MB beim Wiederherstellen zum Absturz).
// Deshalb höchstens ein Siebtel der Heap-Grenze (512 MB Container → 38 MB, 1 GB → 76 MB, höchstens 128 MB) und höchstens ein Objekt oder eine Liste je 256 Byte Heap
// (ein echter Export hat etwa eine je 350 Byte Datei; eine ZIP-Bombe aus Millionen leerer Objekte scheitert so vor JSON.parse)
const JSON_MAX = Math.min(128 * 1024 ** 2, Math.floor(HEAP_BYTES / 7)), MAX_NODES = Math.floor(HEAP_BYTES / 256), MAX_ENTRIES = 500_000, MAX_FILE = 2147483647, MAX_BG = 10 * 1024 ** 2, MAX_ON_CARD = 4;
const BG_MIMES = ['image/webp', 'image/jpeg'];

// Ablehnung mit Code (Text in texts.ts bzw. der Oberfläche)
export class ImportError extends Error { constructor(public code: Code, public vars: Record<string, string | number> = {}) { super(code); } }
export const importErr = (e: ImportError) => err(e.code, e.vars);

// ---------- Schema (Format 1) ----------
// Streng bei Kennungen, Zeiten und Höchstlängen; nachsichtig bei Darstellungswerten (unbekannte Farbe oder Icon → Standard) und leeren Texten (alte Daten), damit ein Export aus einer anderen Version trotzdem passt
const id = z.string().uuid(), at = iso, atN = iso.nullable().default(null), idN = id.nullable().default(null);
const s = (n: number) => z.string().max(n);
const keyN = z.string().regex(/^[a-z]{2,20}$/).nullable().catch(null);
// Regel einer wiederkehrenden Karte: Liste darf fehlen (dann die der Vorlage), Zeiten als Datum
const REPEAT_IN = z.object({ rule: RULE, startsAt: at, listId: idN, dueDays: z.number().int().min(0).max(60).nullable().default(null),
  dueTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().default(null), whenOpen: z.enum(['skip', 'create']).catch('skip'), endsAt: atN, maxRuns: z.number().int().min(1).max(1000).nullable().default(null) });
const History = z.object({ user: idN, at, kind: z.string().regex(/^[a-z]{2,20}$/), cause: z.string().max(20).nullable().default(null), data: z.record(z.string(), z.unknown()).default({}) });
const Card = z.object({
  id, title: z.string().trim().max(500), descriptionHtml: s(200_000).default(''), pos: z.number().finite(), due: atN, dueDone: z.boolean().default(false), doneAt: atN,
  createdAt: at, archivedAt: atN, archivedBy: idN, archivedAuto: z.boolean().default(false), externalId: z.string().max(200).nullable().default(null), eventResolvedAt: atN,
  labels: z.array(id).max(1000).default([]), members: z.array(id).max(1000).default([]),
  checklists: z.array(z.object({ title: z.string().trim().max(200), pos: z.number().finite().default(0),
    items: z.array(z.object({ text: z.string().trim().max(500), done: z.boolean().default(false), pos: z.number().finite().default(0) })).max(10_000).default([]) })).max(1000).default([]),
  attachments: z.array(z.object({ id, name: z.string().max(255), mime: s(255), size: z.number().int().min(0), onCard: z.boolean().default(false), uploadedBy: idN, createdAt: at,
    file: z.string().max(1000).nullable().default(null) })).max(10_000).default([]),
  comments: z.array(z.object({ user: idN, body: z.string().max(COMMENT_MAX * 2), createdAt: at, editedAt: atN, mentions: z.array(id).max(50).default([]) })).max(100_000).default([]),
  timeEntries: z.array(z.object({ user: id, startedAt: at, endedAt: atN, manual: z.boolean().default(false), editedBy: idN, editedAt: atN })).max(100_000).default([]),
  history: z.array(History).max(100_000).optional(),
  repeat: REPEAT_IN.nullable().default(null).catch(null), // ungültige Regel entfällt
});
const Board = z.object({
  id, name: z.string().trim().max(100), icon: z.string().regex(/^[a-z0-9-]{2,30}$/).nullable().catch(null), iconBg: z.enum(ICON_BG).catch('blau'), bg: keyN,
  cardBg: z.union([color, z.string().regex(/^[a-z]{2,20}$/)]).nullable().catch(null), cardFg: color.nullable().catch(null), listStyle: z.enum(['solid', 'glass']).nullable().catch(null),
  listsLocked: z.boolean().default(false), archiveDays: z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(90)]).nullable().catch(null), dueSoonHours: z.number().int().min(0).max(720).nullable().catch(null), createdAt: at,
  members: z.array(z.object({ user: id, role: z.enum(['viewer', 'editor']) })).max(10_000).default([]),
  labelGroups: z.array(z.object({ id, name: z.string().trim().max(50).default(''), exclusive: z.boolean().default(false), pos: z.number().finite().default(0) })).max(1000).default([]),
  labels: z.array(z.object({ id, name: z.string().trim().max(50).default(''), color: color.catch('#71717a'), pos: z.number().finite().nullable().default(null), groupId: idN })).max(1000).default([]),
  background: z.object({ mime: s(100), size: z.number().int().min(0), file: z.string().max(1000).nullable().default(null) }).nullable().default(null),
  lists: z.array(z.object({ id, name: z.string().trim().max(100), pos: z.number().finite(), done: z.boolean().default(false), deleted: z.boolean().default(false), cards: z.array(Card).max(200_000) })).max(10_000),
});
const Export = z.object({
  format: z.literal('pinak-export'), version: z.number().int().min(1), app: s(50).default(''), exportedAt: at, options: z.object({ attachments: z.boolean(), history: z.boolean() }).partial().default({}),
  people: z.array(z.object({ id, name: s(500), email: s(500).nullable().default(null), service: z.boolean().optional() })).max(100_000), // service: Dienstkonto
  project: z.object({ name: z.string().trim().max(100), timeTracking: z.boolean().default(false), reportPeople: z.boolean().default(true), leads: z.array(id).max(1000).default([]) }),
  boards: z.array(Board),
});
type Data = z.infer<typeof Export>;

// ---------- ZIP lesen ----------
type Zip = { zip: yauzl.ZipFile; entries: Map<string, yauzl.Entry> };
async function openZip(path: string): Promise<Zip> {
  let zip: yauzl.ZipFile;
  try { zip = await yauzl.openPromise(path, { lazyEntries: true, autoClose: false, validateEntrySizes: true }); } catch { throw new ImportError('import-format'); }
  if (zip.entryCount > MAX_ENTRIES) { zip.close(); throw new ImportError('import-format'); }
  const entries = new Map<string, yauzl.Entry>();
  try {
    await new Promise<void>((res, rej) => { zip.on('entry', (e: yauzl.Entry) => { entries.set(e.fileName, e); zip.readEntry(); }); zip.once('end', res); zip.once('error', rej); zip.readEntry(); });
  } catch { zip.close(); throw new ImportError('import-format'); } // ungültige Namen (absolute Pfade, „..“) lehnt yauzl schon hier ab
  return { zip, entries };
}
// projekt.json lesen braucht bis zum Mehrfachen von JSON_MAX an Arbeitsspeicher: immer nur eine Datei zur Zeit (Vorschau und Wiederherstellen mehrerer Personen warten aufeinander)
let reading: Promise<unknown> = Promise.resolve();
const readJson = (z: Zip): Promise<Data> => { const p = reading.then(() => parseJson(z)); reading = p.catch(() => {}); return p; };
// Objekte und Listen außerhalb von Zeichenketten zählen, bis MAX_NODES überschritten ist (ein Durchlauf über die Bytes, ohne etwas anzulegen)
const tooManyNodes = (b: Buffer) => {
  let n = 0, str = false;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (str) { if (c === 92) i++; else if (c === 34) str = false; }
    else if (c === 34) str = true;
    else if ((c === 123 || c === 91) && ++n > MAX_NODES) return true;
  }
  return false;
};
async function parseJson({ zip, entries }: Zip): Promise<Data> {
  const e = entries.get('projekt.json');
  if (!e) throw new ImportError('import-format');
  if (e.uncompressedSize > JSON_MAX) throw new ImportError('import-json-size', { mb: Math.floor(JSON_MAX / 1024 ** 2) });
  const parts: Buffer[] = []; let n = 0;
  try {
    await pipeline(await zip.openReadStreamPromise(e), new Writable({ write(c: Buffer, _e, cb) { n += c.length; if (n > JSON_MAX) return cb(new Error('zu groß')); parts.push(c); cb(); } }));
  } catch { throw new ImportError('import-format'); }
  const buf = Buffer.concat(parts); parts.length = 0;
  if (tooManyNodes(buf)) throw new ImportError('import-json-complex');
  let raw: any;
  try { raw = JSON.parse(buf.toString('utf8')); } catch { throw new ImportError('import-format'); }
  if (raw?.format !== 'pinak-export') throw new ImportError('import-format');
  if (typeof raw.version === 'number' && raw.version > EXPORT_FORMAT) throw new ImportError('import-version', { version: raw.version });
  const r = Export.safeParse(raw);
  if (!r.success) throw new ImportError('import-invalid', { where: r.error.issues[0]?.path.join('.').slice(0, 120) ?? '' });
  return r.data;
}

// ---------- Plan: wer wird wer, was kommt mit, was passt nicht ----------
type Person = { id: string; name: string; email: string | null; canLead: boolean };
export type Preview = Awaited<ReturnType<typeof plan>>['preview'];
async function plan(d: Data, entries: Map<string, yauzl.Entry>, importer: string) {
  // Personen: zuerst über die Kennung (Export aus diesem Pinak), sonst über die E-Mail (nur eindeutige Treffer); wer fehlt, fällt weg
  const refs = new Set<string>(d.project.leads), ref = (v: string | null) => { if (v) refs.add(v); };
  for (const b of d.boards) { b.members.forEach(m => ref(m.user)); for (const l of b.lists) for (const c of l.cards) {
    ref(c.archivedBy); c.members.forEach(ref); c.attachments.forEach(a => ref(a.uploadedBy)); c.comments.forEach(m => { ref(m.user); m.mentions.forEach(ref); });
    c.timeEntries.forEach(t => { ref(t.user); ref(t.editedBy); }); c.history?.forEach(h => ref(h.user)); } }
  const users = new Map<string, Person>(), who = new Map<string, string>(); // users: neue Kennung → Person; who: alte Kennung → neue
  // Dienstkonten (D14) entstehen im neuen Projekt neu, ohne Schlüssel (nie das alte Konto übernehmen: es gehört zum alten Projekt)
  const services = d.people.filter(p => p.service).map(p => ({ old: p.id, id: randomUUID(), name: p.name.slice(0, 60) }));
  for (const s of services) { refs.delete(s.old); who.set(s.old, s.id); users.set(s.id, { id: s.id, name: s.name, email: null, canLead: false }); }
  d.people.filter(p => !p.service).forEach(p => refs.add(p.id));
  const toPerson = (r: any): Person => ({ id: r.id, name: r.name, email: r.email, canLead: r.can_lead });
  for (const r of (await pool.query('SELECT id, name, email, can_lead FROM users WHERE id = ANY($1::uuid[])', [[...refs]])).rows) { users.set(r.id, toPerson(r)); who.set(r.id, r.id); }
  const byMail = d.people.filter(p => !who.has(p.id) && !p.service && p.email).map(p => [p.id, p.email!.toLowerCase()] as const);
  if (byMail.length) {
    const rows = (await pool.query('SELECT id, name, email, can_lead, lower(email) e FROM users WHERE lower(email) = ANY($1::text[])', [byMail.map(x => x[1])])).rows;
    for (const [old, mail] of byMail) { const hit = rows.filter(r => r.e === mail); if (hit.length === 1) { users.set(hit[0].id, toPerson(hit[0])); who.set(old, hit[0].id); } }
  }
  const me = (await pool.query('SELECT id, name, email, can_lead FROM users WHERE id=$1', [importer])).rows[0];
  if (!me) throw new ImportError('user-unknown');
  users.set(me.id, toPerson(me));
  const map = (v: string | null) => (v && who.get(v)) ?? null;
  // Leitung: die importierende Person und die Leitungen aus dem Export, soweit es sie hier gibt
  const leads = [...new Set([importer, ...d.project.leads.map(map).filter((x): x is string => !!x)])];
  const leadSet = new Set(leads), active = new Set(leads.filter(u => users.get(u)?.canLead));
  const count = { boards: d.boards.length, lists: 0, cards: 0, archived: 0, comments: 0, attachments: 0, bytes: 0, times: 0, history: 0 };
  const skipped = { files: 0, times: 0, running: 0 }, problems: { code: Code; vars?: Record<string, string | number> }[] = [];
  const role = new Map<string, { role: 'lead' | 'editor' | 'viewer'; boards: number }>();
  for (const u of leads) role.set(u, { role: 'lead', boards: d.boards.length });
  // was mitkommt: je Anhang bzw. Hintergrund (das Objekt aus dem Export) der Eintrag in der ZIP; jede Datei höchstens einmal (zeigten zwei Anhänge auf dieselbe Datei,
  // verlöre der zweite sie, sobald der erste gelöscht wird)
  const files = new Map<object, yauzl.Entry>(), used = new Set<string>();
  const take = (o: object, file: string | null) => { const e = file ? entries.get(file) : undefined; if (!e || e.fileName.endsWith('/') || used.has(file!)) return null; used.add(file!); files.set(o, e); return e; };
  let perCard = 0, comments = 0, tooBig = 0;
  const cutoff = HISTORY_DAYS ? Date.now() - HISTORY_DAYS * 86400e3 : Infinity;
  for (const b of d.boards) {
    for (const m of b.members) { const u = map(m.user); if (!u || leadSet.has(u)) continue;
      const r = role.get(u); if (!r) role.set(u, { role: m.role, boards: 1 }); else { r.boards++; if (m.role === 'editor') r.role = 'editor'; } }
    const bg = b.background, e = bg && take(bg, bg.file);
    if (bg && e) { if (!BG_MIMES.includes(bg.mime) || e.uncompressedSize > MAX_BG) files.delete(bg); else count.bytes += e.uncompressedSize; }
    for (const l of b.lists) {
      if (!l.deleted) count.lists++;
      for (const c of l.cards) {
        count.cards++; if (c.archivedAt) count.archived++;
        if (c.comments.length > COMMENTS_PER_CARD) comments++;
        count.comments += c.comments.length;
        let n = 0; // Anhänge mit file null wurden beim Export abgewählt (eigener Hinweis), fehlende Dateien zählen als ausgelassen
        for (const a of c.attachments) { const e = take(a, a.file); if (!e) { if (a.file) skipped.files++; continue; } n++; count.attachments++; count.bytes += e.uncompressedSize; if (e.uncompressedSize > MAX_FILE) tooBig++; }
        if (n > MAX_ATT_PER_CARD) perCard++;
        for (const t of c.timeEntries) { if (!t.endedAt) skipped.running++; else if (!map(t.user)) skipped.times++; else count.times++; }
        if (c.history && HISTORY_DAYS) count.history += c.history.filter(h => new Date(h.at).getTime() > cutoff).length;
      }
    }
  }
  if (d.boards.length > MAX_BOARDS) problems.push({ code: 'max-boards', vars: { max: MAX_BOARDS } });
  if (perCard) problems.push({ code: 'import-attachments', vars: { n: perCard, max: MAX_ATT_PER_CARD } });
  if (comments) problems.push({ code: 'import-comments', vars: { n: comments, max: COMMENTS_PER_CARD } });
  if (tooBig) problems.push({ code: 'import-file-size', vars: { n: tooBig } });
  if (QUOTA && count.bytes > QUOTA) problems.push({ code: 'import-quota', vars: { size: gb(count.bytes), quota: gb(QUOTA) } });
  if ((await diskFree()) - count.bytes < MIN_FREE) problems.push({ code: 'disk' });
  if ((await pool.query("SELECT count(*)::int n FROM project_members WHERE user_id=$1 AND role='lead'", [importer])).rows[0].n >= MAX_PROJECTS) problems.push({ code: 'max-projects', vars: { max: MAX_PROJECTS } });
  const svcIds = new Set<string>(services.map(s => s.id));
  const known = [...role].map(([u, r]) => ({ name: users.get(u)!.name, email: users.get(u)!.email, role: r.role, boards: r.boards, me: u === importer, ...(svcIds.has(u) ? { service: true } : {}) }))
    .sort((a, b) => Number(b.me) - Number(a.me) || a.name.localeCompare(b.name, 'de'));
  const unknown = d.people.filter(p => !who.has(p.id)).map(p => ({ name: p.name, email: p.email })).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const preview = { name: d.project.name, exportedAt: d.exportedAt, app: d.app, version: d.version, options: { attachments: d.options.attachments !== false, history: !!d.options.history },
    ...count, skipped, people: known, unknown, problems: problems.map(x => err(x.code, x.vars)), historyOff: !HISTORY_DAYS };
  return { preview, problems, map, leads, users, files, active, cutoff, services };
}
const gb = (n: number) => Number((n / 1024 ** 3).toFixed(1)); // Zahl, formatiert wird beim Anzeigen

// Vorschau: Datei prüfen und zeigen, was entstünde (ohne etwas zu ändern)
export async function inspect(path: string, importer: string): Promise<Preview> {
  const z = await openZip(path);
  try { return (await plan(await readJson(z), z.entries, importer)).preview; } finally { z.zip.close(); }
}

// Stapelweise einfügen: Zeilen als JSON, Spalten mit Typ (eine Anweisung je 1.000 Zeilen, bleibt weit unter der Grenze je Abfrage)
async function bulk(c: PoolClient, table: string, cols: Record<string, string>, rows: Record<string, unknown>[]) {
  const names = Object.keys(cols).join(','), def = Object.entries(cols).map(([k, t]) => `${k} ${t}`).join(',');
  for (let i = 0; i < rows.length; i += 1000)
    await c.query(`INSERT INTO ${table}(${names}) SELECT ${names} FROM json_to_recordset($1::json) AS x(${def})`, [JSON.stringify(rows.slice(i, i + 1000))]);
}

// Während einer Wiederherstellung liegt in UPLOADS die Datei .restore-<id>: Die entpackten Anhänge stehen erst nach dem COMMIT in der Datenbank, sweepOrphans (routes/files.ts) lässt
// sie solange in Ruhe – auch wenn der Befehl im Container (eigener Prozess) wiederherstellt. Ein Kennzeichen älter als 24 Stunden stammt von einem Abbruch und gilt nicht mehr
const MARK = /^\.restore-[0-9a-f-]{36}$/, MARK_MS = 24 * 3600e3;
export async function restoring() {
  let on = false;
  for (const n of await readdir(UPLOADS)) {
    if (!MARK.test(n)) continue;
    const p = `${UPLOADS}/${n}`, st = await stat(p).catch(() => null);
    if (st && Date.now() - st.mtimeMs < MARK_MS) on = true; else await unlink(p).catch(() => {});
  }
  return on;
}
// Wiederherstellen: liest und prüft die Datei erneut (gleicher Stand wie beim Anlegen), entpackt die Dateien und schreibt das Projekt in einer Transaktion
export async function restore(path: string, importer: string, name?: string) {
  const mark = `${UPLOADS}/.restore-${randomUUID()}`;
  await writeFile(mark, '');
  try { return await restoreZip(path, importer, name); } finally { await unlink(mark).catch(() => {}); }
}
async function restoreZip(path: string, importer: string, name?: string) {
  const zf = await openZip(path), written: string[] = [];
  try {
    const d = await readJson(zf), p = await plan(d, zf.entries, importer), title = name?.trim().slice(0, 100) || d.project.name || 'Projekt';
    if (p.problems.length) throw new ImportError(p.problems[0].code, p.problems[0].vars);
    const t0 = Date.now(), { map, active } = p;
    // Dateien zuerst (neue Namen in UPLOADS); sweepOrphans löscht nur unbekannte Dateien, die älter als eine Stunde sind
    const stored = new Map<object, { path: string; size: number }>();
    for (const [o, e] of p.files) {
      const fid = randomUUID(), to = `${UPLOADS}/${fid}`;
      written.push(to);
      try { await pipeline(await zf.zip.openReadStreamPromise(e), createWriteStream(to)); } catch { throw new ImportError('import-format'); }
      stored.set(o, { path: to, size: e.uncompressedSize });
    }
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const projectId = (await c.query('INSERT INTO projects(name, time_tracking, report_people) VALUES($1,$2,$3) RETURNING id', [title, d.project.timeTracking, d.project.reportPeople])).rows[0].id as string;
      await bulk(c, 'project_members', { project_id: 'uuid', user_id: 'uuid', role: 'text' }, p.leads.map(u => ({ project_id: projectId, user_id: u, role: 'lead' })));
      for (const s of p.services) await c.query(`INSERT INTO users(id, sub, name, color, service_project, service_by) VALUES($1, $2, $3, ${COLOR_SQL}, $4, $5)`, [s.id, 'pinak-service:' + s.id, s.name, projectId, importer]);
      const boardIds: string[] = [];
      const ev: Record<string, unknown>[] = [], restoredAt = new Date().toISOString();
      for (const b of d.boards) {
        const boardId = randomUUID(); boardIds.push(boardId);
        const bg = b.background ? stored.get(b.background) : undefined;
        await c.query(`INSERT INTO boards(id, name, project_id, icon, icon_bg, bg, card_bg, card_fg, list_style, lists_locked, archive_days, due_soon_hours, created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [boardId, b.name, projectId, b.icon, b.iconBg, b.bg === 'image' && !bg ? null : b.bg, b.cardBg, b.cardFg, b.listStyle, b.listsLocked, b.archiveDays, b.dueSoonHours ?? null, b.createdAt]);
        if (bg) await c.query('INSERT INTO backgrounds(id, board_id, user_id, mime, size, path) VALUES($1,$2,NULL,$3,$4,$5)', [randomUUID(), boardId, b.background!.mime, bg.size, bg.path]);
const access = new Set(active), members: Record<string, unknown>[] = [];
        for (const m of b.members) { const u = map(m.user); if (u && !p.leads.includes(u) && !access.has(u)) { access.add(u); members.push({ board_id: boardId, user_id: u, role: m.role }); } }
        await bulk(c, 'members', { board_id: 'uuid', user_id: 'uuid', role: 'text' }, members);
        const groups = new Map(b.labelGroups.map(g => [g.id, randomUUID()])), labels = new Map(b.labels.map(l => [l.id, randomUUID()]));
        await bulk(c, 'label_groups', { id: 'uuid', board_id: 'uuid', name: 'text', exclusive: 'boolean', pos: 'float8' }, b.labelGroups.map(g => ({ id: groups.get(g.id), board_id: boardId, name: g.name, exclusive: g.exclusive, pos: g.pos })));
        await bulk(c, 'labels', { id: 'uuid', board_id: 'uuid', name: 'text', color: 'text', pos: 'float8', group_id: 'uuid' },
          b.labels.map(l => ({ id: labels.get(l.id), board_id: boardId, name: l.name, color: l.color, pos: l.pos, group_id: (l.groupId && groups.get(l.groupId)) ?? null })));
        const lists: Record<string, unknown>[] = [], cards: Record<string, unknown>[] = [], cl: Record<string, unknown>[] = [], cm: Record<string, unknown>[] = [], chk: Record<string, unknown>[] = [],
          items: Record<string, unknown>[] = [], atts: Record<string, unknown>[] = [], comments: Record<string, unknown>[] = [], times: Record<string, unknown>[] = [], reps: Record<string, unknown>[] = [];
        const listIds = new Map(b.lists.map(l => [l.id, randomUUID()]));
        // zuordnen und erwähnen nur, wer im Board ist (Personen im Board und wirksame Leitungen), wie in den Routen; erst übersetzen (Kennung aus dem Export → hier), dann prüfen
        const may = (old: string | null) => { const u = map(old); return u && access.has(u) ? u : null; };
        // „nur ein Label“: aus einer exklusiven Gruppe nur das erste (Reihenfolge wie pruneGroup in routes/labels.ts: Position, Name, Kennung)
        const exclusive = new Set(b.labelGroups.filter(g => g.exclusive).map(g => g.id)), labelOf = new Map(b.labels.map(l => [l.id, l]));
        const byOrder = (x: string, y: string) => { const a = labelOf.get(x)!, c = labelOf.get(y)!; return (a.pos ?? Infinity) - (c.pos ?? Infinity) || a.name.localeCompare(c.name) || (a.id < c.id ? -1 : a.id > c.id ? 1 : 0); };
        for (const l of b.lists) {
          // gelöschte Liste: bleibt unsichtbar und hält nur archivierte Karten (wie nach „Liste löschen“); eine Karte darin ohne Archiv wird mit archiviert
          const listId = listIds.get(l.id)!; lists.push({ id: listId, board_id: boardId, name: l.name, pos: l.pos, done: l.done, deleted_at: l.deleted ? restoredAt : null });
          for (const k of l.cards) {
            const cardId = randomUUID();
            if (l.deleted && !k.archivedAt) { k.archivedAt = restoredAt; k.archivedBy = null; k.archivedAuto = false; }
            // Anhänge zuerst: Verweise darauf (att:<Id>) in Beschreibung und Kommentaren bekommen die neuen Kennungen; Verweise auf nicht mitgekommene Anhänge bleiben stehen
            const attMap = new Map<string, string>();
            let onCard = 0;
            for (const a of k.attachments) { const f = stored.get(a); if (!f) continue;
              const on = a.onCard && /^image\/(png|jpeg|gif|webp|avif)$/.test(a.mime) && onCard++ < MAX_ON_CARD;
              const aid = randomUUID(); attMap.set(a.id.toLowerCase(), aid);
              atts.push({ id: aid, card_id: cardId, name: a.name.replace(/[\\/\0]/g, '_'), mime: mimeOf(a.mime), size: f.size, path: f.path, uploaded_by: map(a.uploadedBy), on_card: on, created_at: a.createdAt }); }
            cards.push({ id: cardId, list_id: listId, title: k.title, description: k.descriptionHtml ? clean(remapAtt(k.descriptionHtml, attMap)) : '', pos: k.pos, due: k.due, due_done: k.dueDone, done_at: k.doneAt,
              created_at: k.createdAt, archived_at: k.archivedAt, archived_by: k.archivedAt ? map(k.archivedBy) : null, archived_auto: !!k.archivedAt && k.archivedAuto, external_id: k.externalId, event_resolved_at: k.eventResolvedAt });
            // wiederkehrend: ruht, bis jemand sie im Kartendialog bestätigt (sonst entstünden im neuen Projekt sofort Karten); Liste nur, wenn es sie gibt und sie keine Endliste ist
            if (k.repeat) { const rl = k.repeat.listId ? b.lists.find(x => x.id === k.repeat!.listId && !x.done && !x.deleted) : undefined;
              reps.push({ card_id: cardId, rule: k.repeat.rule, paused: true, starts_at: k.repeat.startsAt, list_id: rl ? listIds.get(rl.id) : null, due_days: k.repeat.dueDays,
                due_time: k.repeat.dueDays === null ? null : k.repeat.dueTime ?? '12:00', when_open: k.repeat.whenOpen, ends_at: k.repeat.endsAt, max_runs: k.repeat.maxRuns, created_by: importer }); }
            const taken = new Set<string>();
            for (const x of [...new Set(k.labels)].filter(x => labelOf.has(x)).sort(byOrder)) { const g = labelOf.get(x)!.groupId;
              if (g && exclusive.has(g)) { if (taken.has(g)) continue; taken.add(g); } cl.push({ card_id: cardId, label_id: labels.get(x)! }); }
            for (const x of new Set(k.members.map(may))) if (x) cm.push({ card_id: cardId, user_id: x });
            for (const h of k.checklists) { const kid = randomUUID(); chk.push({ id: kid, card_id: cardId, title: h.title, pos: h.pos }); for (const i of h.items) items.push({ checklist_id: kid, text: i.text, done: i.done, pos: i.pos }); }
            for (const m of k.comments) comments.push({ id: randomUUID(), card_id: cardId, user_id: map(m.user), body: remapAtt(m.body, attMap).slice(0, COMMENT_MAX), created_at: m.createdAt, edited_at: m.editedAt,
              mentions: [...new Set(m.mentions.map(may).filter(Boolean))] });
            for (const t of k.timeEntries) { const u = map(t.user); if (!u || !t.endedAt) continue; const by = map(t.editedBy);
              times.push({ card_id: cardId, user_id: u, started_at: t.startedAt, ended_at: t.endedAt, manual: t.manual, edited_by: by, edited_at: by ? t.editedAt : null }); }
            if (HISTORY_DAYS) {
              for (const h of k.history ?? []) { if (new Date(h.at).getTime() <= p.cutoff) continue; const data = { ...h.data };
                if (h.kind === 'member' && typeof data.id === 'string') data.id = map(data.id) ?? data.id; // „hat sich zugeordnet“ erkennt die Person an ihrer Kennung
                ev.push({ card_id: cardId, user_id: map(h.user), at: h.at, kind: h.kind, cause: h.cause, data }); }
              ev.push({ card_id: cardId, user_id: importer, at: restoredAt, kind: 'imported', cause: null, data: { exportedAt: d.exportedAt } });
            }
          }
        }
        await bulk(c, 'lists', { id: 'uuid', board_id: 'uuid', name: 'text', pos: 'float8', done: 'boolean', deleted_at: 'timestamptz' }, lists);
        await bulk(c, 'cards', { id: 'uuid', list_id: 'uuid', title: 'text', description: 'text', pos: 'float8', due: 'timestamptz', due_done: 'boolean', done_at: 'timestamptz', created_at: 'timestamptz',
          archived_at: 'timestamptz', archived_by: 'uuid', archived_auto: 'boolean', external_id: 'text', event_resolved_at: 'timestamptz' }, cards);
        await bulk(c, 'card_labels', { card_id: 'uuid', label_id: 'uuid' }, cl);
        await bulk(c, 'card_members', { card_id: 'uuid', user_id: 'uuid' }, cm);
        await bulk(c, 'checklists', { id: 'uuid', card_id: 'uuid', title: 'text', pos: 'float8' }, chk);
        await bulk(c, 'checklist_items', { checklist_id: 'uuid', text: 'text', done: 'boolean', pos: 'float8' }, items);
        await bulk(c, 'attachments', { id: 'uuid', card_id: 'uuid', name: 'text', mime: 'text', size: 'int', path: 'text', uploaded_by: 'uuid', on_card: 'boolean', created_at: 'timestamptz' }, atts);
        await bulk(c, 'comments', { id: 'uuid', card_id: 'uuid', user_id: 'uuid', body: 'text', created_at: 'timestamptz', edited_at: 'timestamptz', mentions: 'uuid[]' }, comments);
        await bulk(c, 'time_entries', { card_id: 'uuid', user_id: 'uuid', started_at: 'timestamptz', ended_at: 'timestamptz', manual: 'boolean', edited_by: 'uuid', edited_at: 'timestamptz' }, times);
        await bulk(c, 'card_repeats', { card_id: 'uuid', rule: 'jsonb', starts_at: 'timestamptz', list_id: 'uuid', due_days: 'int', due_time: 'text', when_open: 'text', ends_at: 'timestamptz', max_runs: 'int', created_by: 'uuid', paused: 'boolean' }, reps);
      }
      await bulk(c, 'card_events', { card_id: 'uuid', user_id: 'uuid', at: 'timestamptz', kind: 'text', cause: 'text', data: 'jsonb' }, ev);
      await c.query('COMMIT');
      written.length = 0; // gehören jetzt zum Projekt
      return { projectId, boardId: boardIds[0] ?? null, ms: Date.now() - t0, ...p.preview };
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  } finally {
    zf.zip.close();
    if (written.length) await rmFiles(written);
  }
}
export const dropFile = (path: string) => unlink(path).catch(() => {});
