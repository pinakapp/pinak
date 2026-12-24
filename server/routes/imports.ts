// Projekt aus Export wiederherstellen im Browser: ZIP hochladen → Vorschau → wiederherstellen (läuft im Hintergrund, die Oberfläche fragt den Stand ab).
// Nur Personen aus der Gruppe der Projektleiter (wie „Projekt anlegen“), nur mit Sitzung (nicht in KEY_ROUTES). Logik in ../import.ts, Befehl im Container: import-cli.ts.
// Hochgeladene Dateien liegen als import-<id>.zip in UPLOADS (sweepOrphans räumt übrig gebliebene nach zwei Stunden weg), höchstens eine je Person, eine Stunde lang.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { pool } from '../db';
import { err } from '../texts';
import { app } from '../app';
import { IMPORT_MAX, UPLOADS } from '../config';
import { claimDisk, ok, pid, projectName, heavy, heavySlot, HEAVY_SLOTS } from '../core';
import { ImportError, dropFile, importErr, inspect, restore } from '../import';

type Job = { uid: string; path: string; state: 'ready' | 'running' | 'done' | 'failed'; result?: { projectId: string; boardId: string | null }; error?: object; timer?: NodeJS.Timeout };
const jobs = new Map<string, Job>(), KEEP_MS = 3600e3;
let busy = false; // eine Wiederherstellung zur Zeit (Platte und Datenbank)
const uploading = new Set<string>(); // Personen mit laufendem Upload: der Platz je Person ist vor dem Lesen der Datei belegt (sonst behielte jede gleichzeitige Anfrage ihre Vorschau)
const drop = (id: string) => { const j = jobs.get(id); if (!j || j.state === 'running') return; clearTimeout(j.timer); jobs.delete(id); void dropFile(j.path); };
const keep = (id: string, j: Job) => { clearTimeout(j.timer); j.timer = setTimeout(() => drop(id), KEEP_MS).unref(); };
const mayLead = async (uid: string) => !!(await pool.query('SELECT can_lead FROM users WHERE id=$1', [uid])).rows[0]?.can_lead;
const gb = (n: number) => Number((n / 1024 ** 3).toFixed(1)); // Zahl, formatiert wird beim Anzeigen

app.post('/api/imports', { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
  if (!IMPORT_MAX) return reply.code(403).send(err('import-off'));
  if (!(await mayLead(req.uid))) return reply.code(403).send(err('projects-lead-group'));
  const incoming = Number(req.headers['content-length']) || 0;
  if (incoming > IMPORT_MAX + 1024 ** 2) return reply.code(413).send(err('import-too-large', { gb: gb(IMPORT_MAX) }));
  if (uploading.has(req.uid)) return reply.code(409).send(err('import-running'));
  for (const [id, j] of jobs) if (j.uid === req.uid && j.state === 'running') return reply.code(409).send(err('import-running'));
  uploading.add(req.uid); // ab hier synchron belegt; Freigabe in finally
  let release: (() => void) | null = null;
  try {
    // Platz für die ganze Datei belegen, solange sie geschrieben und geprüft wird (ohne Größenangabe die erlaubte Höchstgröße)
    release = await claimDisk(Math.min(incoming || Infinity, IMPORT_MAX + 1024 ** 2));
    if (!release) { req.log.warn('Import abgelehnt: Datenträger fast voll (UPLOAD_MIN_FREE_MB)'); return reply.code(507).send(err('disk')); }
    for (const [id, j] of jobs) if (j.uid === req.uid) drop(id); // neue Datei ersetzt die vorige
    const f = await req.file({ limits: { fileSize: IMPORT_MAX } }); if (!f) return reply.code(400).send(err('file-missing'));
    const id = randomUUID(), path = `${UPLOADS}/import-${id}.zip`;
    try { await pipeline(f.file, createWriteStream(path)); } catch (e) { await dropFile(path); throw e; } finally { release(); } // geschrieben: die Datei belegt den Platz jetzt selbst
    if (f.file.truncated) { await dropFile(path); return reply.code(413).send(err('import-too-large', { gb: gb(IMPORT_MAX) })); }
    // Vorschau liest projekt.json ganz: allein unter den schweren Antworten
    if (!(await heavy(req, reply, HEAVY_SLOTS))) { await dropFile(path); return reply; }
    try {
      const preview = await inspect(path, req.uid), j: Job = { uid: req.uid, path, state: 'ready' };
      jobs.set(id, j); keep(id, j);
      return { id, ...preview };
    } catch (e) { await dropFile(path); if (e instanceof ImportError) return reply.code(400).send(importErr(e)); throw e; }
  } finally { uploading.delete(req.uid); release?.(); }
});

// Wiederherstellen starten (Antwort sofort; ein großes Projekt braucht länger, als eine Anfrage offen bleiben sollte)
app.post('/api/imports/:id/run', async (req, reply) => {
  const id = pid(req), { name } = z.object({ name: projectName }).parse(req.body), j = jobs.get(id);
  if (!j || j.uid !== req.uid || j.state === 'done' || j.state === 'failed') return reply.code(404).send(err('import-gone'));
  if (j.state !== 'ready' || busy) return reply.code(409).send(err('import-running'));
  if (!(await mayLead(req.uid))) return reply.code(403).send(err('projects-lead-group'));
  j.state = 'running'; busy = true; clearTimeout(j.timer);
  const log = req.log;
  void heavySlot().then(free => restore(j.path, req.uid, name).finally(free)).then(r => { // allein unter den schweren Antworten
    j.state = 'done'; j.result = { projectId: r.projectId, boardId: r.boardId };
    log.info({ import: { project: r.projectId, ms: r.ms, boards: r.boards, cards: r.cards, attachments: r.attachments, bytes: r.bytes, times: r.times, history: r.history, unknown: r.unknown.length, skipped: r.skipped } }, 'Projekt wiederhergestellt');
  }, e => {
    j.state = 'failed'; j.error = e instanceof ImportError ? importErr(e) : err('internal');
    if (e instanceof ImportError) log.warn({ code: e.code }, 'Projekt-Wiederherstellung abgelehnt'); else log.error(e, 'Projekt-Wiederherstellung fehlgeschlagen');
  }).finally(() => { busy = false; void dropFile(j.path); keep(id, j); });
  return reply.code(202).send({ state: 'running' });
});
app.get('/api/imports/:id', async (req, reply) => {
  const j = jobs.get(pid(req)); if (!j || j.uid !== req.uid) return reply.code(404).send(err('import-gone'));
  return { state: j.state, ...j.result, ...(j.error && { error: j.error }) };
});
app.delete('/api/imports/:id', async (req, reply) => {
  const id = pid(req), j = jobs.get(id); if (j && j.uid === req.uid) drop(id);
  return ok(reply);
});
