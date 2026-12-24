// Verbundene Apps: Pinak als kleiner OAuth-Anbieter für das Wiki (RFC 6749, Code-Fluss mit vertraulichem Client;
// PKCE wird geprüft, wenn die App es mitschickt). Je Person und App eine Zustimmung (app_grants) mit Erneuerungsschlüssel pr_…, dazu Zugangsschlüssel pa_… für 1 Stunde (app_tokens).
// Ein Zugangsschlüssel darf nur die Routen in APP_ROUTES (auth.ts): /api/me und die Vorschau einer Karte. Gespeichert werden nur Hashes; die Codes liegen im Speicher (ein Prozess, 60 s, einmalig).
// Erwähnungen: das Wiki meldet mit dem Zugang der Person, die eine Seite speichert, welche Karten die Seite
// erwähnt (Recht cards:link), und räumt mit den Zugangsdaten der App wieder auf. Pinak speichert nur die Kennung der Seite; den Titel fragt es beim Anzeigen mit dem Schlüssel des Wikis
// der ansehenden Person nach (back_key), so sieht niemand Titel von Seiten, die er im Wiki nicht öffnen darf.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { app, notify } from '../app';
import { pool } from '../db';
import { BASE, WIKI, DUE_SOON_HOURS, env, hash, seal, unseal } from '../config';
import { Q, can, guard, inTx, pid, uuid } from '../core';
import { reqLang, tr } from '../lang';
import { err, type ServerTexts } from '../texts';
import { sessionOf } from './auth';

const ACCESS_SECS = 3600, CODE_MS = 60_000, CONSENT_MS = 10 * 60_000, CLIENT = 'wiki';
// Rechte, um die das Wiki bitten darf: lesen (Vorschau) und Erwähnungen melden. Ohne scope in der Anfrage nur lesen
const SCOPES = ['cards:read', 'cards:link'], READ = 'cards:read', LINK = 'cards:link';
const scopeOf = (s?: string) => { const want = new Set((s ?? '').split(' ').filter(Boolean)); return SCOPES.filter(x => x === READ || want.has(x)).join(' '); };
const token = (prefix: string) => prefix + randomBytes(32).toString('base64url'); // 43 Zeichen nach dem Präfix wie bei API-Schlüsseln
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
// Kennung einer Seite im Wiki (slugId); Pinak baut daraus selbst die Adresse <WIKI_URL>/p/<Kennung>, nie aus einer Angabe des Wikis
const REF = z.string().regex(/^[A-Za-z0-9]{1,40}$/);
// Anmeldung der App per HTTP Basic (Erwähnungen aufräumen)
const appClient = (req: FastifyRequest) => {
  const m = /^Basic ([A-Za-z0-9+/=]{1,400})$/.exec(req.headers.authorization ?? ''); if (!m || !WIKI) return false;
  const [i, ...r] = Buffer.from(m[1], 'base64').toString().split(':');
  try { return same(decodeURIComponent(i), WIKI.clientId) && same(decodeURIComponent(r.join(':')), WIKI.secret); } catch { return false; }
};

// Codes im Speicher: Hash des Codes → Person, Ablauf, PKCE. Höchstens 1.000 offene (jeder braucht eine Sitzung und eine Zustimmung)
type Code = { uid: string; exp: number; challenge: string | null; scope: string };
const codes = new Map<string, Code>();
setInterval(() => { const now = Date.now(); for (const [k, c] of codes) if (c.exp <= now) codes.delete(k); }, 60_000).unref();

// Anfrage an /oauth/authorize. Ungültige client_id oder redirect_uri: Fehlerseite in Pinak (nie zu einer ungeprüften Adresse zurückspringen); alles Weitere meldet Pinak an die App zurück
const Auth = z.object({
  response_type: z.string().max(20), client_id: z.string().max(100), redirect_uri: z.string().max(500), state: z.string().max(2000).optional(), scope: z.string().max(200).optional(),
  code_challenge: z.string().regex(/^[\w.~-]{43,128}$/).optional(), code_challenge_method: z.string().max(10).optional(),
});
type AuthReq = z.infer<typeof Auth>;
const authFields = (p: AuthReq) => Object.entries({ response_type: p.response_type, client_id: p.client_id, redirect_uri: p.redirect_uri, state: p.state, scope: p.scope, code_challenge: p.code_challenge, code_challenge_method: p.code_challenge_method }).filter((e): e is [string, string] => e[1] !== undefined);
const back = (p: AuthReq, q: Record<string, string>) => `${WIKI!.redirect}?${new URLSearchParams({ ...q, ...(p.state !== undefined ? { state: p.state } : {}) })}`;

// Zustimmung: das Formular trägt einen Prüfwert über Sitzung, Anfrage und Ablauf (eine fremde Seite kann ihn nicht kennen, also auch keine Zustimmung erschleichen)
const CONSENT_KEY = createHash('sha256').update('pinak-app-consent:' + env('SESSION_SECRET')).digest();
const consentMac = (sid: string, p: AuthReq, exp: number) => createHmac('sha256', CONSENT_KEY).update(JSON.stringify([sid, authFields(p), exp])).digest('base64url');

type ConnectText = keyof ServerTexts['CONNECT'];
// Seiten der Zustimmung (Server-HTML wie die Anmeldeseiten). Eigene CSP: Formular nur an Pinak, danach Weiterleitung zum Wiki (Chrome prüft form-action auch für die Weiterleitung).
// Referrer-Policy same-origin statt no-referrer (helmet): sonst schickt der Browser beim Absenden Origin: null und die Prüfung der Herkunft schlägt fehl; das Wiki bekommt weiter keinen Referer
const page = (reply: FastifyReply, lang: string, code: number, heading: ConnectText, body: string) => {
  const C = tr(lang).CONNECT;
  return reply.code(code).type('text/html; charset=utf-8')
    .header('referrer-policy', 'same-origin').header('content-security-policy', `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${WIKI ? WIKI.origin : ''}; frame-ancestors 'none'; base-uri 'none'`)
    .send(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Pinak – ${esc(C[heading])}</title></head>` +
      `<body style="font-family:system-ui,sans-serif;max-width:30rem;margin:14vh auto;padding:0 1.25rem;line-height:1.5"><main><h1 style="font-size:1.4rem">${esc(C[heading])}</h1>${body}</main></body></html>`);
};
const bad = async (req: FastifyRequest, reply: FastifyReply, uid?: string) => { const lang = await reqLang({ uid, headers: req.headers }); return page(reply, lang, 400, 'badTitle', `<p>${esc(tr(lang).CONNECT.bad)}</p>`); };
const BTN = 'display:inline-block;min-height:2.75rem;padding:.6rem 1rem;border-radius:.6rem;border:0;font:inherit;cursor:pointer;margin:0 .5rem .5rem 0';

// Prüft die Anfrage; null = Fehlerseite, string = Fehler an die App zurückmelden, sonst die Anfrage
const checkAuth = (raw: unknown): AuthReq | string | null => {
  const r = Auth.safeParse(raw); if (!r.success) return null;
  const p = r.data;
  if (p.client_id !== WIKI!.clientId || p.redirect_uri !== WIKI!.redirect) return null;
  if (p.response_type !== 'code') return 'unsupported_response_type';
  if (p.scope && !p.scope.split(' ').filter(Boolean).every(s => SCOPES.includes(s))) return 'invalid_scope';
  if (p.code_challenge ? p.code_challenge_method !== 'S256' : p.code_challenge_method !== undefined) return 'invalid_request';
  return p;
};

// Neue Zustimmung (ersetzt eine frühere derselben Person für dieselbe App) oder neuer Zugangsschlüssel zu einer bestehenden
async function issue(uid: string, grant: string | null, scope: string) {
  const access = token('pa_'), refresh = grant ? null : token('pr_');
  const id = await inTx(async c => {
    await c.query('DELETE FROM app_tokens WHERE expires_at < now()'); // abgelaufene aller Zustimmungen wegräumen (Index auf expires_at)
    // eine neue Zustimmung ersetzt die alte samt Schlüssel des Wikis (das Wiki schickt nach der Verbindung einen neuen)
    const g = grant ?? (await c.query(`INSERT INTO app_grants(user_id, client, refresh_hash, scope) VALUES($1,$2,$3,$4)
      ON CONFLICT (user_id, client) DO UPDATE SET refresh_hash=EXCLUDED.refresh_hash, scope=EXCLUDED.scope, back_key=NULL, created_at=now(), last_used_at=NULL RETURNING id`, [uid, CLIENT, hash(refresh!), scope])).rows[0].id as string;
    if (!grant) await c.query('DELETE FROM app_tokens WHERE grant_id=$1', [g]); // Schlüssel der ersetzten Verbindung gelten nicht mehr
    else await c.query('DELETE FROM app_tokens WHERE grant_id=$1 AND token_hash NOT IN (SELECT token_hash FROM app_tokens WHERE grant_id=$1 ORDER BY expires_at DESC LIMIT 4)', [g]); // höchstens 5 gültige je Verbindung
    await c.query("INSERT INTO app_tokens(token_hash, grant_id, expires_at) VALUES($1,$2,now()+make_interval(secs => $3))", [hash(access), g, ACCESS_SECS]);
    return g;
  });
  return { id, body: { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECS, scope, ...(refresh ? { refresh_token: refresh } : {}) } };
}

if (WIKI) {
  // 1. Die App schickt die Person hierher. Ohne Sitzung erst anmelden (Rücksprung hierher), dann die Zustimmung zeigen
  app.get('/oauth/authorize', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const p = checkAuth(req.query);
    if (!p) return bad(req, reply);
    if (typeof p === 'string') return reply.redirect(back(Auth.parse(req.query), { error: p }));
    const s = await sessionOf(req);
    if (!s) return reply.redirect(`/auth/login?next=${encodeURIComponent(`/oauth/authorize?${new URLSearchParams(authFields(p))}`)}`);
    const name = (await pool.query('SELECT name FROM users WHERE id=$1', [s.uid])).rows[0]?.name as string | undefined;
    if (!name) return bad(req, reply);
    const lang = await reqLang({ uid: s.uid, headers: req.headers }), C = tr(lang).CONNECT, exp = Date.now() + CONSENT_MS, n = esc(name);
    const hidden = [...authFields(p), ['exp', String(exp)], ['mac', consentMac(s.sid, p, exp)]].map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
    return page(reply, lang, 200, 'title',
      `<p>${esc(C.intro).replace('{name}', `<strong>${n}</strong>`)}</p><p>${esc(C.scope).replace('{name}', n)}</p>${scopeOf(p.scope).includes(LINK) ? `<p>${esc(C.link)}</p>` : ''}<p>${esc(C.revoke)}</p>` +
      `<form method="post" action="/oauth/authorize" style="margin-top:1.5rem">${hidden}` +
      `<button name="decision" value="allow" style="${BTN};background:#2563eb;color:#fff">${esc(C.allow)}</button>` +
      `<button name="decision" value="deny" style="${BTN};background:rgba(127,127,127,.18);color:inherit">${esc(C.deny)}</button></form>`);
  });

  app.register(async f => {
    // Formular der Zustimmung und Token-Endpunkt senden application/x-www-form-urlencoded (nur in diesem Bereich, die /api-Routen bleiben bei JSON)
    f.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));

    // 2. Die Person entscheidet. Erlauben: Code (60 s, einmalig) an die App; Ablehnen: access_denied
    f.post('/oauth/authorize', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
      const b = (req.body ?? {}) as Record<string, unknown>, s = await sessionOf(req);
      const origin = req.headers.origin; // Browser schicken Origin bei POST mit; fehlt es, entscheidet der Prüfwert allein
      if (!s || (origin !== undefined && origin !== new URL(BASE).origin)) return bad(req, reply, s?.uid);
      const p = checkAuth(b), exp = Number(b.exp);
      if (!p || typeof p === 'string' || !Number.isSafeInteger(exp) || exp < Date.now() || typeof b.mac !== 'string' || !same(b.mac, consentMac(s.sid, p, exp))) return bad(req, reply, s.uid);
      if (b.decision !== 'allow') return reply.redirect(back(p, { error: 'access_denied' }), 303);
      if (codes.size >= 1000) return reply.redirect(back(p, { error: 'temporarily_unavailable' }), 303);
      const code = randomBytes(32).toString('base64url');
      codes.set(hash(code), { uid: s.uid, exp: Date.now() + CODE_MS, challenge: p.code_challenge ?? null, scope: scopeOf(p.scope) });
      req.log.info({ uid: s.uid }, 'Verbindung mit dem Wiki erlaubt');
      return reply.redirect(back(p, { code }), 303);
    });

    // 3. Die App tauscht den Code (oder später den Erneuerungsschlüssel) gegen einen Zugangsschlüssel. Anmeldung der App per Basic oder im Rumpf (client_secret_post)
    f.post('/oauth/token', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
      reply.header('cache-control', 'no-store').header('pragma', 'no-cache');
      const b = (req.body ?? {}) as Record<string, unknown>, str = (k: string) => (typeof b[k] === 'string' ? b[k] as string : '');
      let id = str('client_id'), secret = str('client_secret');
      const basic = /^Basic ([A-Za-z0-9+/=]{1,400})$/.exec(req.headers.authorization ?? '');
      if (basic) { const [i, ...r] = Buffer.from(basic[1], 'base64').toString().split(':'); try { id = decodeURIComponent(i); secret = decodeURIComponent(r.join(':')); } catch { id = ''; } }
      if (!same(id, WIKI!.clientId) || !same(secret, WIKI!.secret)) { req.log.warn('Token-Anfrage mit falschen App-Zugangsdaten'); return reply.code(401).header('www-authenticate', 'Basic').send({ error: 'invalid_client' }); }
      if (str('grant_type') === 'authorization_code') {
        const k = hash(str('code')), c = codes.get(k); codes.delete(k);
        if (!c || c.exp < Date.now() || str('redirect_uri') !== WIKI!.redirect) return reply.code(400).send({ error: 'invalid_grant' });
        if (c.challenge && !same(createHash('sha256').update(str('code_verifier')).digest('base64url'), c.challenge)) return reply.code(400).send({ error: 'invalid_grant' });
        const r = await issue(c.uid, null, c.scope);
        req.log.info({ uid: c.uid, grant: r.id }, 'Wiki verbunden');
        return r.body;
      }
      if (str('grant_type') === 'refresh_token') {
        const g = str('refresh_token').startsWith('pr_') ? (await pool.query('SELECT g.id, g.user_id uid, g.scope FROM app_grants g JOIN users u ON u.id=g.user_id WHERE g.refresh_hash=$1 AND g.client=$2 AND u.service_project IS NULL', [hash(str('refresh_token')), CLIENT])).rows[0] : undefined;
        if (!g) return reply.code(400).send({ error: 'invalid_grant' }); // getrennt (Mein Konto → Verbundene Apps) oder durch eine neue Verbindung ersetzt
        return (await issue(g.uid, g.id, g.scope)).body;
      }
      return reply.code(400).send({ error: 'unsupported_grant_type' });
    });

    // Erwähnungen aufräumen: das Wiki meldet je Seite, welche Karten sie noch erwähnt (keep); alle übrigen Erwähnungen dieser Seite entfallen (Seite gelöscht: keep leer).
    // Anmeldung nur mit den Zugangsdaten der App (Basic), ohne Person: das Wiki weiß, was auf seinen Seiten steht, und darf so auch aufräumen, wenn niemand verbunden ist. Anlegen geht nur mit Person
    f.put('/oauth/refs/:ref', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
      if (!appClient(req)) { req.log.warn('Erwähnungen aufräumen mit falschen App-Zugangsdaten'); return reply.code(401).header('www-authenticate', 'Basic').send({ error: 'invalid_client' }); }
      const ref = REF.parse((req.params as { ref: string }).ref), { keep } = z.object({ keep: z.array(uuid).max(1000) }).parse(req.body);
      const boards = (await pool.query(`WITH d AS (DELETE FROM card_refs WHERE client=$1 AND ref=$2 AND NOT (card_id = ANY($3::uuid[])) RETURNING card_id)
        SELECT DISTINCT l.board_id b FROM d JOIN cards c ON c.id=d.card_id JOIN lists l ON l.id=c.list_id`, [CLIENT, ref, keep])).rows;
      for (const r of boards) notify(r.b);
      return reply.code(204).send();
    });
  });

  // Mein Konto → Verbundene Apps: nur mit Sitzung (weder API-Schlüssel noch Zugangsschlüssel einer App)
  app.get('/api/apps', async req => ({
    apps: (await pool.query('SELECT id, client, created_at "createdAt", last_used_at "lastUsedAt" FROM app_grants WHERE user_id=$1 ORDER BY created_at', [req.uid])).rows.map(g => ({ ...g, url: WIKI!.origin })),
  }));
  app.delete('/api/apps/:id', async (req, reply) => {
    const gid = pid(req), n = (await pool.query('DELETE FROM app_grants WHERE id=$1 AND user_id=$2', [gid, req.uid])).rowCount;
    if (n) { titles.forget(gid); req.log.info({ uid: req.uid }, 'Verbindung mit dem Wiki getrennt'); }
    return n ? reply.code(204).send() : reply.code(404).send(err('not-found'));
  });

  // Vorschau einer Karte für das Wiki (ab Betrachter; Papierkorb = 404, archivierte mit archived: true). Ohne Beschreibung, Kommentare, Anhänge und Zeiten.
  // Grenze je Verbindung statt je IP: alle Personen kommen über den Server des Wikis (eine Adresse)
  app.get('/api/cards/:id/preview', { config: { rateLimit: { max: 600, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => req.app ? `app:${req.app.grantId}` : `ip:${req.ip}` } } }, async (req, reply) => {
    const id = pid(req), b = await guard(req, reply, Q.card, id, 1); if (!b) return;
    const c = (await pool.query(`SELECT c.id, c.title, c.due, c.due_done "dueDone", c.archived_at IS NOT NULL archived, l.id "listId", l.name "listName", l.done "endList",
      bo.id "boardId", bo.name "boardName", COALESCE(bo.due_soon_hours, $2) "soonHours" FROM cards c JOIN lists l ON l.id=c.list_id JOIN boards bo ON bo.id=l.board_id WHERE c.id=$1 AND c.deleted_at IS NULL`, [id, DUE_SOON_HOURS])).rows[0];
    if (!c) return reply.code(404).send(err('not-found'));
    const rows = (await pool.query('SELECT u.name, u.email FROM card_members m JOIN users u ON u.id=m.user_id WHERE m.card_id=$1 ORDER BY lower(u.name)', [id])).rows;
    const members = rows.map(r => r.name as string);
    // Je Person ein Schlüssel aus der E-Mail-Adresse, damit das Wiki sie seinen eigenen Konten zuordnet (Foto). HMAC mit dem Geheimnis der App: ohne das Geheimnis verrät er nichts
    const people = rows.map(r => ({ name: r.name as string, key: r.email ? createHmac('sha256', WIKI!.secret).update(String(r.email).trim().toLowerCase()).digest('hex') : null }));
    const labels = (await pool.query('SELECT lb.name, lb.color FROM card_labels cl JOIN labels lb ON lb.id=cl.label_id WHERE cl.card_id=$1 ORDER BY lb.pos NULLS LAST, lb.name', [id])).rows;
    const done = c.dueDone || c.endList, due = c.due ? (c.due as Date).getTime() : null;
    const state = done ? 'done' : due === null ? null : due < Date.now() ? 'overdue' : due - Date.now() < c.soonHours * 36e5 ? 'soon' : null;
    return {
      id: c.id, title: c.title, url: `${BASE}/b/${c.boardId}?karte=${c.id}`, board: { id: c.boardId, name: c.boardName }, list: { id: c.listId, name: c.listName, done: c.endList },
      due: c.due, done, archived: c.archived, state, members, people, labels,
    };
  });

  // Schlüssel des Wikis für diese Person: das Wiki legt ihn beim Verbinden an und schickt ihn mit dem frischen Zugangsschlüssel. Er erlaubt im Wiki nur,
  // Titel von Seiten zu erfragen, die diese Person öffnen darf. Gilt, bis die Verbindung auf einer Seite getrennt oder neu aufgebaut wird
  app.put('/api/apps/key', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!req.app) return reply.code(403).send(err('forbidden'));
    const { key } = z.object({ key: z.string().regex(/^dk_[\w-]{43}$/) }).parse(req.body);
    await pool.query('UPDATE app_grants SET back_key=$2 WHERE id=$1', [req.app.grantId, seal(key)]);
    titles.forget(req.app.grantId);
    return reply.code(204).send();
  });

  // Erwähnungen melden: das Wiki meldet mit dem Zugang der Person, die eine Seite speichert, die Karten auf der Seite. Angelegt wird nur, was diese Person sehen darf
  // (ab Betrachter, auch archivierte); die übrigen meldet das Wiki später mit einer anderen Person. Antwort: die Karten, die jetzt erwähnt sind
  app.post('/api/apps/refs/:ref', { config: { rateLimit: { max: 600, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => req.app ? `app:${req.app.grantId}` : `ip:${req.ip}` } } }, async (req, reply) => {
    if (!req.app || !req.app.scope.split(' ').includes(LINK)) return reply.code(403).send(err('forbidden'));
    const ref = REF.parse((req.params as { ref: string }).ref), { cards } = z.object({ cards: z.array(uuid).max(100) }).parse(req.body);
    const linked: string[] = [], boards = new Set<string>();
    for (const id of new Set(cards)) {
      const b = (await pool.query(Q.card, [id])).rows[0]?.b as string | undefined;
      if (!b || !(await can(b, req, 1))) continue;
      if ((await pool.query('INSERT INTO card_refs(card_id, client, ref, created_by) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [id, CLIENT, ref, req.uid])).rowCount) boards.add(b);
      linked.push(id);
    }
    for (const b of boards) notify(b);
    return { linked };
  });

  // Erwähnungen einer Karte für den Kartendialog (nur mit Sitzung): Titel und Bereich nur für Seiten, die die ansehende Person im Wiki öffnen darf.
  // titles: 'ok' = erfragt, 'notConnected' = Person hat das Wiki nicht verbunden (oder die Verbindung gilt nicht mehr), 'unavailable' = das Wiki gerade nicht erreichbar
  app.get('/api/cards/:id/refs', async (req, reply) => {
    const id = pid(req), b = await guard(req, reply, Q.card, id, 1); if (!b) return;
    const refs = (await pool.query('SELECT ref FROM card_refs WHERE card_id=$1 AND client=$2 ORDER BY created_at, ref', [id, CLIENT])).rows.map(r => r.ref as string);
    const g = refs.length ? (await pool.query('SELECT id, back_key FROM app_grants WHERE user_id=$1 AND client=$2', [req.uid, CLIENT])).rows[0] : undefined;
    const found = g?.back_key ? await titles.get(g.id, g.back_key, refs, req) : 'notConnected';
    return {
      titles: typeof found === 'string' ? found : 'ok',
      // visible: die Person darf die Seite im Wiki öffnen (title kann dann trotzdem null sein: Seite ohne Titel)
      refs: refs.map(ref => { const p = typeof found === 'string' ? undefined : found.get(ref); return { ref, url: `${WIKI!.origin}/p/${ref}`, visible: !!p, title: p?.title ?? null, space: p?.space ?? null }; }),
    };
  });
}

// Titel von Seiten aus dem Wiki je Zustimmung und Seite, 5 Minuten im Speicher (auch „nicht sichtbar“), höchstens 5.000 Einträge. Abfrage an <WIKI_API_URL>/api/integrations/pinak/pages
// mit dem Schlüssel der Person; das Wiki antwortet nur mit Seiten, die sie öffnen darf. 401 = Schlüssel gilt nicht mehr (getrennt oder neu verbunden): Pinak vergisst ihn
type Page = { title: string | null; space: string | null };
const titles = (() => {
  const TTL = 5 * 60_000, MAX = 5000, cache = new Map<string, { exp: number; page: Page | null }>();
  const forget = (grant: string) => { for (const k of cache.keys()) if (k.startsWith(grant + ':')) cache.delete(k); };
  const get = async (grant: string, sealed: string, refs: string[], req: FastifyRequest): Promise<Map<string, Page> | 'notConnected' | 'unavailable'> => {
    const now = Date.now(), out = new Map<string, Page>(), missing: string[] = [];
    for (const ref of refs) { const c = cache.get(`${grant}:${ref}`); if (c && c.exp > now) { if (c.page) out.set(ref, c.page); } else missing.push(ref); }
    if (!missing.length) return out;
    let key: string; try { key = unseal(sealed); } catch { return 'notConnected'; }
    let res: Response;
    try {
      res = await fetch(`${WIKI!.api}/api/integrations/pinak/pages`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ pages: missing.slice(0, 100) }) });
    } catch (e) { req.log.warn({ err: (e as Error).message }, 'Wiki für Titel von Seiten nicht erreichbar'); return 'unavailable'; }
    if (res.status === 401) { await pool.query('UPDATE app_grants SET back_key=NULL WHERE id=$1 AND back_key=$2', [grant, sealed]); forget(grant); return 'notConnected'; }
    const raw = res.ok ? await res.json().catch(() => null) : null, body = raw && typeof raw === 'object' && 'data' in raw ? raw.data : raw; // das Wiki verpackt Antworten in { data }
    const pages = z.object({ pages: z.array(z.object({ id: z.string(), title: z.string().max(500).nullish(), space: z.string().max(500).nullish() })) }).safeParse(body);
    if (!pages.success) { req.log.warn({ status: res.status }, 'Wiki: unerwartete Antwort auf Titel von Seiten'); return 'unavailable'; }
    const got = new Map(pages.data.pages.map(p => [p.id, { title: p.title || null, space: p.space ?? null }]));
    for (const ref of missing.slice(0, 100)) {
      const page = got.get(ref) ?? null; if (page) out.set(ref, page);
      cache.delete(`${grant}:${ref}`); cache.set(`${grant}:${ref}`, { exp: now + TTL, page });
    }
    while (cache.size > MAX) cache.delete(cache.keys().next().value!);
    return out;
  };
  return { get, forget };
})();
