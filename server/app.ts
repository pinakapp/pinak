// Fastify-Instanz mit Plugins, Fehlerbehandlung und Kopfzeilen; dazu die Echtzeit-Meldungen (bus, notify, bump) und clean() für HTML.
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir } from 'node:fs/promises';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rate from '@fastify/rate-limit';
import Fastify from 'fastify';
import sanitizeHtml from 'sanitize-html';
import { z } from 'zod';
import type { UploadLink } from './upload-links';
import { pool, MIGRATION } from './db';
import { err } from './texts';
import { safeErr, dbDown, hasNul } from './logsafe';
import { ATT_HREF } from '../web/src/attRef';
import { TIMEZONE, fatal, UPLOADS, env, trustProxy, RATE_LIMIT, isInternal, UPLOAD_LIMITS, fileTooLarge } from './config';

declare module 'fastify' { interface FastifyRequest { uid: string; sid: string; key?: { id: string; projectId: string; canDelete: boolean }; app?: { grantId: string; scope: string }; upload?: UploadLink } }
// Beschreibung ist HTML aus dem Editor: serverseitig auf eine Whitelist reduzieren (Schutz vor Stored XSS)
export const clean = (html: string) => sanitizeHtml(html, {
  allowedTags: ['p', 'br', 'strong', 'em', 's', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'h2', 'h3', 'h4', 'h5', 'a', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
  allowedAttributes: { a: ['href', 'target', 'rel'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] },
  // att:<Id> = Verweis auf einen Anhang, nur genau in dieser Form, sonst entfällt die Adresse (der Text bleibt)
  allowedSchemes: ['http', 'https', 'mailto', 'att'], allowProtocolRelative: false,
  transformTags: { a: (_tag, { href, ...rest }) => ({ tagName: 'a', attribs: { ...rest, ...(href && (!/^\s*att:/i.test(href) || ATT_HREF.test(href.trim())) ? { href: href.trim() } : {}), target: '_blank', rel: 'noopener noreferrer nofollow' } }) },
});
// Echtzeit: Änderungen eines Boards an alle offenen Verbindungen melden. Gedrosselt je Board: die erste Änderung sofort, weitere innerhalb von NOTIFY_MS
// gesammelt als eine Meldung am Ende des Fensters (Ziehen, mehrere Häkchen, Massenänderungen lösen sonst bei jedem Zuschauer viele komplette Neuladungen aus).
// meta = auch Boardliste betroffen (Name, Icon, Hintergrund, Mitglieder/Rollen): nur dann lädt die Oberfläche die Boardliste neu.
export const bus = new EventEmitter().setMaxListeners(0);
const NOTIFY_MS = 250, held = new Map<string, { more: boolean; meta: boolean }>();
// Stand je Board für das ETag von GET /api/boards/:id: zählt bei jeder Änderung hoch (notify, sofort, auch innerhalb des Bündelfensters) und bei persönlichen Einstellungen (bump).
// Personendaten (Name, E-Mail, Foto, Gruppen) ändern sich bei der Anmeldung und der Sitzungsprüfung: peopleRev. Nur im Arbeitsspeicher; EPOCH (je Start neu) macht alte ETags nach einem Neustart ungültig.
// Wer die Datenbank von Hand ändert, sieht die Änderung im Browser erst nach der nächsten Änderung am Board oder einem Neustart.
export const EPOCH = randomBytes(4).toString('hex'), revs = new Map<string, number>();
export let peopleRev = 0;
export const bumpPeople = () => { peopleRev++; };
export const bump = (boardId: string) => { revs.set(boardId, (revs.get(boardId) ?? 0) + 1); };
export const notify = (boardId: string, meta = false) => {
  bump(boardId);
  const h = held.get(boardId);
  if (h) { h.more = true; h.meta ||= meta; return; }
  bus.emit(boardId, meta); held.set(boardId, { more: false, meta: false });
  const tick = () => { const x = held.get(boardId)!; if (!x.more) { held.delete(boardId); return; } bus.emit(boardId, x.meta); held.set(boardId, { more: false, meta: false }); setTimeout(tick, NOTIFY_MS).unref(); };
  setTimeout(tick, NOTIFY_MS).unref();
};

// Migration auf einer eigenen Verbindung ohne Zeitgrenze (ein neuer Index auf einer großen Tabelle darf länger als statement_timeout dauern); die Verbindung wird danach verworfen
// Beratungssperre: starten zwei Instanzen gleichzeitig, wartet die zweite (die Sperre endet mit der verworfenen Verbindung)
{ const c = await pool.connect(); try { await c.query('SET statement_timeout = 0'); await c.query('SELECT pg_advisory_lock(7447001)'); await c.query(MIGRATION); } finally { c.release(true); } }
// Die Datenbank muss TIMEZONE kennen (sie rechnet „heute“ für die Zusammenfassung der Fälligkeiten)
await pool.query('SELECT now() AT TIME ZONE $1', [TIMEZONE]).catch(() => fatal(`TIMEZONE „${TIMEZONE}“ kennt die Datenbank nicht`));
await mkdir(UPLOADS, { recursive: true });
for (const k of ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET']) env(k); // fehlende Konfiguration sofort melden
if (trustProxy === true) console.warn('Warnung: TRUST_PROXY ist nicht gesetzt oder true: Pinak vertraut jedem X-Forwarded-For, die Grenzen pro Adresse lassen sich mit gefälschten Headern umgehen. Empfohlen: das Subnetz des Reverse Proxys eintragen (z. B. TRUST_PROXY=172.20.0.0/16)');

// keepAliveTimeout länger als der Leerlauf-Timeout des Reverse Proxys (Traefik: 90 s), sonst sporadische 502
// Im Protokoll nie die Query von /auth/… (Anmelde-Code und state der Rückkehr-Adresse) und nie die Adresse eines Kalender-Abos (sie ist das Geheimnis)
// (geprüft wird die dekodierte Form wie im Router, sonst stünde '/%6Balender/…' ungekürzt im Protokoll)
const logUrl = (u: string) => {
  let d = u; try { d = decodeURIComponent(u); } catch { /* ungültig kodiert: Rohform prüfen */ }
  if (/^\/kalender\//i.test(d) || /ck_[\w-]{20}/.test(d)) return '/kalender/…';
  if (/^\/api\/uploads\//i.test(d) || /pu_[\w-]{20}/.test(d)) return '/api/uploads/…'; // Upload-Link: Token nicht ins Protokoll
  return /^\/(auth|oauth)\//i.test(d) && u.includes('?') ? u.split('?')[0] + '?…' : u; // auch kodiert ('/%61uth/…'), wie der Router
};
export const app = Fastify({ logger: { serializers: { err: safeErr, req: (r: any) => ({ method: r.method, url: logUrl(r.url), host: r.host, remoteAddress: r.ip, remotePort: r.socket?.remotePort }) } }, trustProxy, bodyLimit: 256 * 1024, keepAliveTimeout: 120_000 });
app.server.headersTimeout = 121_000;
await app.register(cookie, { secret: env('SESSION_SECRET') });
// CSP wie die Vorgabe von helmet, aber ohne fremde Quellen für Stylesheets und Schriften (sonst erlaubte die Vorgabe https: für beide; Pinak lädt beides nur von sich selbst).
// unsafe-inline bleibt für Styles nötig (style-Attribute von React und der Anmeldeseite)
await app.register(helmet, { contentSecurityPolicy: { directives: { 'style-src': ["'self'", "'unsafe-inline'"], 'font-src': ["'self'", 'data:'] } } });
await app.register(rate, { max: RATE_LIMIT, timeWindow: '1 minute', allowList: req => isInternal(req) }); // RATE_LIMIT: Anfragen pro Minute und IP (Dev-Stack hebt es für Browser-Tests an); interne Aufrufe der MCP-Werkzeuge zählen nicht (die zählt MCP_RATE_LIMIT)
await app.register(multipart, { limits: { fileSize: UPLOAD_LIMITS.maxFileBytes, files: 1 } });

// 5xx nie mit Details (SQL, Parameter) an den Client geben, nur ins Log
app.setErrorHandler((e: any, req, reply) => {
  if (e?.code === 'FST_REQ_FILE_TOO_LARGE') return reply.code(413).send(fileTooLarge());
  if (e instanceof z.ZodError) return reply.code(400).send(err('invalid'));
  const code = Number(e?.statusCode);
  if (code === 429) return reply.code(429).send(err('rate-limit')); // Limit-Plugin (Retry-After ist schon gesetzt)
  if (code >= 400 && code < 500) return reply.code(code).send(err(code === 404 ? 'not-found' : 'invalid')); // Fehler von Fastify selbst (Typ, Größe, JSON): englische Meldung nicht weitergeben
  if (dbDown(e)) { req.log.warn({ err: e }, 'Datenbank nicht erreichbar: Anfrage mit 503 beantwortet'); reply.removeHeader('content-type').removeHeader('content-disposition'); return reply.code(503).header('retry-after', 5).send(err('busy')); }
  req.log.error(e);
  reply.removeHeader('content-type').removeHeader('content-disposition'); // z. B. Datei fehlt beim Ausliefern: sonst bliebe der Bild-Typ stehen und Fastify gäbe statt „Interner Fehler“ die Details aus
  return reply.code(500).send(err('internal'));
});

// NUL-Zeichen in Rumpf, Query oder Pfad ablehnen, bevor eine Route sie an Postgres gibt
app.addHook('preValidation', async (req, reply) => { if (hasNul(req.body) || hasNul(req.query) || hasNul(req.params)) return reply.code(400).send(err('invalid')); });

// Antworten ohne eigene Cache-Vorgabe (API, Anmeldung) nie zwischenspeichern; statische Dateien und Anhänge setzen ihre eigene
// Browser-Funktionen, die Pinak nie braucht, für die Seite sperren (Zwischenablage und Teilen-Menü bleiben erlaubt, beide werden genutzt)
const PERMISSIONS = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';
app.addHook('onSend', async (_req, reply) => { if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store'); reply.header('permissions-policy', PERMISSIONS); });
