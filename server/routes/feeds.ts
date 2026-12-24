// Kalender-Abo (CALENDAR_FEEDS): Abos verwalten und die geheime Adresse /kalender/<token>.ics ausliefern.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { pool } from '../db';
import { agentName, type IcsEvent, type IcsHint, calendar } from '../ics';
import { err, say } from '../texts';
import { tr } from '../lang';
import { app, bus } from '../app';
import { BASE, hash, FEEDS, REVOKED_DAYS, REVALIDATE_MS, KEY_CHECK_MS, TIMEZONE, NOTIFY } from '../config';
import { checkPersonWait } from './auth';
import { uuid, projectCtx, pid, VISIBLE, can, lockFor, inTx } from '../core';

// ---------- Kalender-Abo verwalten (nur mit Sitzung, nie mit einem Schlüssel) ----------
// Ein Abo ist eine geheime Adresse (/kalender/ck_….ics) für Kalender-Apps: Fälligkeiten der Karten, die die Person sieht (bei jedem Abruf neu geprüft).
// Wer die Adresse kennt, sieht die Termine; deshalb nur der Hash in der Datenbank, die Adresse wird nur beim Anlegen angezeigt. Ohne REVALIDATE_MINUTES aus (Gruppenprüfung wie bei Schlüsseln).
const MAX_FEEDS = 10;
const feedUrl = (token: string) => `${BASE}/kalender/${token}.ics`;
const newFeedToken = () => { const t = 'ck_' + randomBytes(32).toString('base64url'); return { token: t, hash: hash(t), prefix: t.slice(0, 7) }; };
// Umfang: alle Projekte, ein Projekt (projectId) oder ein Board (boardId; boardName fehlt, wenn das Board gelöscht ist). allDay = ganztägige Termine
const FEED_ROWS = `SELECT f.id, f.name, f.prefix, f.project_id "projectId", p.name "projectName", f.board_id "boardId", b.name "boardName", f.all_day "allDay", f.only_mine "onlyMine", f.expires_at "expiresAt", f.revoked_at "revokedAt", f.last_used_at "lastUsedAt", f.last_agent agent, f.created_at "createdAt",
    CASE WHEN f.revoked_at IS NOT NULL THEN 'revoked' WHEN f.expires_at <= now() THEN 'expired' ELSE 'active' END status,
    COALESCE(f.revoked_at, f.expires_at) + make_interval(days => $2::int) "emptyUntil"
  FROM calendar_feeds f LEFT JOIN projects p ON p.id=f.project_id LEFT JOIN boards b ON b.id=f.board_id`;
const feedOut = ({ agent, ...f }: any) => ({ ...f, lastAgent: agentName(agent), emptyUntil: f.status === 'active' ? null : f.emptyUntil });
if (FEEDS) {
app.get('/api/calendar-feeds', async req => {
  const feeds = (await pool.query(`${FEED_ROWS} WHERE f.user_id=$1 ORDER BY f.created_at DESC`, [req.uid, REVOKED_DAYS])).rows.map(feedOut);
  const locked = !!(await pool.query('SELECT 1 FROM users WHERE id=$1 AND (group_ok_until IS NULL OR group_ok_until <= now())', [req.uid])).rowCount;
  return { enabled: REVALIDATE_MS > 0, locked, revokedDays: REVOKED_DAYS, feeds };
});
app.post('/api/calendar-feeds', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
  if (!REVALIDATE_MS) return reply.code(409).send(err('feeds-off'));
  const p = z.object({ name: z.string().trim().min(1).max(60), projectId: uuid.nullable().default(null), boardId: uuid.nullable().default(null), onlyMine: z.boolean().default(true), allDay: z.boolean().default(false),
    months: z.union([z.literal(3), z.literal(6), z.literal(12)]).nullable().default(12) }).parse(req.body); // months null = unbegrenzt
  if (p.boardId) { if (!(await can(p.boardId, req, 1))) return reply.code(404).send(err('not-found')); p.projectId = null; } // ein Board, das die Person sieht (dann ohne Projekt)
  else if (p.projectId) { const pc = await projectCtx(p.projectId, req.uid); if (!pc.lead && !pc.inBoard) return reply.code(404).send(err('not-found')); } // nur Projekte, in denen die Person etwas sieht
  const t = newFeedToken();
  // zählen und anlegen nacheinander
  const f = await inTx(async c => {
    await lockFor(c, 'feeds', req.uid);
    if ((await c.query("SELECT count(*)::int n FROM calendar_feeds WHERE user_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())", [req.uid])).rows[0].n >= MAX_FEEDS) return null;
    return (await c.query(`INSERT INTO calendar_feeds(user_id,name,token_hash,prefix,project_id,board_id,only_mine,all_day,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+make_interval(months => $9::int)) RETURNING id`,
    [req.uid, p.name, t.hash, t.prefix, p.projectId, p.boardId, p.onlyMine, p.allDay, p.months])).rows[0];
  });
  if (!f) return reply.code(400).send(err('max-feeds', { max: MAX_FEEDS }));
  const row = (await pool.query(`${FEED_ROWS} WHERE f.id=$1`, [f.id, REVOKED_DAYS])).rows[0];
  return { ...feedOut(row), url: feedUrl(t.token) };
});
// Neue Adresse: altes Abo sofort widerrufen (liefert dann den leeren Kalender), neues mit denselben Einstellungen und demselben Ablauf
app.post('/api/calendar-feeds/:id/rotate', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
  if (!REVALIDATE_MS) return reply.code(409).send(err('feeds-off'));
  const id = pid(req), t = newFeedToken();
  // eine Anweisung: Widerruf und neues Abo gemeinsam oder gar nicht
  const nid = (await pool.query(`WITH old AS (UPDATE calendar_feeds SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()) RETURNING *)
    INSERT INTO calendar_feeds(user_id,name,token_hash,prefix,project_id,board_id,only_mine,all_day,expires_at) SELECT user_id, name, $3, $4, project_id, board_id, only_mine, all_day, expires_at FROM old RETURNING id`, [id, req.uid, t.hash, t.prefix])).rows[0]?.id as string | undefined;
  if (!nid) return reply.code(404).send(err('not-found'));
  const row = (await pool.query(`${FEED_ROWS} WHERE f.id=$1`, [nid, REVOKED_DAYS])).rows[0];
  return { ...feedOut(row), url: feedUrl(t.token) };
});
// Termine zur Uhrzeit oder ganztägig: ohne neue Adresse umstellen, gilt ab dem nächsten Abruf
app.patch('/api/calendar-feeds/:id', async (req, reply) => {
  const { allDay } = z.object({ allDay: z.boolean() }).parse(req.body);
  const id = (await pool.query('UPDATE calendar_feeds SET all_day=$3 WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()) RETURNING id', [pid(req), req.uid, allDay])).rows[0]?.id;
  if (!id) return reply.code(404).send(err('not-found'));
  return feedOut((await pool.query(`${FEED_ROWS} WHERE f.id=$1`, [id, REVOKED_DAYS])).rows[0]);
});
app.delete('/api/calendar-feeds/:id', async (req, reply) => {
  const n = (await pool.query('UPDATE calendar_feeds SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL', [pid(req), req.uid])).rowCount;
  return n ? reply.code(204).send() : reply.code(404).send(err('not-found'));
});
}
// ---------- Kalender-Abo abrufen (öffentlich: das Geheimnis steckt in der Adresse, Kalender-Apps können sich nicht anmelden) ----------
// Liegt außerhalb von /api: der onRequest-Hook prüft hier nichts, die Route prüft selbst (wie /mcp). Zählt ins Limit je IP, dazu höchstens FEED_PER_HOUR Abrufe je Abo.
// Unbekannt, gesperrt oder nach der Frist: 404 ohne Unterschied. Widerrufen/abgelaufen innerhalb von CALENDAR_REVOKED_DAYS: leerer Kalender mit einem Hinweis (die Apps löschen dann die alten Termine).
const FEED_PER_HOUR = 60, feedHits = new Map<string, { n: number; until: number }>(), FEED_HOST = new URL(BASE).host;
const FEED_SQL = `SELECT f.id, f.user_id "userId", f.name, f.project_id "projectId", f.board_id "boardId", f.all_day "allDay", f.agents, f.only_mine "onlyMine", f.last_used_at "lastUsedAt", f.last_agent agent,
    CASE WHEN f.revoked_at IS NOT NULL THEN 'revoked' WHEN f.expires_at <= now() THEN 'expired' ELSE 'active' END status,
    COALESCE(f.revoked_at, f.expires_at) + make_interval(days => $2::int) > now() "showEmpty", u.group_ok_until > now() ok, u.group_checked_at "checkedAt", u.lang
  FROM calendar_feeds f JOIN users u ON u.id=f.user_id WHERE f.token_hash=$1`;
// Offene Karten mit Fälligkeit von vor 30 Tagen bis in einem Jahr aus allen Boards, die die Person jetzt sieht (ab Betrachter); höchstens 1.000. Ohne Beschreibung.
const FEED_CARDS = `SELECT c.id, c.title, c.due, b.id "boardId", b.name board, l.name list, p.name project,
    (SELECT string_agg(lb.name, ', ' ORDER BY g.pos NULLS LAST, lb.pos, lb.name) FROM card_labels cl JOIN labels lb ON lb.id=cl.label_id LEFT JOIN label_groups g ON g.id=lb.group_id WHERE cl.card_id=c.id AND lb.name <> '') labels,
    (SELECT string_agg(u.name, ', ' ORDER BY lower(u.name)) FROM card_members cm JOIN users u ON u.id=cm.user_id WHERE cm.card_id=c.id) people,
    (SELECT count(*) FILTER (WHERE i.done) || '/' || count(*) FROM checklists ch JOIN checklist_items i ON i.checklist_id=ch.id WHERE ch.card_id=c.id HAVING count(*) > 0) tasks
  FROM cards c JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id JOIN projects p ON p.id=b.project_id
  WHERE b.id IN ${VISIBLE('$1', 1)} AND ($2::uuid IS NULL OR b.project_id=$2) AND ($4::uuid IS NULL OR b.id=$4) AND NOT c.due_done AND c.deleted_at IS NULL AND c.archived_at IS NULL AND c.due >= now() - interval '30 days' AND c.due < now() + interval '1 year'
    AND (NOT $3 OR EXISTS (SELECT 1 FROM card_members cm WHERE cm.card_id=c.id AND cm.user_id=$1))
  ORDER BY c.due, c.id LIMIT 1000`;
if (FEEDS) app.get('/kalender/:file', async (req, reply) => {
  let FEED = tr().FEED; // vor dem Fund: DEFAULT_LANGUAGE, danach die Sprache der Person, der das Abo gehört
  const gone = () => reply.code(404).header('content-type', 'text/plain; charset=utf-8').send(FEED.notFound);
  const m = /^(ck_[\w-]{43})\.ics$/.exec((req.params as { file: string }).file);
  if (!m) return gone();
  const f = (await pool.query(FEED_SQL, [hash(m[1]), REVOKED_DAYS])).rows[0];
  if (!f || (f.status !== 'active' && !f.showEmpty)) return gone();
  FEED = tr(f.lang).FEED;
  const now = Date.now(), hit = feedHits.get(f.id);
  if (hit && hit.until > now && hit.n >= FEED_PER_HOUR) return reply.code(429).header('retry-after', String(Math.ceil((hit.until - now) / 1000))).header('content-type', 'text/plain; charset=utf-8').send(FEED.tooMany);
  if (!hit || hit.until <= now) feedHits.set(f.id, { n: 1, until: now + 3600e3 }); else hit.n++;
  let events: IcsEvent[] = [], hint: IcsHint | null = null;
  if (f.status !== 'active') {
    const revoked = f.status === 'revoked';
    hint = { uid: `abo-${f.id}@${FEED_HOST}`, day: new Date(), summary: revoked ? FEED.revokedTitle : FEED.expiredTitle,
      description: revoked ? FEED.revoked : FEED.expired };
  } else {
    if (!REVALIDATE_MS) return gone();
    // Gruppenprüfung wie bei API-Schlüsseln: nur eine bestätigte Prüfung verlängert die Frist (fail-closed)
    if (!f.ok || !f.checkedAt || now - f.checkedAt.getTime() > KEY_CHECK_MS) {
      const res = await checkPersonWait(f.userId, req.log);
      if (res === 'blocked' || res === 'unreadable' || (!f.ok && res !== 'ok')) return gone();
    }
    const T = tr(f.lang), hm = new Intl.DateTimeFormat(T.locale, { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    events = (await pool.query(FEED_CARDS, [f.userId, f.projectId, f.onlyMine, f.boardId])).rows.map(c => {
      const link = `${BASE}/b/${c.boardId}?karte=${c.id}`;
      // ganztägig: Tag in TIMEZONE (nicht UTC, sonst rutscht 0:30 Uhr auf den Vortag), Uhrzeit vorn im Titel
      const day = f.allDay ? DAY.format(c.due) : undefined, summary = f.allDay ? say(FEED.allDayTitle, { time: hm.format(c.due), title: c.title }) : c.title;
      const notes = [say(FEED.project, { v: c.project }), say(FEED.board, { v: c.board }), say(FEED.list, { v: c.list }), c.labels && say(FEED.labels, { v: c.labels }), c.people && say(FEED.people, { v: c.people }), c.tasks && say(FEED.tasks, { v: c.tasks })].filter(Boolean).join('\n');
      return { uid: `${c.id}@${FEED_HOST}`, start: c.due, minutes: 15, day, summary, location: `${c.board} · ${c.list}`, description: `${notes}\n\n${say(FEED.open, { link })}`, url: link };
    });
  }
  const agent = String(req.headers['user-agent'] ?? '').slice(0, 300) || null;
  if (!f.lastUsedAt || now - f.lastUsedAt.getTime() > 60_000 || agent !== f.agent) pool.query('UPDATE calendar_feeds SET last_used_at=now(), last_agent=$2 WHERE id=$1', [f.id, agent]).catch(() => {});
  if (f.status === 'active') void newApp(f, agent).catch(e => req.log.warn(e, 'Hinweis zum Kalender-Abo nicht gespeichert'));
  const body = calendar(say(FEED.name, { name: f.name }), events, hint);
  const etag = `"${hash(body.replace(/^DTSTAMP:.*\r\n/gm, '')).slice(0, 32)}"`; // ohne Zeitstempel des Abrufs: unverändert = 304
  reply.header('etag', etag).header('cache-control', 'private, no-cache').header('x-robots-tag', 'noindex');
  if (req.headers['if-none-match'] === etag) return reply.code(304).send();
  return reply.header('content-type', 'text/calendar; charset=utf-8').header('content-disposition', 'inline; filename="pinak.ics"').send(body);
});
// Hinweis bei neuem Abrufer (E): ruft eine App das Abo zum ersten Mal ab, bekommt die Person eine Benachrichtigung (nur Inbox, kein Push), beim allerersten Abruf als Bestätigung.
// Apps nach agentName (aus dem User-Agent, lässt sich fälschen: nur ein Hinweis); früher abgerufene Abos übernehmen die zuletzt gesehene App still. Höchstens 20 je Abo (sonst nichts mehr melden).
// Das Update vergleicht die alte Liste: zwei Abrufe zugleich melden nur einmal.
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }); // JJJJ-MM-TT in TIMEZONE
const MAX_APPS = 20;
async function newApp(f: { id: string; userId: string; name: string; agents: string[]; agent: string | null }, agent: string | null) {
  const name = agentName(agent) ?? '?', had = f.agents ?? [], known = had.length ? had : f.agent ? [agentName(f.agent) ?? '?'] : [];
  if (known.includes(name)) { if (!had.length && known.length) await pool.query("UPDATE calendar_feeds SET agents=$2 WHERE id=$1 AND agents='{}'", [f.id, known]); return; }
  if (known.length >= MAX_APPS) return;
  if (!(await pool.query('UPDATE calendar_feeds SET agents=$2 WHERE id=$1 AND agents=$3 RETURNING id', [f.id, [...known, name], had])).rowCount || !NOTIFY) return;
  await pool.query(`INSERT INTO notifications(user_id,kind,data) VALUES($1,'feed_client',$2::jsonb)`, [f.userId, JSON.stringify({ feed: f.name, feedId: f.id, app: name, first: !known.length })]);
  bus.emit('u:' + f.userId);
}
// Kalender-Abos nach der Frist für den leeren Kalender ganz entfernen (danach antwortet die Adresse wie eine unbekannte); Zähler der Abrufe aufräumen
export const sweepFeeds = async () => {
  try { await pool.query('DELETE FROM calendar_feeds WHERE COALESCE(revoked_at, expires_at) + make_interval(days => $1::int) <= now()', [REVOKED_DAYS]); } catch (e) { app.log.warn(e, 'Aufräumen der Kalender-Abos fehlgeschlagen'); }
  const now = Date.now(); for (const [k, v] of feedHits) if (v.until <= now) feedHits.delete(k);
};
