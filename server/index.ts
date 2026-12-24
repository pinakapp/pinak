// Start: Routen in dieser Reihenfolge laden (jede Datei unter routes/ registriert ihre Routen beim Import), dann Oberfläche, MCP, Start und Hintergrundläufe.
import './routes/auth';
import './routes/account';
import './routes/feeds';
import './routes/projects';
import './routes/export';
import './routes/imports';
import './routes/boards';
import './routes/cards';
import './routes/bulk'; // mehrere Karten auf einmal
import './routes/repeats';
import './routes/trash';
import './routes/labels';
import './routes/files';
import './routes/time';
import './routes/comments';
import './routes/notifications';
import './routes/v1'; // Schnittstelle für andere Systeme (nur mit API_V1)
import './routes/services'; // Dienstkonten („Anbindungen“)
import './routes/events';
import './routes/apps'; // Verbundene Apps (Wiki)
import { fileURLToPath } from 'node:url';
import { readdir, unlink } from 'node:fs/promises';
import stat from '@fastify/static';
import { pool } from './db';
import { registerMcp } from './mcp';
import { err } from './texts';
import { app } from './app';
import { MCP_ON, BASE, MCP_LIMIT, INTERNAL, hash, PORT, FEEDS, NOTIFY, MIN_FREE, UPLOADS } from './config';
import { sweepDue } from './routes/notifications';
import { sweepFeeds } from './routes/feeds';
import { sweepTrash, sweepArchive } from './routes/trash';
import { sweepOrphans } from './routes/files';
import { sweepRepeats } from './routes/repeats';
import { sweepServiceKeys } from './routes/services';
import { sweepLeads } from './routes/auth';
import { sseOpen, sseStats } from './routes/events';
import { diskFree } from './core';

// ---------- Static SPA ----------
// Dateien unter /assets/ tragen eine Prüfsumme im Namen (Vite): ändern sich nie, dürfen also dauerhaft im Browser bleiben. Alles andere (index.html, sw.js, theme.js) wie bisher mit Nachfrage.
await app.register(stat, { root: fileURLToPath(new URL('./web', import.meta.url)), setHeaders: (res, path) => { if (/[\\/]assets[\\/]/.test(path)) res.header('cache-control', 'public, max-age=31536000, immutable'); } });
if (MCP_ON) registerMcp(app, BASE, { limit: MCP_LIMIT, internal: INTERNAL, keyUser: async (key: string) => (await pool.query('SELECT k.user_id FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.key_hash=$1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now()) AND u.service_project IS NULL', [hash(key)])).rows[0]?.user_id as string | undefined });
// Teilen aus anderen Apps (share_target im Manifest) nimmt der Service Worker an. Kommt der POST doch hier an (Service Worker noch nicht aktiv),
// gehen Text und Dateien verloren; die Seite /teilen sagt das dann.
app.post('/teilen', (_req, reply) => reply.redirect('/teilen', 303));
// /kalender/… ohne passende Route (Kalender-Abo ausgeschaltet oder andere Form): schlichtes 404 statt der Seite, damit eine Kalender-App keinen „leeren“ Kalender aus HTML liest
app.setNotFoundHandler((req, reply) => req.url.startsWith('/api') ? reply.code(404).send(err('not-found')) : /^\/(kalender\/|mcp\/?$|oauth\/)/i.test((() => { try { return decodeURIComponent(req.url.split('?')[0]); } catch { return req.url; } })()) ? reply.code(404).header('content-type', 'text/plain; charset=utf-8').send('Nicht gefunden') : reply.sendFile('index.html'));

await app.listen({ host: '0.0.0.0', port: PORT });
// Nach einem Absturz: Kennzeichen einer Wiederherstellung (pausierte sonst sweepOrphans 24 Stunden) und hochgeladene Exporte gehören zu keinem Lauf mehr.
// Sicher, weil mit dem Prozess der ganze Container neu startet (auch ein Befehl import.js im Container endet dann)
for (const n of await readdir(UPLOADS).catch(() => [] as string[])) if (/^\.restore-[0-9a-f-]{36}$|^import-[0-9a-f-]{36}\.zip$/.test(n)) await unlink(`${UPLOADS}/${n}`).catch(() => {});
void sweepOrphans(); setInterval(sweepOrphans, 24 * 3600e3).unref();
if (FEEDS) { void sweepFeeds(); setInterval(sweepFeeds, 3600e3).unref(); }
void sweepTrash(); setInterval(sweepTrash, 3600e3).unref();
void sweepRepeats(); setInterval(() => void sweepRepeats(), 30e3).unref(); // wiederkehrende Karten
void sweepArchive(); setInterval(() => void sweepArchive(), 3600e3).unref(); // automatisch archivieren, Lauf siehe Abschnitt Archiv
if (NOTIFY) { void sweepDue(); setInterval(sweepDue, 15 * 60e3).unref(); }
setTimeout(() => void sweepLeads(), 10e3).unref(); setInterval(() => void sweepLeads(), 10 * 60e3).unref(); // Leitungen ohne eigene Anfrage prüfen (nur mit REVALIDATE_MINUTES)
void sweepServiceKeys(); setInterval(() => void sweepServiceKeys(), 3600e3).unref(); // Warnung vor dem Ablauf der Schlüssel von Anbindungen
// Betrieb: alle 15 s nachsehen, ob Anfragen auf eine Verbindung zur Datenbank warten (Pool voll); stündlich eine Zeile mit dem Stand. Ein Engpass steht sofort als Warnung im Protokoll.
let poolWaitMax = 0, poolWaitWarned = 0;
setInterval(() => {
  const w = pool.waitingCount; poolWaitMax = Math.max(poolWaitMax, w);
  if (w > 0 && Date.now() - poolWaitWarned > 600e3) { poolWaitWarned = Date.now(); app.log.warn({ pool: { total: pool.totalCount, idle: pool.idleCount, waiting: w } }, 'Datenbank-Pool ausgelastet: Anfragen warten auf eine Verbindung'); }
}, 15e3).unref();
// Speicher wird knapp: Warnung, sobald unter dem Doppelten von UPLOAD_MIN_FREE_MB frei ist – vor der ersten Ablehnung eines Uploads (beim Start und stündlich)
const diskWarn = (free: number) => { if (MIN_FREE > 0 && free < 2 * MIN_FREE) app.log.warn({ diskFreeMb: Math.round(free / 1024 ** 2), minFreeMb: Math.round(MIN_FREE / 1024 ** 2) }, 'Datenträger wird knapp: Uploads werden bald abgelehnt'); };
void diskFree().then(diskWarn);
setInterval(async () => {
  const free = await diskFree();
  diskWarn(free);
  app.log.info({ ops: { pool: { total: pool.totalCount, idle: pool.idleCount, waitingMax: poolWaitMax }, sse: sseStats(), diskFreeMb: Number.isFinite(free) ? Math.round(free / 1024 ** 2) : null, rssMb: Math.round(process.memoryUsage().rss / 1024 ** 2) } }, 'Betrieb');
  poolWaitMax = 0;
}, 3600e3).unref();

// sauberes Beenden (als PID 1 im Container wird SIGTERM sonst ignoriert und nach 10 s hart gekillt)
const shutdown = async (sig: string) => {
  app.log.info(`${sig}: fahre herunter`);
  setTimeout(() => process.exit(1), 10_000).unref();
  for (const r of sseOpen) r.end();
  await app.close().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(0);
};
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => void shutdown(sig));
// Vergessene Promise-Ablehnung: ohne Empfänger beendete Node den Prozess (alle Echtzeit-Verbindungen, Zähler und Limits im Speicher wären weg). Nur protokollieren, der Prozess läuft weiter
process.on('unhandledRejection', e => app.log.error(e, 'Unbehandelte Promise-Ablehnung'));
