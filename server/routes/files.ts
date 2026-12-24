// Anhänge, Vorschaubilder und Hintergrundbilder mit Speichergrenzen; sweepOrphans räumt verwaiste Dateien auf.
import { randomUUID, createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { createWriteStream, createReadStream } from 'node:fs';
import { unlink, stat as fstat, writeFile, readdir } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { pool } from '../db';
import { err, errKey } from '../texts';
import { app, notify, bump } from '../app';
import { MAX_ATT_PER_CARD, tooManyAttachments, QUOTA, MIN_FREE, UPLOADS, fileTooLarge, UPLOAD_LIMITS, BASE, isInternal } from '../config';
import { pid, guard, Q, usedBy, quotaFull, diskFree, claimDisk, lockProject, IMG_MIMES, ok, inTx, can, ARCHIVED, mimeOf } from '../core';
import { restoring } from '../import';
import { logCard } from '../history';
import { createLink, openLinks, useLink, usable, busyLinks, LINKS_PER_KEY, LINK_TRIES, STREAM_MAX_MS, STREAM_IDLE_MS, STREAMS_MAX } from '../upload-links';

// ---------- Anhänge (nur Download, nie inline ausgeliefert) ----------
// Speichern eines Anhangs, gemeinsam für das Formular (Oberfläche, Kurzbefehle, MCP add_attachment) und den Upload-Link (PUT /api/uploads/:token):
// Rechte, Anzahl je Karte, Kontingent, Reserve auf dem Datenträger, Nachprüfung unter der Projektsperre, Verlauf und notify an einer Stelle.
// expect: Größe und sha256 aus dem Upload-Link; weicht die Datei ab, wird sie gelöscht (422 upload-mismatch)
type Incoming = { stream: NodeJS.ReadableStream; name: string; mime: string; truncated: () => boolean };
async function storeAttachment(req: FastifyRequest, reply: FastifyReply, id: string, open: () => Promise<Incoming | undefined>, expect?: { size: number; sha256: string }) {
  const b = await guard(req, reply, Q.card, id); if (!b) return;
  if ((await pool.query('SELECT count(*)::int n FROM attachments WHERE card_id=$1', [id])).rows[0].n >= MAX_ATT_PER_CARD) return reply.code(400).send(tooManyAttachments());
  const projectId = (await pool.query('SELECT project_id FROM boards WHERE id=$1', [b])).rows[0]?.project_id as string | undefined;
  if (!projectId) return reply.code(404).send(err('not-found'));
  // Vorprüfung mit der angekündigten Größe (spart das Schreiben einer Datei, die ohnehin abgelehnt würde); genau geprüft wird nach dem Schreiben
  const incoming = Number(req.headers['content-length']) || 0;
  if (QUOTA) { const used = await usedBy(pool, projectId); if (used + incoming > QUOTA) return reply.code(409).send(quotaFull(used)); }
  // Platz für die ganze Dauer des Schreibens belegen (gleichzeitige Uploads teilen sich die Reserve nicht); ohne Größenangabe zählt die größte erlaubte Datei
  const release = await claimDisk(Math.min(incoming || Infinity, UPLOAD_LIMITS.maxFileBytes + 1024 ** 2));
  if (!release) { req.log.warn({ minFree: MIN_FREE }, 'Upload abgelehnt: Datenträger fast voll (UPLOAD_MIN_FREE_MB)'); return reply.code(507).send(err('disk')); }
  const fid = randomUUID(), path = `${UPLOADS}/${fid}`;
  let size = 0, sha256 = '', name = '';
  try {
    const f = await open(); if (!f) return reply.code(400).send(err('file-missing'));
    const h = createHash('sha256');
    const count = new Transform({ transform(c: Buffer, _e, done) { h.update(c); size += c.length; done(null, c); } });
    try { await pipeline(f.stream, count, createWriteStream(path)); } finally { release(); } // geschrieben: die Datei belegt den Platz jetzt selbst
    if (f.truncated()) { await unlink(path); return reply.code(413).send(fileTooLarge()); }
    sha256 = h.digest('hex');
    if (expect && (size !== expect.size || sha256 !== expect.sha256)) { await unlink(path); return reply.code(422).send(err('upload-mismatch', { size, sha256 })); }
    // Grenze und Eintrag unter der Sperre des Projekts: gleichzeitige Uploads können die Grenze nicht gemeinsam überschreiten
    const rejected = await lockProject(projectId, async c => {
      // während des Uploads archiviert, gelöscht oder aus dem Board genommen: jetzt nicht mehr eintragen; FOR SHARE wartet auf ein gleichzeitiges Archivieren
      const k = (await c.query('SELECT archived_at FROM cards WHERE id=$1 AND deleted_at IS NULL FOR SHARE', [id])).rows[0];
      if (!k || !(await can(b, req, 2, c))) return { status: 404, body: err('not-found') };
      // Schlüssel während der Übertragung widerrufen oder abgelaufen: nicht mehr eintragen (Upload-Link 404 wie im Hook, sonst 401 wie bei jeder Anfrage mit Schlüssel)
      if (req.key && !(await c.query('SELECT 1 FROM api_keys WHERE id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())', [req.key.id])).rowCount)
        return req.upload ? { status: 404, body: err('not-found') } : { status: 401, body: errKey('unauthenticated') };
      if (k.archived_at) return { status: 409, body: ARCHIVED };
      if ((await c.query('SELECT count(*)::int n FROM attachments WHERE card_id=$1', [id])).rows[0].n >= MAX_ATT_PER_CARD) return { status: 400, body: tooManyAttachments() };
      if (QUOTA) { const used = await usedBy(c, projectId); if (used + size > QUOTA) return { status: 409, body: quotaFull(used) }; }
      name = f.name.replace(/[\\/\0]/g, '_').slice(0, 255);
      await c.query('INSERT INTO attachments(id,card_id,name,mime,size,path,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7)', [fid, id, name, mimeOf(f.mime), size, path, req.uid]);
      await logCard(c, req, id, { kind: 'file', data: { name, on: true } });
      return null;
    });
    if (rejected) { await unlink(path); return reply.code(rejected.status).send(rejected.body); }
  } catch (e) { await unlink(path).catch(() => {}); throw e; } finally { release(); } // abgebrochener Upload / DB-Fehler: keine Datei-Leiche
  notify(b); return { id: fid, name, size, sha256 };
}
app.post('/api/cards/:id/attachments', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
  const r = await storeAttachment(req, reply, pid(req), async () => { const f = await req.file(); return f && { stream: f.file, name: f.filename, mime: f.mimetype, truncated: () => f.file.truncated }; });
  return r && 'sha256' in r ? { id: r.id } : r; // Antwort wie bisher (sonst ist schon geantwortet)
});
// Upload-Link anlegen (MCP create_upload_link): nur als interner Aufruf aus MCP mit Schlüssel (nicht mit Sitzung, nicht aus v1).
// Vorprüfung wie beim Upload (Rechte, archiviert, Größe, Anzahl, Kontingent), damit nichts erst nach der Übertragung scheitert; genau geprüft wird beim Upload
app.post('/api/cards/:id/upload-links', async (req, reply) => {
  if (!req.key || !isInternal(req) || req.headers['x-pinak-via'] !== undefined) return reply.code(403).send(errKey('forbidden'));
  const id = pid(req), b = await guard(req, reply, Q.card, id); if (!b) return;
  const a = z.object({ name: z.string().trim().min(1).max(255).refine(n => !/[\\/\0]/.test(n)), mime: z.string().max(255), size: z.number().int().min(1), sha256: z.string().regex(/^[0-9a-fA-F]{64}$/) }).parse(req.body);
  if (a.size > UPLOAD_LIMITS.maxFileBytes) return reply.code(413).send(fileTooLarge());
  if ((await pool.query('SELECT count(*)::int n FROM attachments WHERE card_id=$1', [id])).rows[0].n >= MAX_ATT_PER_CARD) return reply.code(400).send(tooManyAttachments());
  const projectId = (await pool.query('SELECT project_id FROM boards WHERE id=$1', [b])).rows[0]?.project_id as string;
  if (QUOTA) { const used = await usedBy(pool, projectId); if (used + a.size > QUOTA) return reply.code(409).send(quotaFull(used)); }
  if (openLinks(req.key.id) >= LINKS_PER_KEY) return reply.code(409).send(err('upload-links', { max: LINKS_PER_KEY }));
  const { token, expires } = createLink({ keyId: req.key.id, cardId: id, name: a.name, mime: mimeOf(a.mime), size: a.size, sha256: a.sha256.toLowerCase() });
  return { url: `${BASE}/api/uploads/${token}`, expiresAt: expires.toISOString(), tries: LINK_TRIES };
});
// Upload über den Link: Rumpf = die Datei (curl -T), kein Formular. Anmeldung, Schlüssel und Link prüft der Hook in auth.ts (req.upload).
// Eigener Bereich, damit nur diese Route den Rumpf ungelesen als Stream bekommt; die Größe steht im Link, Content-Length muss genau passen.
app.register(async f => {
  f.removeAllContentTypeParsers();
  f.addContentTypeParser('*', (_req, _payload, done) => done(null)); // Rumpf bleibt in req.raw
  f.put('/api/uploads/:token', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const l = req.upload!;
    if (!usable(l)) return reply.code(404).send(err('not-found')); // während der Prüfung im Hook von einer anderen Anfrage verbraucht oder abgelaufen
    if (l.busy) return reply.code(409).send(err('upload-busy'));
    if (req.headers['content-length'] !== String(l.size)) return reply.code(422).send(err('upload-length', { size: l.size })); // zählt nicht als Versuch
    if (busyLinks() >= STREAMS_MAX) return reply.code(503).header('retry-after', 60).send(err('uploads-full')); // zählt nicht als Versuch
    l.busy = true; l.tries++; // ab hier ohne await bis zum Start: keine zweite Anfrage kommt dazwischen
    // Zeitgrenze für die Übertragung: höchstens STREAM_MAX_MS insgesamt und STREAM_IDLE_MS ohne Daten; dann wird die Verbindung getrennt,
    // storeAttachment löscht die angefangene Datei und gibt den belegten Platz frei. Das Socket-Timeout liest selbst nichts (der Rumpf bleibt für pipeline)
    const sock = req.raw.socket; let cut = false;
    const stop = () => { cut = true; req.log.warn('Upload-Link: Übertragung abgebrochen (Zeitgrenze)'); sock.destroy(); };
    const total = setTimeout(stop, STREAM_MAX_MS); sock.setTimeout(STREAM_IDLE_MS, stop);
    try {
      const r = await storeAttachment(req, reply, l.cardId, async () => ({ stream: req.raw, name: l.name, mime: l.mime, truncated: () => false }), l);
      if (r && 'sha256' in r) { useLink(l); return r; }
      return r;
    } catch (e) { if (cut) return reply; throw e; } // Verbindung schon getrennt: keine Antwort, kein Fehler im Protokoll
    finally { l.busy = false; clearTimeout(total); sock.setTimeout(0); sock.removeListener('timeout', stop); }
  });
});
app.get('/api/attachments/:id/download', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.att, id, 1); if (!b) return;
  const a = (await pool.query('SELECT name,path FROM attachments WHERE id=$1', [id])).rows[0];
  if (!a) return reply.code(404).send(err('not-found'));
  // Größe von der Datei selbst (weicht sie nach einer Teilwiederherstellung von der Datenbank ab, hinge der Download); fehlt die Datei, 404 statt 500
  const st = await fstat(a.path).catch(() => null);
  if (!st?.isFile()) { req.log.warn(`Anhang ${id}: Datei fehlt`); return reply.code(404).send(err('not-found')); }
  return reply.header('content-type', 'application/octet-stream').header('content-length', st.size)
    .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(a.name)}`).send(createReadStream(a.path));
});
// Bild auf der Karte im Board zeigen: ab Bearbeiter, gilt für alle, höchstens MAX_ON_CARD je Karte (Karte gesperrt, damit gleichzeitige Wahl die Grenze nicht überschreitet).
// Auch für API-Schlüssel (MCP set_card_images) und mit Verlaufseintrag „oncard“ (nur bei einer echten Änderung)
const MAX_ON_CARD = 4;
app.patch('/api/attachments/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.att, id); if (!b) return;
  const { onCard } = z.object({ onCard: z.boolean() }).parse(req.body);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const a = (await c.query(`SELECT a.card_id, a.name, a.on_card, a.mime IN ${IMG_MIMES} img FROM attachments a JOIN cards k ON k.id=a.card_id WHERE a.id=$1 FOR UPDATE OF k`, [id])).rows[0];
    if (!a) { await c.query('ROLLBACK'); return reply.code(404).send(err('not-found')); }
    if (onCard && !a.img) { await c.query('ROLLBACK'); return reply.code(400).send(err('not-image')); }
    if (onCard && (await c.query('SELECT count(*)::int n FROM attachments WHERE card_id=$1 AND on_card AND id<>$2', [a.card_id, id])).rows[0].n >= MAX_ON_CARD) {
      await c.query('ROLLBACK'); return reply.code(409).send(err('max-on-card', { max: MAX_ON_CARD }));
    }
    await c.query('UPDATE attachments SET on_card=$2 WHERE id=$1', [id, onCard]);
    if (a.on_card !== onCard) await logCard(c, req, a.card_id, { kind: 'oncard', data: { name: a.name, on: onCard } });
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  notify(b); return ok(reply);
});
app.delete('/api/attachments/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.att, id); if (!b) return;
  const a = await inTx(async c => {
    const a = (await c.query('DELETE FROM attachments WHERE id=$1 RETURNING path, card_id, name', [id])).rows[0];
    if (a) await logCard(c, req, a.card_id, { kind: 'file', data: { name: a.name, on: false } });
    return a;
  });
  if (a) { await unlink(a.path).catch(() => {}); await unlink(a.path + '.thumb').catch(() => {}); }
  notify(b); return ok(reply);
});

// ---------- Hintergrundbilder ----------
// for=board: Vorgabe für alle (Projektleitung), for=me: nur für mich (ab Betrachter). Der Browser verkleinert das Bild vorher auf WebP oder JPEG; eins je Board und Person,
// ein neues ersetzt das alte. Zählt zum Speicher des Projekts. Hochladen wählt das Bild gleich aus (bg = 'image'), Löschen setzt die Wahl zurück.
const MAX_BG = 4 * 1024 * 1024;
const bgScope = (req: any) => z.enum(['board', 'me']).parse(req.query?.for);
app.post('/api/boards/:id/background', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
  const id = pid(req), scope = bgScope(req); if (!(await can(id, req, scope === 'board' ? 3 : 1))) return reply.code(404).send(err('not-found'));
  const projectId = (await pool.query('SELECT project_id FROM boards WHERE id=$1', [id])).rows[0]?.project_id as string | undefined;
  if (!projectId) return reply.code(404).send(err('not-found'));
  if ((await diskFree()) - MAX_BG < MIN_FREE) { req.log.warn('Hintergrundbild abgelehnt: Datenträger fast voll (UPLOAD_MIN_FREE_MB)'); return reply.code(507).send(err('disk')); }
  const f = await req.file({ limits: { fileSize: MAX_BG } }); if (!f) return reply.code(400).send(err('file-missing'));
  let buf: Buffer; try { buf = await f.toBuffer(); } catch (e: any) { if (e?.code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(413).send(err('image-too-large', { mb: MAX_BG / 1024 ** 2 })); throw e; }
  if (f.file.truncated) return reply.code(413).send(err('image-too-large', { mb: MAX_BG / 1024 ** 2 }));
  const mime = buf.subarray(8, 12).toString('ascii') === 'WEBP' ? 'image/webp' : buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : null;
  if (!mime) return reply.code(400).send(err('image-type'));
  const uid = scope === 'board' ? null : req.uid, fid = randomUUID(), path = `${UPLOADS}/${fid}`, prev = { path: '' };
  await writeFile(path, buf);
  try {
    const full = await lockProject(projectId, async c => {
      const old = (await c.query('SELECT path, size FROM backgrounds WHERE board_id=$1 AND user_id IS NOT DISTINCT FROM $2', [id, uid])).rows[0];
      if (QUOTA) { const used = await usedBy(c, projectId); if (used - (old?.size ?? 0) + buf.length > QUOTA) return used; } // das ersetzte Bild zählt nicht mit
      await c.query('DELETE FROM backgrounds WHERE board_id=$1 AND user_id IS NOT DISTINCT FROM $2', [id, uid]);
      await c.query('INSERT INTO backgrounds(id,board_id,user_id,mime,size,path) VALUES($1,$2,$3,$4,$5,$6)', [fid, id, uid, mime, buf.length, path]);
      if (uid) await c.query(`INSERT INTO board_prefs(board_id,user_id,bg) VALUES($1,$2,'image') ON CONFLICT (board_id,user_id) DO UPDATE SET bg='image'`, [id, uid]);
      else await c.query(`UPDATE boards SET bg='image' WHERE id=$1`, [id]);
      prev.path = old?.path ?? ''; return null;
    });
    if (full !== null) { await unlink(path); return reply.code(409).send(quotaFull(full)); }
  } catch (e) { await unlink(path).catch(() => {}); throw e; }
  if (prev.path) await unlink(prev.path).catch(() => {});
  if (!uid) notify(id, true); else bump(id);
  return { id: fid };
});
app.delete('/api/boards/:id/background', async (req, reply) => {
  const id = pid(req), scope = bgScope(req); if (!(await can(id, req, scope === 'board' ? 3 : 1))) return reply.code(404).send(err('not-found'));
  const uid = scope === 'board' ? null : req.uid;
  const g = (await pool.query('DELETE FROM backgrounds WHERE board_id=$1 AND user_id IS NOT DISTINCT FROM $2 RETURNING path', [id, uid])).rows[0];
  if (uid) await pool.query(`UPDATE board_prefs SET bg=NULL WHERE board_id=$1 AND user_id=$2 AND bg='image'`, [id, uid]);
  else await pool.query(`UPDATE boards SET bg=NULL WHERE id=$1 AND bg='image'`, [id]);
  if (g) await unlink(g.path).catch(() => {});
  if (!uid) notify(id, true); else bump(id);
  return ok(reply);
});
// Ausliefern: das Bild des Boards für alle im Board, ein eigenes nur für die Person selbst (sonst 404). Neue Bilder bekommen eine neue Id, deshalb lange cachebar.
app.get('/api/backgrounds/:id', async (req, reply) => {
  const g = (await pool.query('SELECT board_id, user_id, mime, path FROM backgrounds WHERE id=$1', [pid(req)])).rows[0];
  if (!g || (g.user_id && g.user_id !== req.uid) || !(await can(g.board_id, req, 1))) return reply.code(404).send(err('not-found'));
  if (!(await fstat(g.path).catch(() => null))) { req.log.warn(`Hintergrundbild ${pid(req)}: Datei fehlt`); return reply.code(404).send(err('not-found')); }
  return reply.header('content-type', g.mime).header('content-disposition', 'inline').header('content-security-policy', "default-src 'none'; sandbox")
    .header('cache-control', 'private, max-age=31536000, immutable').send(createReadStream(g.path));
});

// ---------- Bildvorschau (nur Raster-Bilder, nie SVG/HTML) ----------
const RASTER = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];
const sendImage = (reply: any, mime: string, path: string, thumb = false) => reply.header('x-pinak-thumb', thumb ? '1' : '0').header('content-type', mime).header('content-disposition', 'inline')
  .header('content-security-policy', "default-src 'none'; sandbox").header('cache-control', 'private, max-age=3600').send(createReadStream(path));
app.get('/api/attachments/:id/preview', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.att, id, 1); if (!b) return;
  const a = (await pool.query('SELECT mime,path FROM attachments WHERE id=$1', [id])).rows[0];
  if (!a) return reply.code(404).send(err('not-found'));
  if (!RASTER.includes(a.mime)) return reply.code(415).send(err('thumb-missing'));
  return sendImage(reply, a.mime, a.path);
});
app.get('/api/attachments/:id/thumb', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.att, id, 1); if (!b) return;
  const a = (await pool.query('SELECT mime,path,thumb_mime FROM attachments WHERE id=$1', [id])).rows[0];
  if (!a) return reply.code(404).send(err('not-found'));
  if (a.thumb_mime) return sendImage(reply, a.thumb_mime, a.path + '.thumb', true);
  if (RASTER.includes(a.mime)) return sendImage(reply, a.mime, a.path);
  return reply.code(415).send(err('thumb-missing'));
});
// Vorschaubild: nur einmal und nur von der Person, die den Anhang hochgeladen hat (alte Anhänge ohne uploaded_by: von allen Bearbeitern), sonst ließe sich jedem Anhang ein irreführendes Bild geben
const THUMB_TAKEN = err('thumb-taken');
app.post('/api/attachments/:id/thumb', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.att, id, 2, { archived: true }); if (!b) return; // auch an archivierten Karten (keine inhaltliche Änderung)
  const may = (await pool.query('SELECT 1 FROM attachments WHERE id=$1 AND thumb_mime IS NULL AND (uploaded_by IS NULL OR uploaded_by=$2)', [id, req.uid])).rowCount;
  if (!may) return reply.code(403).send(THUMB_TAKEN);
  const f = await req.file({ limits: { fileSize: 1024 * 1024 } }); if (!f) return reply.code(400).send(err('file-missing')); // Grenze schon beim Lesen, sonst landen Dateien bis zur konfigurierten Upload-Grenze im Speicher
  let buf: Buffer; try { buf = await f.toBuffer(); } catch (e: any) { if (e?.code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(413).send(err('thumb-too-large')); throw e; }
  if (f.file.truncated) return reply.code(413).send(err('thumb-too-large'));
  const mime = buf.subarray(8, 12).toString('ascii') === 'WEBP' ? 'image/webp' : buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : null;
  if (!mime) return reply.code(400).send(err('image-type'));
  // in einer Anweisung beanspruchen (zwei gleichzeitige Uploads: nur einer gewinnt), dann schreiben; klappt das Schreiben nicht, wieder freigeben
  const a = (await pool.query('UPDATE attachments SET thumb_mime=$2 WHERE id=$1 AND thumb_mime IS NULL AND (uploaded_by IS NULL OR uploaded_by=$3) RETURNING path', [id, mime, req.uid])).rows[0];
  if (!a) return reply.code(403).send(THUMB_TAKEN);
  try { await writeFile(a.path + '.thumb', buf); } catch (e) { await pool.query('UPDATE attachments SET thumb_mime=NULL WHERE id=$1', [id]); throw e; }
  notify(b); return ok(reply);
});

// verwaiste Upload-Dateien (abgebrochene Uploads, Reste nach Fehlern) entfernen; nur UUID-Dateinamen, nur ältere als 1 Stunde.
// Jede Tabelle mit Dateien in UPLOADS muss hier stehen (fehlten sie, verschwänden zum Beispiel Hintergrundbilder beim nächsten Start).
// Dazu hochgeladene Exporte (import-<id>.zip, routes/imports.ts), die nach einem Neustart niemand mehr braucht: älter als 2 Stunden (eine Vorschau gilt 1 Stunde)
export const sweepOrphans = async () => {
  try {
    if (await restoring()) { app.log.info('Aufräumen verwaister Uploads übersprungen: eine Wiederherstellung läuft'); return; } // ihre Dateien stehen erst nach dem Abschluss in der Datenbank
    const known = new Set((await pool.query('SELECT path FROM attachments UNION ALL SELECT path FROM backgrounds')).rows.flatMap(r => [r.path as string, r.path + '.thumb']));
    for (const n of await readdir(UPLOADS)) {
      const p = `${UPLOADS}/${n}`;
      const zip = /^import-[0-9a-f-]{36}\.zip$/.test(n);
      if (known.has(p) || !(zip || /^[0-9a-f-]{36}(\.thumb)?$/.test(n))) continue;
      const st = await fstat(p);
      if (st.isFile() && Date.now() - st.mtimeMs > (zip ? 2 : 1) * 3600e3) await unlink(p);
    }
  } catch (e) { app.log.warn(e, 'Aufräumen verwaister Uploads fehlgeschlagen'); }
};
