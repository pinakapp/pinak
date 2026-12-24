// Einstellungen aus der Umgebung: beim Start streng geprüft (Fehler = Konfigurationsfehler), danach unveränderlich. Neue Einstellung auch in .env.example, docs/betreiben/03-konfiguration.md, dev/architektur/konfiguration-ausfuehrlich.md und smoke.sh (cfg).
import { randomBytes, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import * as webpush from 'web-push';
import { PUSH_HOSTS_DEFAULT } from './push';
import { err, LANGS, type Lang } from './texts';
import { readUploadLimits } from './upload-limits';

export const env = (k: string) => process.env[k] || (() => { throw new Error(`Missing env ${k} (nicht gesetzt oder leer)`); })();
export const BASE = env('BASE_URL').replace(/\/$/, '');
// Konfiguration früh und verständlich prüfen, statt später mit unklaren Fehlern beim Anmelden
export const fatal = (msg: string): never => { console.error(`Konfigurationsfehler: ${msg}`); process.exit(1); };
const urlOf = (v: string, name: string) => { try { return new URL(v); } catch { return fatal(`${name} ist keine gültige Adresse`); } };
if (urlOf(BASE, 'BASE_URL').protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(urlOf(BASE, 'BASE_URL').hostname)) fatal('BASE_URL muss mit https:// beginnen (Sitzungs-Cookie und Anmeldung brauchen HTTPS); http:// ist nur für localhost erlaubt');
if (urlOf(env('OIDC_ISSUER'), 'OIDC_ISSUER').protocol !== 'https:') fatal('OIDC_ISSUER muss mit https:// beginnen');
if (env('SESSION_SECRET').length < 16) fatal('SESSION_SECRET ist zu kurz (mindestens 16, empfohlen 64 Zeichen, z. B. mit: openssl rand -hex 32)');
if (env('SESSION_SECRET').length < 32) console.warn('Warnung: SESSION_SECRET ist kürzer als 32 Zeichen, empfohlen sind 64 (openssl rand -hex 32)');
// Ganze Zahlen aus der Umgebung: leer = Standard, sonst muss der Wert passen (ein Tippfehler wie „12h“ schaltete sonst still etwas ab oder auf den Standard)
const intEnv = (k: string, def: number, min: number, max?: number) => { const v = process.env[k]?.trim(); if (!v) return def; const n = Number(v); return Number.isInteger(n) && n >= min && (max === undefined || n <= max) ? n : fatal(`${k} muss eine ganze Zahl ${max === undefined ? `ab ${min}` : `von ${min} bis ${max}`} sein (war „${v}“)`); };
// Speichergrenzen für Anhänge: je Projekt höchstens UPLOAD_QUOTA_GB (Standard 5, 0 = keine Grenze); nie hochladen, wenn auf dem Datenträger danach weniger als UPLOAD_MIN_FREE_MB (Standard 1024) frei blieben
const sizeEnv = (k: string, def: number) => { const v = process.env[k]?.trim(); if (!v) return def; const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : fatal(`${k} muss eine Zahl ab 0 sein (war „${v}“)`); };
export const QUOTA = Math.round(sizeEnv('UPLOAD_QUOTA_GB', 5) * 1024 ** 3), MIN_FREE = Math.round(sizeEnv('UPLOAD_MIN_FREE_MB', 1024) * 1024 ** 2);
// Projekt aus Export wiederherstellen: größte ZIP-Datei für den Upload im Browser (Standard 2 GB, 0 = nur über den Befehl im Container, dist/import.js)
export const IMPORT_MAX = Math.round(sizeEnv('IMPORT_MAX_GB', 2) * 1024 ** 3);
// MCP: Werkzeugaufrufe je Person und Minute (MCP_RATE_LIMIT, Standard 120); die internen API-Aufrufe der Werkzeuge zählen dafür nicht ins Limit je IP
export const MCP_LIMIT = intEnv('MCP_RATE_LIMIT', 120, 1);
// MCP-Endpunkt ein- oder ausschalten (MCP, Standard an): aus = /mcp wird nicht registriert (404); API-Schlüssel (Kurzbefehle, Skripte) bleiben davon unberührt
export const MCP_ON = (v => ['', 'true', '1', 'on', 'yes'].includes(v) ? true : ['false', '0', 'off', 'no'].includes(v) ? false : fatal(`MCP muss true oder false sein (war „${process.env.MCP}“)`))((process.env.MCP ?? '').trim().toLowerCase());
// Schnittstelle für andere Systeme (/api/v1): ein- oder ausschalten (API_V1, Standard aus); aus = keine Routen (404).
// API_V1_RATE_LIMIT: Anfragen je API-Schlüssel und Minute (Standard 120), zusätzlich zum Limit je IP
export const API_V1 = (v => ['', 'false', '0', 'off', 'no'].includes(v) ? false : ['true', '1', 'on', 'yes'].includes(v) ? true : fatal(`API_V1 muss true oder false sein (war „${process.env.API_V1}“)`))((process.env.API_V1 ?? '').trim().toLowerCase());
export const API_V1_LIMIT = intEnv('API_V1_RATE_LIMIT', 120, 1);
// Kennzeichen interner Aufrufe (app.inject aus mcp.ts und routes/v1.ts): zufällig je Start, nur im Arbeitsspeicher; ein Header von außen kennt es nicht
// (erst Form prüfen: Header kommen als latin1, „é“ wären in UTF-8 zwei Bytes und timingSafeEqual würfe vor der Zählung im Limit je IP → 500)
export const INTERNAL = randomBytes(32).toString('hex');
export const isInternal = (req: { headers: Record<string, unknown> }) => { const v = req.headers['x-pinak-internal']; return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) && timingSafeEqual(Buffer.from(v), Buffer.from(INTERNAL)); };
export const UPLOAD_LIMITS = readUploadLimits(process.env, fatal);
export const MAX_ATT_PER_CARD = UPLOAD_LIMITS.maxPerCard;
export const fileTooLarge = () => err('file-too-large', { mb: UPLOAD_LIMITS.maxFileBytes / 1024 ** 2 });
export const tooManyAttachments = () => err('max-attachments', { max: MAX_ATT_PER_CARD });
export const SECURE = BASE.startsWith('https');
// Hinter HTTPS mit __Host-: der Browser akzeptiert das Cookie nur mit Secure, Path=/ und ohne Domain (kein Überschreiben durch Subdomains/HTTP). Im Dev-Stack (HTTP) geht das nicht.
export const SID = SECURE ? '__Host-pinak_sid' : 'pinak_sid';
export const hash = (s: string) => createHash('sha256').update(s).digest('hex');
// Sitzungsprüfung beim Anmeldedienst: alle REVALIDATE_MINUTES wird per Refresh-Token geprüft, ob die Person dort noch zugelassen ist (0 = aus). Braucht in Authentik den Scope offline_access am Provider.
export const REVALIDATE_MS = intEnv('REVALIDATE_MINUTES', 0, 0) * 60_000;
// Laufzeit einer Sitzung in Tagen (fest ab der Anmeldung, keine Verlängerung); gilt für den Ablauf in der Datenbank und das Cookie. Bestehende Sitzungen behalten ihren Ablauf.
export const SESSION_DAYS = intEnv('SESSION_DAYS', 7, 1, 90);
// API-Schlüssel: Gruppenprüfung beim Anmeldedienst höchstens alle KEY_CHECK_MINUTES (Standard 60); klappt sie nicht (Netz), gilt der Schlüssel noch KEY_GRACE_MINUTES (Standard 240) weiter, danach gesperrt bis zur nächsten Anmeldung
// Kalender-Abo ein- oder ausschalten (CALENDAR_FEEDS, Standard aus): aus = keine Routen (Verwaltung und /kalender/… antworten 404), kein Reiter in der Oberfläche, kein Aufräumen.
// Vorhandene Abos bleiben in der Datenbank und gelten wieder, sobald es eingeschaltet wird.
export const FEEDS = (v => ['', 'false', '0', 'off', 'no'].includes(v) ? false : ['true', '1', 'on', 'yes'].includes(v) ? true : fatal(`CALENDAR_FEEDS muss true oder false sein (war „${process.env.CALENDAR_FEEDS}“)`))((process.env.CALENDAR_FEEDS ?? '').trim().toLowerCase());
// Zeitauswertung (Seite „Zeiten“ mit Meine Zeiten und Projektzeiten) ein- oder ausschalten (TIME_REPORTS, Standard aus): aus = keine Routen /api/time/… (404), kein Eintrag im Menü,
// kein Schalter „Zeiten nach Personen auswerten“, /zeiten öffnet die Startseite. Die Zeiterfassung auf den Karten bleibt davon unberührt.
export const REPORTS = (v => ['', 'false', '0', 'off', 'no'].includes(v) ? false : ['true', '1', 'on', 'yes'].includes(v) ? true : fatal(`TIME_REPORTS muss true oder false sein (war „${process.env.TIME_REPORTS}“)`))((process.env.TIME_REPORTS ?? '').trim().toLowerCase());
// Kalender-Abo: widerrufene und abgelaufene Abos liefern noch CALENDAR_REVOKED_DAYS (Standard 30, 0 = sofort 404) einen leeren Kalender mit Hinweis, damit die Kalender-Apps die alten Termine löschen
export const REVOKED_DAYS = intEnv('CALENDAR_REVOKED_DAYS', 30, 0, 365);
// Fälligkeit „bald“ (gelb): so viele Stunden vor dem Zeitpunkt der Fälligkeit (Standard 48, 0 = nie gelb, höchstens 720 = 30 Tage); je Board überschreibbar (boards.due_soon_hours)
export const DUE_SOON_HOURS = intEnv('DUE_SOON_HOURS', 48, 0, 720);
// Papierkorb: so viele Tage bleiben gelöschte Karten wiederherstellbar, danach löscht sweepTrash sie endgültig (samt Dateien)
export const TRASH_DAYS = intEnv('TRASH_DAYS', 30, 1, 365);
// Verlauf je Karte: so viele Tage bleiben Einträge, danach löscht sweepTrash sie; 0 = Verlauf aus (nichts schreiben, Reiter ausgeblendet)
export const HISTORY_DAYS = intEnv('CARD_HISTORY_DAYS', 180, 0, 3650);
// Benachrichtigungen: ein- oder ausschalten (NOTIFICATIONS, Standard an); aus = nichts schreiben, keine Routen, kein Eintrag im Menü
export const NOTIFY = (v => ['', 'true', '1', 'on', 'yes'].includes(v) ? true : ['false', '0', 'off', 'no'].includes(v) ? false : fatal(`NOTIFICATIONS muss true oder false sein (war „${process.env.NOTIFICATIONS}“)`))((process.env.NOTIFICATIONS ?? '').trim().toLowerCase());
// Zeitzone für „heute“ und die tägliche Zusammenfassung der Fälligkeiten um 7:00 (IANA-Name, Standard Europe/Vienna); bewusst nicht TZ des Containers
// Sprache für Personen ohne eigene Wahl (Push, Kalender-Abo, Anmeldeseiten ohne passende Browsersprache, Vorfälle der Schnittstelle v1); nur vorhandene Sprachen
export const DEFAULT_LANG: Lang = (v => (LANGS as string[]).includes(v) ? v as Lang : fatal(`DEFAULT_LANGUAGE muss eine dieser Sprachen sein: ${LANGS.join(', ')} (war „${v}“)`))((process.env.DEFAULT_LANGUAGE ?? '').trim().toLowerCase() || 'de');
export const TIMEZONE = (v => { try { new Intl.DateTimeFormat('de', { timeZone: v }); return v; } catch { return fatal(`TIMEZONE muss eine Zeitzone wie Europe/Vienna sein (war „${v}“)`); } })(process.env.TIMEZONE?.trim() || 'Europe/Vienna');
// Push: an, wenn PUSH_VAPID_PUBLIC und PUSH_VAPID_PRIVATE gesetzt sind (erzeugen mit: npx web-push generate-vapid-keys); NOTIFICATIONS=false schaltet auch Push ab.
// Kontaktangabe für die Push-Dienste (sub im VAPID-Token) aus PUSH_CONTACT (mailto: oder https:), sonst BASE_URL. Weitere Push-Dienste über PUSH_HOSTS (kommagetrennt, „*.“ für Unteradressen, Port nur ausdrücklich).
// Bremsen: nach einer Mitteilung mit Ton PUSH_GAP_MINUTES Ruhe (Standard 10, 0 = aus), höchstens PUSH_DAILY_MAX Mitteilungen je Person und Tag (Standard 10).
export const VAPID_PUBLIC = process.env.PUSH_VAPID_PUBLIC?.trim() || '', VAPID_PRIVATE = process.env.PUSH_VAPID_PRIVATE?.trim() || '';
if (!!VAPID_PUBLIC !== !!VAPID_PRIVATE) fatal('PUSH_VAPID_PUBLIC und PUSH_VAPID_PRIVATE gehören zusammen (beide setzen oder beide weglassen)');
export const PUSH = NOTIFY && !!VAPID_PUBLIC;
if (VAPID_PUBLIC && !NOTIFY) console.warn('Hinweis: PUSH_VAPID_* ist gesetzt, aber NOTIFICATIONS=false: Push bleibt aus');
const PUSH_CONTACT = process.env.PUSH_CONTACT?.trim() || BASE;
export const PUSH_HOSTS = [...PUSH_HOSTS_DEFAULT, ...(process.env.PUSH_HOSTS ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean).map(h => /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/.test(h) ? h : fatal(`PUSH_HOSTS: „${h}“ ist kein Hostname (Beispiel: push.example.com oder *.example.com)`))];
export const PUSH_GAP_MS = intEnv('PUSH_GAP_MINUTES', 10, 0, 1440) * 60_000, PUSH_DAILY_MAX = intEnv('PUSH_DAILY_MAX', 10, 1, 1000);
if (PUSH) {
  if (!/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(PUSH_CONTACT)) fatal(process.env.PUSH_CONTACT?.trim() ? 'PUSH_CONTACT muss mit mailto: oder https:// beginnen' : 'Push braucht eine Kontaktangabe mit https: BASE_URL ist http, also PUSH_CONTACT=mailto:… setzen');
  try { webpush.setVapidDetails(PUSH_CONTACT, VAPID_PUBLIC, VAPID_PRIVATE); } catch { fatal('PUSH_VAPID_PUBLIC/PUSH_VAPID_PRIVATE sind ungültig (erzeugen mit: npx web-push generate-vapid-keys)'); }
}
// Abgelaufene und widerrufene Schlüssel verschwinden nach KEY_REVOKED_DAYS (Standard 30, 0 = sofort) aus der Liste; gelöscht werden sie erst, wenn weder Verlauf noch Benachrichtigungen auf sie zeigen (sonst fehlte dort „über Schlüssel …“)
export const KEY_REVOKED_DAYS = intEnv('KEY_REVOKED_DAYS', 30, 0, 365);
export const KEY_CHECK_MS = intEnv('KEY_CHECK_MINUTES', 60, 1) * 60_000, KEY_GRACE_MS = intEnv('KEY_GRACE_MINUTES', 240, 1) * 60_000, KEY_OK_SECS = (KEY_CHECK_MS + KEY_GRACE_MS) / 1000;
// Verbundene Apps (Wiki): Pinak meldet das Wiki per OAuth an (Code-Fluss, ein Zugang je Person, nur Lesen). Alle drei Werte oder keiner;
// WIKI_URL = Adresse des Wikis (Rücksprung nur auf <WIKI_URL>/api/integrations/oauth/pinak/callback), WIKI_CLIENT_ID/_SECRET = dasselbe Paar wie im Wiki.
// Wie API-Schlüssel nur mit REVALIDATE_MINUTES (die Gruppenprüfung braucht den Anmeldedienst).
const WIKI_RAW = { url: process.env.WIKI_URL?.trim() ?? '', id: process.env.WIKI_CLIENT_ID?.trim() ?? '', secret: process.env.WIKI_CLIENT_SECRET?.trim() ?? '' };
const WIKI_SET = [WIKI_RAW.url, WIKI_RAW.id, WIKI_RAW.secret].filter(Boolean).length;
if (WIKI_SET && WIKI_SET < 3) fatal('WIKI_URL, WIKI_CLIENT_ID und WIKI_CLIENT_SECRET gehören zusammen (alle drei setzen oder alle weglassen)');
const WIKI_URL = WIKI_RAW.url ? urlOf(WIKI_RAW.url, 'WIKI_URL') : null;
if (WIKI_URL) {
  if (WIKI_URL.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(WIKI_URL.hostname)) fatal('WIKI_URL muss mit https:// beginnen; http:// ist nur für localhost erlaubt');
  if (WIKI_URL.pathname !== '/' || WIKI_URL.search || WIKI_URL.hash || WIKI_URL.username) fatal('WIKI_URL ist nur die Adresse des Wikis ohne Pfad (zum Beispiel https://wiki.example.org)');
  if (!/^[\w.-]{1,100}$/.test(WIKI_RAW.id)) fatal('WIKI_CLIENT_ID darf nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten (höchstens 100 Zeichen)');
  if (WIKI_RAW.secret.length < 32) fatal('WIKI_CLIENT_SECRET ist zu kurz (mindestens 32 Zeichen, zum Beispiel mit: openssl rand -hex 32)');
}
// Erwähnungen: Pinak fragt die Titel der Seiten direkt beim Server des Wikis nach. WIKI_API_URL nur, wenn Pinak das Wiki intern unter einer anderen Adresse
// erreicht (zum Beispiel http://wiki:3000 im selben Docker-Netz); sonst gilt WIKI_URL. Feste Adresse aus der Konfiguration, nie aus einer Anfrage
const WIKI_API_RAW = process.env.WIKI_API_URL?.trim() ?? '';
const WIKI_API = WIKI_API_RAW ? urlOf(WIKI_API_RAW, 'WIKI_API_URL') : null;
if (WIKI_API && !WIKI_URL) fatal('WIKI_API_URL braucht WIKI_URL (und die Zugangsdaten für das Wiki)');
if (WIKI_API && (!['http:', 'https:'].includes(WIKI_API.protocol) || WIKI_API.pathname !== '/' || WIKI_API.search || WIKI_API.hash || WIKI_API.username)) fatal('WIKI_API_URL ist nur eine Adresse mit http:// oder https:// ohne Pfad (zum Beispiel http://wiki:3000)');
export const WIKI = WIKI_URL && REVALIDATE_MS ? { origin: WIKI_URL.origin, api: (WIKI_API ?? WIKI_URL).origin, clientId: WIKI_RAW.id, secret: WIKI_RAW.secret, redirect: `${WIKI_URL.origin}/api/integrations/oauth/pinak/callback` } : null;
if (WIKI_URL && !REVALIDATE_MS) console.warn('Hinweis: WIKI_URL ist gesetzt, die Verbindung mit dem Wiki bleibt aber aus, solange REVALIDATE_MINUTES nicht gesetzt ist (ihre Gruppenprüfung braucht den Anmeldedienst).');
// Betrieb: Anfragen pro Minute und IP, Abstand der Pings der Echtzeit-Verbindung (nur Tests ändern), Port im Container
export const RATE_LIMIT = intEnv('RATE_LIMIT', 300, 1), SSE_PING_MS = intEnv('SSE_PING_MS', 25000, 100), PORT = intEnv('PORT', 3000, 1, 65535);
// Erforderliche Gruppe (Claim `groups` im ID-Token): nur wer in einer der Gruppen ist (kommagetrennt, genauer Name), darf hinein. Geprüft bei der Anmeldung und bei jeder Sitzungsprüfung (dort mit dem aktuellen Stand der Gruppen).
export const REQUIRED_GROUPS = (process.env.OIDC_REQUIRED_GROUP ?? '').split(',').map(g => g.trim()).filter(Boolean);
// Gruppen für Projekte: wer Projekte anlegen und leiten darf, und wer die Projekte verwaltet (ohne Zugriff auf Karteninhalte)
const LEAD_GROUP = process.env.OIDC_LEAD_GROUP?.trim() || 'pinak-projektleiter', ADMIN_GROUP = process.env.OIDC_ADMIN_GROUP?.trim() || 'pinak-admins';
export const groupFlags = (groups: unknown) => { const g = Array.isArray(groups) ? groups.map(String) : []; return { canLead: g.includes(LEAD_GROUP), isAdmin: g.includes(ADMIN_GROUP) }; };
export const groupOk = (groups: unknown) => Array.isArray(groups) && groups.some(g => REQUIRED_GROUPS.includes(String(g)));
if (!REVALIDATE_MS) console.warn('Hinweis: API-Schlüssel sind ausgeschaltet, solange REVALIDATE_MINUTES nicht gesetzt ist (ihre Gruppenprüfung braucht den Anmeldedienst).');
if (FEEDS && !REVALIDATE_MS) console.warn('Hinweis: CALENDAR_FEEDS ist eingeschaltet, Kalender-Abos bleiben aber aus, solange REVALIDATE_MINUTES nicht gesetzt ist (ihre Gruppenprüfung braucht den Anmeldedienst).');
if (SESSION_DAYS > 7 && !REVALIDATE_MS) console.warn(`Hinweis: SESSION_DAYS=${SESSION_DAYS} ohne REVALIDATE_MINUTES: Eine Sperre im Anmeldedienst wirkt erst nach Ablauf der Sitzung (bis zu ${SESSION_DAYS} Tage), sofort nur mit scripts/revoke-sessions.sh`);
if (REQUIRED_GROUPS.length && !REVALIDATE_MS) console.warn('Warnung: OIDC_REQUIRED_GROUP wirkt nur bei der Anmeldung, solange REVALIDATE_MINUTES nicht gesetzt ist (ohne Sitzungsprüfung behalten bestehende Sitzungen ihren Zugang)');
// Refresh-Tokens liegen verschlüsselt in der Datenbank (AES-256-GCM, Schlüssel aus SESSION_SECRET): ein Datenbank- oder Backup-Diebstahl liefert keine nutzbaren Tokens
const SEAL_KEY = createHash('sha256').update('pinak-refresh-token:' + env('SESSION_SECRET')).digest();
export const seal = (s: string) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', SEAL_KEY, iv), enc = Buffer.concat([c.update(s, 'utf8'), c.final()]); return [iv, c.getAuthTag(), enc].map(b => b.toString('base64url')).join('.'); };
export const unseal = (v: string) => { const [iv, tag, enc] = v.split('.').map(x => Buffer.from(x, 'base64url')); const d = createDecipheriv('aes-256-gcm', SEAL_KEY, iv); d.setAuthTag(tag); return Buffer.concat([d.update(enc), d.final()]).toString('utf8'); };
// Ablage der Anhänge und Hintergrundbilder (muss auf das Volume zeigen)
export const UPLOADS = process.env.UPLOAD_DIR ?? '/data/uploads';

// Grenzen je Projekt, Karte bzw. Person (Schutz vor versehentlicher oder böswilliger Überlast)
export const MAX_BOARDS = 100, MAX_SSE_PER_USER = 20;
// TRUST_PROXY: true (Standard, hinter Traefik), false oder eine IP/CIDR-Liste des Proxys
const TP = process.env.TRUST_PROXY;
export const trustProxy = TP === undefined || TP === 'true' ? true : TP === 'false' ? false : TP;
