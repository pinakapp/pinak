// Anmeldung über OIDC, Schutz aller /api-Routen (onRequest: Sitzung, CSRF, API-Schlüssel mit KEY_ROUTES) und Sitzungsprüfung beim Anmeldedienst (checkPerson).
import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { sql, lt } from 'drizzle-orm';
import * as oidc from 'openid-client';
import { allowedHosts, loadPhoto } from '../avatar';
import { pool, db } from '../db';
import { users, sessions } from '../schema';
import { err, errKey, type ServerTexts } from '../texts';
import { findLink } from '../upload-links';
import { acceptLang, langCode, tr } from '../lang';
import { app, bumpPeople } from '../app';
import { env, SECURE, REPORTS, BASE, WIKI, REVALIDATE_MS, REQUIRED_GROUPS, groupOk, groupFlags, hash, SESSION_DAYS, seal, KEY_OK_SECS, SID, KEY_CHECK_MS, unseal, isInternal } from '../config';
import { NEXT_AVATAR_COLOR } from '../core';

// Discovery erst bei Bedarf und wiederholbar: pinak startet auch, wenn der IdP gerade nicht erreichbar ist
let cfg: Promise<oidc.Configuration> | null = null;
export const getConfig = () => cfg ??= oidc.discovery(new URL(env('OIDC_ISSUER')), env('OIDC_CLIENT_ID'), env('OIDC_CLIENT_SECRET'), undefined, { timeout: 10 }).catch(e => { cfg = null; throw e; });
getConfig().catch(e => app.log.error(e, 'OIDC-Discovery fehlgeschlagen, neuer Versuch beim nächsten Login'));
// Bereitschaft: nur die Datenbank (ohne sie geht nichts). Der Anmeldedienst gehört nicht dazu: fällt er aus, antwortet nur /auth/login mit 503
// (solange die Discovery noch nicht im Speicher liegt; danach leitet Pinak weiter und die Person sieht den Fehler beim Anmeldedienst).
// Ohne Anfrage-Protokoll (der Docker-Healthcheck fragt alle 30 s, sonst ~5.800 Zeilen am Tag); ein Ausfall steht als Warnung im Protokoll.
app.get('/healthz', { logLevel: 'warn' }, async (req, reply) => {
  let t: NodeJS.Timeout;
  try { await Promise.race([pool.query('SELECT 1'), new Promise((_, no) => { t = setTimeout(() => no(new Error('Zeitüberschreitung')), 2000); })]); return 'ok'; }
  catch (e) { req.log.warn(`Gesundheitsprüfung: Datenbank nicht erreichbar (${(e as Error).message})`); return reply.code(503).send('Datenbank nicht erreichbar'); }
  finally { clearTimeout(t!); }
});

// ---------- OIDC (Authorization Code + PKCE + state + nonce) ----------
// Anmelde-Cookie je Anmeldung (Name mit Anfang des state): parallele Anmeldungen (zwei Tabs) stören sich nicht. `__Host-` hinter HTTPS: Secure, Path=/, ohne Domain – eine andere Subdomain kann es nicht setzen oder überschreiben.
const FLOW = SECURE ? '__Host-pinak_oidc' : 'pinak_oidc';
const flowOpts = { signed: true, httpOnly: true, sameSite: 'lax' as const, secure: SECURE, path: '/' };
const flowName = (state: string) => `${FLOW}_${state.slice(0, 12)}`;
const dropFlow = (reply: any, name: string) => reply.clearCookie(name, { path: '/', secure: SECURE });
// Fehlerseiten der Anmeldung: Sprache nach Accept-Language (noch ohne Sitzung), sonst DEFAULT_LANGUAGE
type AuthText = keyof ServerTexts['AUTH'];
const authPage = (req: any, reply: any, code: number, heading: AuthText, text: AuthText, retry = true) => {
  const lang = acceptLang(req.headers['accept-language']) ?? langCode(), A = tr(lang).AUTH;
  return reply.code(code).type('text/html; charset=utf-8').send(
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Pinak – ${A[heading]}</title></head>` +
    `<body style="font-family:system-ui,sans-serif;max-width:28rem;margin:18vh auto;padding:0 1.25rem;line-height:1.5"><h1 style="font-size:1.4rem">${A[heading]}</h1><p>${A[text]}</p>${retry ? `<p><a href="/auth/login" style="display:inline-block;padding:.6rem 1rem;border-radius:.6rem;background:#2563eb;color:#fff;text-decoration:none">${A.retry}</a></p>` : ''}</body></html>`);
};
app.get('/auth/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
  let config; try { config = await getConfig(); } catch { return authPage(req, reply, 503, 'idpDownTitle', 'idpDown'); }
  const nx = String((req.query as any)?.next ?? ''), next = /^\/b\/[0-9a-f-]{36}(\?karte=[0-9a-f-]{36})?$/i.test(nx) || nx === '/teilen' || REPORTS && /^\/zeiten(\?[\w=&%.,:+-]{0,300})?$/.test(nx) || WIKI && /^\/oauth\/authorize\?[\w=&%.~+-]{1,2000}$/.test(nx) ? nx : '/'; // Rücksprung nur auf Board-/Karten-Links, die Seite zum Teilen, die Zeitauswertung und die Zustimmung für das Wiki
  const verifier = oidc.randomPKCECodeVerifier(), state = oidc.randomState(), nonce = oidc.randomNonce();
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: `${BASE}/auth/callback`, scope: REVALIDATE_MS ? 'openid profile email offline_access' : 'openid profile email', state, nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
  });
  const open = Object.keys(req.cookies).filter(n => n.startsWith(FLOW + '_'));
  if (open.length >= 5) for (const n of open) dropFlow(reply, n); // aufgelaufene, nie abgeschlossene Anmeldungen wegräumen (Cookies laufen sonst nach 10 Minuten selbst ab)
  reply.setCookie(flowName(state), JSON.stringify({ verifier, state, nonce, next }), { ...flowOpts, maxAge: 600 }).redirect(url.href);
});

app.get('/auth/callback', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
  const st = String((req.query as any)?.state ?? ''), cname = flowName(st);
  const raw = /^[\w-]{12,}$/.test(st) ? req.unsignCookie(req.cookies[cname] ?? '') : { valid: false, value: null };
  if (!raw.valid || !raw.value) return authPage(req, reply, 400, 'staleTitle', 'stale');
  let f: any, tokens: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>, c: oidc.IDToken;
  try {
    f = JSON.parse(raw.value);
    tokens = await oidc.authorizationCodeGrant(await getConfig(), new URL(BASE + req.url), { pkceCodeVerifier: f.verifier, expectedState: f.state, expectedNonce: f.nonce });
    c = tokens.claims()!;
    if (!c) throw new Error('kein id_token');
    if (typeof c.sub !== 'string' || !c.sub || c.sub.length > 255) throw new Error('ungültiger sub-Claim');
    if (c.sub.startsWith('pinak-service:')) throw new Error('sub eines Dienstkontos'); // Dienstkonten melden sich nie an // die Kennung der Person muss ein nicht leerer String sein (OIDC: höchstens 255 Zeichen), sonst landen mehrere Personen im selben Konto
  } catch (e) {
    req.log.warn(e, 'OIDC-Anmeldung fehlgeschlagen');
    dropFlow(reply, cname);
    return authPage(req, reply, 400, 'failedTitle', 'failed');
  }
  if (REQUIRED_GROUPS.length && !groupOk(c.groups)) {
    req.log.warn({ sub: c.sub }, 'Anmeldung abgelehnt: nicht in der erforderlichen Gruppe');
    dropFlow(reply, cname);
    return authPage(req, reply, 403, 'deniedTitle', 'denied', false);
  }
  // Anzeigename: erster nicht leerer Wert aus name, Benutzername, E-Mail, sub; höchstens 100 Zeichen
  const name = ([c.name, c.preferred_username, c.email, c.sub].map(v => (typeof v === 'string' ? v.trim() : '')).find(Boolean) ?? 'Unbekannt').slice(0, 100);
  // Nur bestätigte Adressen speichern: sie dienen zum Einladen, eine ungeprüfte dürfte sich jemand fremdes eintragen. Fehlt der Claim, gilt die Adresse (Mock-Login); ein ausdrückliches false wird verworfen.
  const unverified = c.email_verified === false || c.email_verified === 'false';
  if (unverified && c.email) req.log.warn({ sub: c.sub }, 'E-Mail nicht bestätigt (email_verified=false), Adresse wird nicht übernommen');
  const email = unverified ? null : (c.email as string | undefined) ?? null;
  const flags = groupFlags(c.groups);
  const [u] = await db.insert(users).values({ sub: c.sub, email, name, ...flags, color: sql<number>`${NEXT_AVATAR_COLOR}` })
    .onConflictDoUpdate({ target: users.sub, set: { email, name, ...flags } }).returning();
  await syncAvatar(u.id, c.picture, req.log);
  bumpPeople(); // Name, E-Mail, Foto oder Gruppen können sich geändert haben (ETag der Boards)
  const token = randomBytes(32).toString('base64url');
  if (REVALIDATE_MS && !tokens.refresh_token) req.log.warn({ sub: c.sub }, 'Der Anmeldedienst hat kein Refresh-Token geliefert (Scope offline_access am Provider freigegeben?): diese Person wird nicht geprüft');
  // Das Refresh-Token gehört der Person (users.refresh_token), nicht der Sitzung: Sitzungs- und Schlüsselprüfung benutzen dasselbe, immer das neueste (Anbieter mit Rotation)
  await db.insert(sessions).values({ id: hash(token), userId: u.id, expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5), idToken: tokens.id_token ?? null, refreshToken: null });
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  if (REVALIDATE_MS) { await pool.query('UPDATE users SET refresh_token=$2, group_checked_at=now(), group_ok_until=now()+make_interval(secs => $3) WHERE id=$1', [u.id, tokens.refresh_token ? seal(tokens.refresh_token) : null, KEY_OK_SECS]); personBackoff.delete(u.id); } // Zugehörigkeit gerade bestätigt: Schlüssel der Person gelten (wieder)
  dropFlow(reply, cname)
    .setCookie(SID, token, { httpOnly: true, sameSite: 'lax', secure: SECURE, path: '/', maxAge: SESSION_DAYS * 86400 })
    .redirect(f.next ?? '/');
});

// Foto-Avatar aus dem Claim picture übernehmen (bei jeder Anmeldung). Kein Foto im Claim oder beim Bilddienst (404) → altes Foto löschen; Netzstörung → altes Foto behalten. Fehler hier verhindern nie die Anmeldung.
const PHOTO_HOSTS = allowedHosts(env('OIDC_ISSUER'));
const PHOTO_DEV = process.env.AVATAR_DEV_ALLOW_PRIVATE === '1' ? { allowPrivate: true, allowHttp: true } : {}; // nur für den Dev-Stack (Testbild von einem lokalen Server)
async function syncAvatar(uid: string, picture: unknown, log: { info: Function; warn: Function }) {
  try {
    const p = await Promise.race([loadPhoto(picture, PHOTO_HOSTS, { ...PHOTO_DEV, why: r => log.info({ uid }, `Kein Foto übernommen: ${r}`) }), new Promise<never>((_, no) => setTimeout(() => no(new Error('Zeitüberschreitung')), 4000).unref())]);
    if (!p) { await pool.query('UPDATE users SET avatar_sha=NULL WHERE id=$1 AND avatar_sha IS NOT NULL', [uid]); await pool.query('DELETE FROM user_avatars WHERE user_id=$1', [uid]); return; }
    log.info({ uid, bytes: p.data.length }, 'Foto übernommen');
    await pool.query('INSERT INTO user_avatars(user_id,mime,data) VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET mime=$2,data=$3,updated_at=now()', [uid, p.mime, p.data]);
    await pool.query('UPDATE users SET avatar_sha=$2 WHERE id=$1', [uid, p.sha.slice(0, 16)]);
  } catch (e) { log.warn(e, 'Foto konnte nicht geladen werden: ein vorhandenes Foto bleibt'); }
}

// ---------- API guard: session + CSRF header ----------
// Schlüssel gilt nur, solange er nicht widerrufen/abgelaufen ist und die Person als zugehörig bestätigt ist (users.group_ok_until)
// svc = Schlüssel eines Dienstkontos: keine Prüfung beim Anmeldedienst (es gibt keine Anmeldung), es gilt nur Ablauf und Widerruf; entfernte Dienstkonten gelten nie
const KEY_SQL = `SELECT k.id, k.user_id "userId", k.project_id "projectId", k.can_delete "canDelete", u.group_ok_until > now() ok, u.group_checked_at "checkedAt", u.service_project IS NOT NULL svc
  FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.key_hash=$1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now()) AND u.service_removed_at IS NULL`;
const KEY_ID_SQL = KEY_SQL.replace('k.key_hash=$1', 'k.id=$1'); // Upload-Link: derselbe Schlüssel über seine Id
// Routen, die ein Schlüssel aufrufen darf (Methode + gematchte Route); alles andere ist für Schlüssel gesperrt, neue Routen also standardmäßig
const KEY_ROUTES = new Set([
  'GET /api/me', 'GET /api/boards', 'GET /api/boards/:id', 'GET /api/boards/:id/details', 'GET /api/cards/:id', 'GET /api/search',
  'POST /api/lists/:id/cards', 'PATCH /api/cards/:id', 'DELETE /api/cards/:id', 'POST /api/cards/:id/attachments', 'POST /api/cards/:id/text', 'GET /api/share/lists', 'GET /api/share/cards', // Anhänge und Text anhängen für den iPhone-Kurzbefehl: gleiche Grenzen wie in der Oberfläche, Kontingent je Projekt
  'POST /api/cards/:id/checklists', 'POST /api/checklists/:id/items', 'PATCH /api/items/:id',
  'PUT /api/cards/:id/labels/:lid', 'DELETE /api/cards/:id/labels/:lid', 'PUT /api/cards/:id/members/:uid', 'DELETE /api/cards/:id/members/:uid',
  'POST /api/cards/:id/comments', // Kommentar schreiben (MCP add_comment); Bearbeiten und Löschen nur in der Oberfläche
  'GET /api/boards/:id/trash', 'POST /api/cards/:id/restore', // Papierkorb ansehen und wiederherstellen (MCP list_trash/restore_card); endgültig löschen und leeren bleiben gesperrt
  'DELETE /api/checklists/:id', 'DELETE /api/items/:id', // Checklisten und Punkte löschen (ab Bearbeiter, ohne Löschfreigabe)
  'PATCH /api/attachments/:id', // Bild „Auf der Karte“ (MCP set_card_images, ab Bearbeiter); Anhänge herunterladen und löschen bleiben gesperrt
  'POST /api/cards/:id/upload-links', // Upload-Link (MCP create_upload_link): die Route nimmt nur interne Aufrufe aus MCP an
  'POST /api/cards/:id/archive', 'POST /api/cards/:id/unarchive', // Archiv (MCP archive_card/unarchive_card, ohne Löschfreigabe); Archiv-Liste und Massenaktionen nur in der Oberfläche
]);
// Verbundene Apps (routes/apps.ts): Zugangsschlüssel pa_… einer Zustimmung (1 Stunde), Prüfung der Person wie bei API-Schlüsseln; Dienstkonten haben nie eine Zustimmung.
// Nur die Routen in APP_ROUTES, nie MCP, v1 oder die übrigen Schlüssel-Routen. Außerdem: Schlüssel des Wikis für diese Person hinterlegen und
// Erwähnungen einer Seite melden (das Melden nur mit dem Recht cards:link der Zustimmung, prüft die Route über req.app.scope)
const APP_SQL = `SELECT g.id, g.user_id "userId", g.scope, u.group_ok_until > now() ok, u.group_checked_at "checkedAt", false svc
  FROM app_tokens t JOIN app_grants g ON g.id=t.grant_id JOIN users u ON u.id=g.user_id WHERE t.token_hash=$1 AND t.expires_at>now() AND u.service_project IS NULL`;
const APP_ROUTES = new Set(['GET /api/me', 'GET /api/cards/:id/preview', 'PUT /api/apps/key', 'POST /api/apps/refs/:ref']);
// Ist die Gruppenprüfung fällig oder die Frist abgelaufen, beim Anmeldedienst nachfragen (die Anfrage wartet höchstens 3 s). Eine abgelaufene Frist hebt nur eine erfolgreiche Prüfung wieder auf.
// Schlüssel: nur eine bestätigte Prüfung verlängert die Frist (fail-closed); Dienstkonten ohne Prüfung
const keyChecked = async (k: { svc: boolean; ok: boolean; checkedAt: Date | null; userId: string }, req: FastifyRequest) => {
  if (k.svc || (k.ok && k.checkedAt && Date.now() - k.checkedAt.getTime() <= KEY_CHECK_MS)) return true;
  const res = await checkPersonWait(k.userId, req.log);
  return !(res === 'blocked' || res === 'unreadable' || (!k.ok && res !== 'ok'));
};
// Limit je IP mit Speicher und Einstellungen des Plugins (dieselben Zähler wie an den Routen). Das Plugin hängt seine Hooks an jede Route, die laufen nach diesem globalen:
// ohne den Aufruf hier zählte eine abgewiesene Anfrage (401/403) nie, und massenhaft falsche Schlüssel oder Cookies kosteten ungebremst je eine Datenbankabfrage.
const limitIp = app.rateLimit();
app.addHook('onRequest', async (req, reply) => {
  // die gematchte Route prüfen, nicht den Rohpfad: '/%61pi/…' wird vom Router dekodiert und träfe sonst /api ohne Login
  if (!req.routeOptions.url?.startsWith('/api')) return;
  // Routen ohne eigene Grenze: schon vor der Prüfung zählen (das Plugin merkt sich das und zählt an der Route nicht noch einmal).
  // Routen mit eigener Grenze (Uploads, Vorschläge …) zählen dort; abgewiesen zählen sie hier ins allgemeine Limit.
  const own = !!req.routeOptions.config?.rateLimit;
  if (!own) await limitIp.call(app, req, reply);
  const deny = async (code: number, key: 'unauthenticated' | 'forbidden' | 'csrf') => { if (own) await limitIp.call(app, req, reply); return reply.code(code).send(errKey(key)); };
  // Upload-Link (PUT /api/uploads/:token): das Token im Pfad steht für den Schlüssel, der den Link angelegt hat. Der Schlüssel muss weiter gelten wie bei jedem Aufruf
  // (Ablauf, Widerruf, Prüfung der Person); Dienstkonten nie. Sitzung und Authorization-Header zählen hier nicht. Unbekannt, abgelaufen, verbraucht oder ungültig: schlicht 404
  if (req.routeOptions.url === '/api/uploads/:token') {
    const l = findLink((req.params as { token?: string }).token);
    const k = l ? (await pool.query(KEY_ID_SQL, [l.keyId])).rows[0] : undefined;
    if (!l || !k || k.svc || !(await keyChecked(k, req))) { if (own) await limitIp.call(app, req, reply); return reply.code(404).send(err('not-found')); }
    req.uid = k.userId; req.key = { id: k.id, projectId: k.projectId, canDelete: k.canDelete }; req.upload = l;
    return;
  }
  // Schnittstelle v1: nur mit API-Schlüssel, nie mit Sitzung; alle ihre Routen stehen Schlüsseln offen, die Rechte prüfen die Routen wie überall
  const v1 = req.routeOptions.url.startsWith('/api/v1/');
  if (v1 && req.headers.authorization === undefined) { reply.header('www-authenticate', 'Bearer'); return deny(401, 'unauthenticated'); }
  // Zugangsschlüssel einer verbundenen App: unbekannt oder abgelaufen = 401 (die App erneuert ihn oder bittet um eine neue Verbindung);
  // Person gerade nicht bestätigt (Gruppenprüfung, Anmeldedienst gestört) = 403, damit die App die Verbindung nicht verwirft
  const a = req.headers.authorization !== undefined ? /^Bearer (pa_[\w-]{43})$/.exec(req.headers.authorization) : null;
  if (a) {
    const g = WIKI && !v1 ? (await pool.query(APP_SQL, [hash(a[1])])).rows[0] : undefined;
    if (!g) { reply.header('www-authenticate', 'Bearer error="invalid_token"'); return deny(401, 'unauthenticated'); }
    if (!APP_ROUTES.has(`${req.method} ${req.routeOptions.url}`)) return deny(403, 'forbidden');
    if (!(await keyChecked(g, req))) return deny(403, 'forbidden');
    req.uid = g.userId; req.app = { grantId: g.id, scope: g.scope as string };
    pool.query("UPDATE app_grants SET last_used_at=now() WHERE id=$1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')", [g.id]).catch(() => {});
    return;
  }
  // API-Schlüssel (Authorization: Bearer): ersetzt die Sitzung, das Cookie wird dann ignoriert, der CSRF-Header entfällt (ein fremder Browser kann den Header nicht setzen). Nur Routen der Allowlist.
  if (req.headers.authorization !== undefined) {
    const m = /^Bearer (pk_[\w-]{43})$/.exec(req.headers.authorization);
    const k = m ? (await pool.query(KEY_SQL, [hash(m[1])])).rows[0] : undefined;
    if (!k) return deny(401, 'unauthenticated');
    if (!(await keyChecked(k, req))) return deny(401, 'unauthenticated');
    const route = `${req.method} ${req.routeOptions.url}`;
    if (!(v1 || KEY_ROUTES.has(route)) || (route === 'DELETE /api/cards/:id' && !k.canDelete)) return deny(403, 'forbidden');
    // Dienstkonten nur über v1 (D10): direkt nur /api/v1/…, die übrigen Schlüssel-Routen nur als interner Aufruf aus v1 (nicht aus MCP, nicht von außen)
    if (k.svc && !v1 && !(isInternal(req) && req.headers['x-pinak-via'] === 'v1')) return deny(403, 'forbidden');
    req.uid = k.userId; req.key = { id: k.id, projectId: k.projectId, canDelete: k.canDelete };
    pool.query("UPDATE api_keys SET last_used_at=now() WHERE id=$1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')", [k.id]).catch(() => {});
    return;
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-requested-with'] !== 'pinak') return deny(403, 'csrf');
  const s = await sessionOf(req);
  if (!s) return deny(401, 'unauthenticated');
  req.uid = s.uid; req.sid = s.sid;
});
// Sitzung aus dem Cookie (auch für Seiten außerhalb von /api, etwa die Zustimmung für das Wiki). Ist die Prüfung fällig, beim Anmeldedienst nachfragen (wartet höchstens 3 s);
// Sitzungen: nur eine endgültige Ablehnung meldet ab, Störungen nicht (fail-open)
export async function sessionOf(req: FastifyRequest): Promise<{ uid: string; sid: string } | null> {
  const t = req.cookies[SID];
  const s = t ? (await pool.query('SELECT s.user_id uid, s.checked_at checked, (u.refresh_token IS NOT NULL OR s.refresh_token IS NOT NULL) rt FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=$1 AND s.expires_at>now()', [hash(t)])).rows[0] : undefined;
  if (!s) return null;
  if (REVALIDATE_MS && s.rt && Date.now() - s.checked.getTime() > REVALIDATE_MS && (await checkPersonWait(s.uid, req.log)) === 'blocked') return null;
  return { uid: s.uid, sid: hash(t!) };
}

// Prüfung einer Person beim Anmeldedienst (Refresh-Token-Grant), gemeinsam für ihre Sitzungen und ihre API-Schlüssel. Es gibt ein Refresh-Token je Person (users.refresh_token,
// aus der letzten Anmeldung); je Person läuft höchstens eine Prüfung gleichzeitig, alle Wartenden bekommen dasselbe Ergebnis. Schickt der Anbieter ein neues Token (Rotation),
// wird es sofort gespeichert, aber nur, wenn noch das eingelöste drinsteht (eine Anmeldung in der Zwischenzeit gewinnt); die Datenbank bleibt während der Anfrage frei.
//   ok          bestätigt (Gruppen geprüft, wenn verlangt): Sitzungen gelten als geprüft, die Frist der Schlüssel wird verlängert
//   nogroups    Token gilt, aber weder Refresh-Antwort noch UserInfo nennen Gruppen: Sitzungen bleiben (Prüfung übersprungen), Schlüssel unbestätigt
//   unconfirmed Störung (Netz, Zeitüberschreitung, 5xx, falsche Client-Daten) oder kein Token: Sitzungen bleiben (fail-open), Schlüssel gelten nur bis zum Fristende
//   blocked     endgültig abgelehnt (invalid_grant, Gruppe verloren, andere Person): alle Sitzungen beendet, Schlüssel gesperrt bis zur nächsten Anmeldung
//   unreadable  Token nicht lesbar (SESSION_SECRET geändert): Sitzungen bleiben ungeprüft, Schlüssel sofort gesperrt bis zur nächsten Anmeldung
type Check = 'ok' | 'nogroups' | 'unconfirmed' | 'blocked' | 'unreadable';
const personInflight = new Map<string, Promise<Check>>(), personBackoff = new Map<string, number>();
setInterval(() => { const now = Date.now(); for (const [u, t] of personBackoff) if (t <= now) personBackoff.delete(u); }, 600e3).unref(); // abgelaufene Pausen wegräumen
// höchstens 3 s warten; hängt der Anmeldedienst, müssen nicht alle weiteren Anfragen ebenfalls warten (30 s Pause)
export const checkPersonWait = (uid: string, log: { info: Function; warn: Function }) => Promise.race([checkPerson(uid, log), new Promise<Check>(r => setTimeout(() => { if (personInflight.has(uid)) personBackoff.set(uid, Date.now() + 30_000); r('unconfirmed'); }, 3000).unref())]);
function checkPerson(uid: string, log: { info: Function; warn: Function }): Promise<Check> {
  if ((personBackoff.get(uid) ?? 0) > Date.now()) return Promise.resolve('unconfirmed');
  const running = personInflight.get(uid); if (running) return running;
  const p = (async (): Promise<Check> => {
    // Token der Person; nur für Sitzungen aus der Zeit vor dieser Regel (Token noch an der Sitzung) das jüngste der Sitzungen
    const u = (await pool.query(`SELECT sub, refresh_token urt, (SELECT s.refresh_token FROM sessions s WHERE s.user_id=u.id AND s.refresh_token IS NOT NULL ORDER BY s.checked_at DESC LIMIT 1) srt FROM users u WHERE id=$1`, [uid])).rows[0];
    const sealed: string | null = u?.urt ?? u?.srt ?? null, fromSession = !u?.urt && !!u?.srt;
    if (!sealed) return 'unconfirmed';
    // Speichern und Sperren nur, solange users.refresh_token noch dem Stand dieser Prüfung entspricht (sonst hat sich die Person inzwischen neu angemeldet)
    let before: string | null = u.urt ?? null;
    const block = async (why: string): Promise<Check> => {
      // Gruppenrechte gelten ab hier als entzogen (sonst ruht die Leitung einer gesperrten Person nie und ihr Projekt wird nicht verwaist); die nächste Anmeldung liest sie neu
      const r = (await pool.query(`WITH x AS (UPDATE users SET refresh_token=NULL, group_ok_until=NULL, can_lead=false, is_admin=false WHERE id=$1 AND refresh_token IS NOT DISTINCT FROM $2 RETURNING id), p AS (DELETE FROM push_subscriptions WHERE user_id IN (SELECT id FROM x)), s AS (DELETE FROM sessions WHERE user_id IN (SELECT id FROM x) RETURNING 1) SELECT (SELECT count(*) FROM s)::int n, (SELECT count(*) FROM x)::int u`, [uid, before])).rows[0];
      if (r.u) bumpPeople();
      log.info({ uid, sessions: r.n }, `${why}: abgemeldet, API-Schlüssel der Person gesperrt, Push-Abos entfernt, Gruppenrechte entzogen`); personBackoff.delete(uid); return 'blocked';
    };
    let refresh: string;
    try { refresh = unseal(sealed); } catch {
      // nicht mehr lesbar (SESSION_SECRET geändert): nicht prüfbar. Sitzungen bleiben (ungeprüft), Schlüssel sind gesperrt bis zur nächsten Anmeldung
      log.warn({ uid }, 'Refresh-Token nicht lesbar (SESSION_SECRET geändert?): diese Person wird bis zur nächsten Anmeldung nicht geprüft, ihre API-Schlüssel sind gesperrt');
      await pool.query('UPDATE users SET refresh_token=NULL, group_ok_until=NULL WHERE id=$1 AND refresh_token IS NOT DISTINCT FROM $2', [uid, before]); await pool.query('UPDATE sessions SET refresh_token=NULL WHERE user_id=$1', [uid]);
      return 'unreadable';
    }
    let tokens: Awaited<ReturnType<typeof oidc.refreshTokenGrant>>, config: oidc.Configuration;
    try { config = await getConfig(); tokens = await oidc.refreshTokenGrant(config, refresh); } catch (e) {
      if (e instanceof oidc.ResponseBodyError && e.error === 'invalid_grant') return block('Anmeldedienst lässt die Person nicht mehr zu (invalid_grant)');
      personBackoff.set(uid, Date.now() + 60_000); log.warn(e, 'Sitzungsprüfung beim Anmeldedienst nicht möglich: Sitzungen bleiben vorerst gültig, API-Schlüssel gelten bis zum Ende der Karenz'); return 'unconfirmed';
    }
    // neues Token sofort sichern (Rotation), bevor irgendetwas anderes schiefgehen kann; ein Token aus einer alten Sitzung wandert dabei zur Person
    const fresh = tokens.refresh_token ? seal(tokens.refresh_token) : fromSession ? sealed : null;
    if (fresh) {
      if (!(await pool.query('UPDATE users SET refresh_token=$3 WHERE id=$1 AND refresh_token IS NOT DISTINCT FROM $2', [uid, before, fresh])).rowCount) return 'unconfirmed'; // inzwischen neu angemeldet: dieses Ergebnis ist überholt
      before = fresh;
    }
    if (fromSession) await pool.query('UPDATE sessions SET refresh_token=NULL WHERE user_id=$1', [uid]);
    const claims = tokens.claims();
    if (claims && claims.sub !== u.sub) return block('Antwort des Anmeldedienstes gehört zu einer anderen Person');
    // Gruppen: aus dem neuen ID-Token; fehlt es oder nennt es keine Gruppen, aus dem UserInfo-Endpunkt (den hat jeder OIDC-Anbieter)
    let groups: unknown = claims?.groups;
    if (!Array.isArray(groups) && tokens.access_token) {
      try { groups = (await oidc.fetchUserInfo(config, tokens.access_token, u.sub)).groups; } catch (e) { log.warn(e, 'UserInfo des Anmeldedienstes nicht abrufbar'); }
    }
    if (Array.isArray(groups)) { const f = groupFlags(groups); if ((await pool.query('UPDATE users SET can_lead=$2, is_admin=$3 WHERE id=$1 AND (can_lead, is_admin) IS DISTINCT FROM ($2, $3)', [uid, f.canLead, f.isAdmin])).rowCount) bumpPeople(); } // Gruppen jedes Mal aktuell halten (geändert: Projektleitung wirkt anders, ETag der Boards)
    if (REQUIRED_GROUPS.length && Array.isArray(groups) && !groupOk(groups)) return block('Person ist nicht mehr in der erforderlichen Gruppe');
    const confirmed = !REQUIRED_GROUPS.length || Array.isArray(groups);
    if (!confirmed) log.warn({ uid }, 'Weder die Antwort des Anmeldedienstes noch UserInfo enthalten einen groups-Claim: Gruppenprüfung übersprungen, API-Schlüssel nicht bestätigt');
    await pool.query('UPDATE sessions SET checked_at=now() WHERE user_id=$1', [uid]);
    await pool.query(`UPDATE users SET group_checked_at=now()${confirmed ? ', group_ok_until=now()+make_interval(secs => $2)' : ''} WHERE id=$1`, confirmed ? [uid, KEY_OK_SECS] : [uid]);
    if (confirmed) personBackoff.delete(uid); else personBackoff.set(uid, Date.now() + 5 * 60_000);
    return confirmed ? 'ok' : 'nogroups';
  })().finally(() => personInflight.delete(uid));
  personInflight.set(uid, p); return p;
}

// Leitungen und Administratoren auch ohne eigene Anfrage prüfen: sonst bleibt die Leitung einer ausgeschiedenen Person, die Pinak nicht mehr öffnet,
// wirksam, und ihr Projekt wird nie verwaist (kein Administrator kann eine neue Leitung ernennen). Nur fällige (letzte Prüfung älter als REVALIDATE_MINUTES),
// eine nach der anderen; nach 3 nicht bestätigten Prüfungen in Folge (Anmeldedienst gestört) bis zum nächsten Lauf aufhören.
let leadSweep = false;
export async function sweepLeads() {
  if (!REVALIDATE_MS || leadSweep) return;
  leadSweep = true;
  try {
    const due = (await pool.query(`SELECT id FROM users WHERE (can_lead OR is_admin) AND service_project IS NULL AND refresh_token IS NOT NULL
      AND (group_checked_at IS NULL OR group_checked_at < now() - make_interval(secs => $1)) ORDER BY group_checked_at NULLS FIRST LIMIT 200`, [REVALIDATE_MS / 1000])).rows;
    let fails = 0;
    for (const { id } of due) {
      const r = await checkPerson(id, app.log);
      fails = r === 'unconfirmed' ? fails + 1 : 0;
      if (fails >= 3) { app.log.warn('Prüfung der Leitungen beim Anmeldedienst abgebrochen (3 Prüfungen nicht möglich), neuer Versuch beim nächsten Lauf'); break; }
    }
  } catch (e) { app.log.warn(e, 'Prüfung der Leitungen beim Anmeldedienst fehlgeschlagen'); }
  finally { leadSweep = false; }
}
