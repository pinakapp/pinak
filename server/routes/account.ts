// Mein Konto: API-Schlüssel, Avatar, Version, Absturzmeldungen der Oberfläche, /api/me, Abmelden, Standard-Board.
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { version as APP_VERSION } from '../../package.json';
import { pool, db } from '../db';
import { users, sessions } from '../schema';
import { err } from '../texts';
import { app } from '../app';
import { KEY_REVOKED_DAYS, REVALIDATE_MS, KEY_CHECK_MS, KEY_GRACE_MS, hash, FEEDS, UPLOAD_LIMITS, IMPORT_MAX, TRASH_DAYS, HISTORY_DAYS, NOTIFY, PUSH, VAPID_PUBLIC, REPORTS, SID, BASE, SECURE, API_V1, DEFAULT_LANG, WIKI } from '../config';
import { getConfig } from './auth';
import { uuid, projectCtx, pid, ok, can, lockFor, inTx } from '../core';
import { timeViews } from './time';
import { isLang } from '../lang';

// ---------- API-Schlüssel verwalten (nur mit Sitzung, nie mit einem Schlüssel) ----------
const MAX_KEYS = 20;
app.get('/api/keys', async req => {
  // ungültig seit = LEAST(revoked_at, expires_at) (LEAST übergeht NULL); gültige haben dort NULL oder ein Datum in der Zukunft
  const keys = (await pool.query(`SELECT k.id, k.name, k.prefix, k.project_id "projectId", p.name "projectName", k.can_delete "canDelete", k.expires_at "expiresAt", k.revoked_at "revokedAt", k.last_used_at "lastUsedAt", k.created_at "createdAt",
      CASE WHEN k.revoked_at IS NOT NULL THEN 'revoked' WHEN k.expires_at <= now() THEN 'expired' ELSE 'active' END status,
      CASE WHEN LEAST(k.revoked_at, k.expires_at) <= now() THEN LEAST(k.revoked_at, k.expires_at) + make_interval(days => $2::int) END "hideAt"
    FROM api_keys k JOIN projects p ON p.id=k.project_id
    WHERE k.user_id=$1 AND (LEAST(k.revoked_at, k.expires_at) IS NULL OR LEAST(k.revoked_at, k.expires_at) + make_interval(days => $2::int) > now()) ORDER BY k.created_at DESC`, [req.uid, KEY_REVOKED_DAYS])).rows;
  const locked = !!(await pool.query('SELECT 1 FROM users WHERE id=$1 AND (group_ok_until IS NULL OR group_ok_until <= now())', [req.uid])).rowCount;
  return { enabled: REVALIDATE_MS > 0, locked, checkMinutes: KEY_CHECK_MS / 60_000, graceMinutes: KEY_GRACE_MS / 60_000, revokedDays: KEY_REVOKED_DAYS, keys };
});
app.post('/api/keys', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
  if (!REVALIDATE_MS) return reply.code(409).send(err('keys-off'));
  const p = z.object({ name: z.string().trim().min(1).max(60), projectId: uuid, canDelete: z.boolean().default(false), days: z.number().int().min(1).max(365).nullable().default(90) }).parse(req.body); // days null = unbegrenzt
  const pc = await projectCtx(p.projectId, req.uid); if (!pc.lead && !pc.inBoard) return reply.code(404).send(err('not-found')); // nur Projekte, in denen die Person etwas sieht
  const key = 'pk_' + randomBytes(32).toString('base64url'); // 43 Zeichen nach dem Präfix; gespeichert wird nur der Hash
  // zählen und anlegen nacheinander (gleichzeitige Anfragen legten sonst mehr als MAX_KEYS an)
  const k = await inTx(async c => {
    await lockFor(c, 'keys', req.uid);
    if ((await c.query("SELECT count(*)::int n FROM api_keys WHERE user_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())", [req.uid])).rows[0].n >= MAX_KEYS) return null;
    return (await c.query(`INSERT INTO api_keys(user_id,name,key_hash,prefix,project_id,can_delete,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+make_interval(days => $7::int)) RETURNING id, name, prefix, project_id "projectId", can_delete "canDelete", expires_at "expiresAt"`,
    [req.uid, p.name, hash(key), key.slice(0, 7), p.projectId, p.canDelete, p.days])).rows[0];
  });
  if (!k) return reply.code(400).send(err('max-keys', { max: MAX_KEYS }));
  return { ...k, key };
});
app.delete('/api/keys/:id', async (req, reply) => {
  const n = (await pool.query('UPDATE api_keys SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL', [pid(req), req.uid])).rowCount;
  return n ? reply.code(204).send() : reply.code(404).send(err('not-found'));
});

// Foto einer Person: nur mit Sitzung (nicht in KEY_ROUTES). Sichtbar für die Person selbst, Projektleiter/Administratoren (sehen beim Aufnehmen ohnehin alle) und wer ein Projekt mit ihr teilt (Board oder Leitung).
app.get('/api/users/:id/avatar', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const r = (await pool.query(`SELECT a.mime, a.data, u.avatar_sha sha FROM user_avatars a JOIN users u ON u.id=a.user_id WHERE a.user_id=$1 AND (
      a.user_id=$2 OR EXISTS (SELECT 1 FROM users v WHERE v.id=$2 AND (v.can_lead OR v.is_admin))
      OR EXISTS (SELECT 1 FROM project_people x JOIN project_people y ON y.project_id=x.project_id WHERE x.user_id=$1 AND y.user_id=$2))`, [id, req.uid])).rows[0];
  if (!r) return reply.code(404).send(err('not-found'));
  return reply.header('content-type', r.mime).header('cache-control', 'private, max-age=86400').header('etag', `"${r.sha}"`).header('content-security-policy', "default-src 'none'; sandbox").send(r.data);
});

app.get('/api/version', async () => ({ version: APP_VERSION })); // Server-Version (Abgleich mit der Oberfläche im Board-Menü)
// Absturz der Oberfläche (Fehlergrenze in ErrorBoundary.tsx) ins Protokoll schreiben, sonst erfährt niemand davon. Nur mit Sitzung (nicht in KEY_ROUTES),
// gekürzt, Pfad ohne Query (?karte= u. a.), 10 je Minute und IP; die Antwort ist immer 204, auch wenn nichts geschrieben wurde.
app.post('/api/client-errors', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
  const cut = (n: number) => z.string().max(20_000).transform(s => s.slice(0, n));
  const p = z.object({ area: z.enum(['app', 'view', 'card']), message: cut(500), stack: cut(4000).optional(), component: cut(4000).optional(),
    path: cut(300).optional(), version: cut(32).optional() }).parse(req.body);
  req.log.warn({ clientError: { ...p, path: p.path?.split(/[?#]/)[0], uid: req.uid, agent: String(req.headers['user-agent'] ?? '').slice(0, 200) } }, 'Fehler in der Oberfläche');
  return ok(reply);
});
app.get('/api/me', async req => { const u = (await db.query.users.findFirst({ where: eq(users.id, req.uid) }))!; return req.key || req.app ? { id: u.id, name: u.name } : { ...u, calendarFeeds: FEEDS, connectedApps: !!WIKI, uploadLimits: UPLOAD_LIMITS, importMax: IMPORT_MAX, trashDays: TRASH_DAYS, historyDays: HISTORY_DAYS, notifications: NOTIFY, pushKey: PUSH ? VAPID_PUBLIC : null, timeReports: REPORTS, timeViews: REPORTS ? await timeViews(u.id) : null, apiV1: API_V1, lang: isLang(u.lang) ? u.lang : null, defaultLang: DEFAULT_LANG }; }); // Schlüssel und verbundene Apps sehen nur Kennung und Namen
app.post('/api/logout', async (req, reply) => {
  const t = req.cookies[SID];
  const [sess] = t ? await db.select({ idToken: sessions.idToken }).from(sessions).where(eq(sessions.id, hash(t))) : [];
  if (t) await db.delete(sessions).where(eq(sessions.id, hash(t)));
  let url = '/';
  try {
    const config = await getConfig();
    if (config.serverMetadata().end_session_endpoint)
      url = oidc.buildEndSessionUrl(config, { post_logout_redirect_uri: BASE + '/', ...(sess?.idToken ? { id_token_hint: sess.idToken } : {}) }).href;
  } catch { /* IdP ohne End-Session: lokal abmelden */ }
  return reply.clearCookie(SID, { path: '/', secure: SECURE }).send({ url });
});

// ---------- Sprache: null = Browser bzw. DEFAULT_LANGUAGE; gilt auch für Push, Kalender-Abo und Export ----------
app.put('/api/me/lang', async (req, reply) => {
  const { lang } = z.object({ lang: z.string().refine(isLang).nullable() }).parse(req.body);
  await pool.query('UPDATE users SET lang=$2 WHERE id=$1', [req.uid, lang]);
  return ok(reply);
});

// ---------- Standard-Board je Benutzer ----------
app.put('/api/me/default-board', async (req, reply) => {
  const { boardId } = z.object({ boardId: uuid.nullable() }).parse(req.body);
  if (boardId && !(await can(boardId, req, 1))) return reply.code(404).send(err('not-found'));
  await pool.query('UPDATE users SET default_board=$2 WHERE id=$1', [req.uid, boardId]);
  return ok(reply);
});
