// Benachrichtigungen (Inbox, Einstellungen), Push an Geräte und die tägliche Zusammenfassung (sweepDue).
import { createHash } from 'node:crypto';
import * as webpush from 'web-push';
import { z } from 'zod';
import { pool } from '../db';
import { type Plan, plan, inQuiet, hostOk, QUIET_DEFAULT, deviceOf } from '../push';
import { say, err, type ServerTexts } from '../texts';
import { tr, langOfUser } from '../lang';
import { app, bus } from '../app';
import { NOTIFY, PUSH, PUSH_GAP_MS, TIMEZONE, PUSH_DAILY_MAX, PUSH_HOSTS } from '../config';
import { VISIBLE, uuid, ok, inTx, pid } from '../core';
import { type Actor, NOTIFY_KINDS } from '../history';

// Benachrichtigungen: Empfänger erst nach der Antwort melden (dann ist die Transaktion der Änderung abgeschlossen)
app.addHook('onResponse', async req => { const box = (req as Actor).inbox; if (box) for (const u of box) { bus.emit('u:' + u); pushSoon(u); } });

// ---------- Benachrichtigungen lesen ----------
// Nur mit Sitzung (nicht in KEY_ROUTES), nur die eigenen. Beim Lesen erneut nur Karten aus Boards mit Zugriff (nach einem Entzug unsichtbar, dropLeftovers löscht sie);
// in der täglichen Zusammenfassung (card_id NULL) werden Karten ohne Zugriff ausgeblendet.
const NOTE_FROM = (u: string, join = '') => `FROM notifications n ${join} LEFT JOIN cards c ON c.id=n.card_id LEFT JOIN lists l ON l.id=c.list_id LEFT JOIN boards b ON b.id=l.board_id
  WHERE n.user_id=${u} AND (n.card_id IS NULL OR b.id IN ${VISIBLE(u, 1)})`;
if (NOTIFY) {
  app.get('/api/notifications', async req => {
    const p = z.object({ limit: z.coerce.number().int().min(1).max(500).default(30), unread: z.enum(['1']).optional() }).parse(req.query);
    const rows = (await pool.query(`SELECT n.id::text, n.kind, n.data, n.count, n.at, n.read_at IS NOT NULL "read", n.card_id "cardId", n.comment_id "commentId", n.actor_id "actorId",
        CASE WHEN n.actor_id IS NOT NULL OR n.kind IN ('due_digest') THEN u.name ELSE 'Ehemalige Person' END "name", u.color, u.avatar_sha avatar, u.service_project IS NOT NULL service, k.name "keyName",
        c.title, c.deleted_at IS NOT NULL gone, l.name list, b.id "boardId", b.name board
      ${NOTE_FROM('$1', 'LEFT JOIN users u ON u.id=n.actor_id LEFT JOIN api_keys k ON k.id=n.key_id')} ${p.unread ? 'AND n.read_at IS NULL' : ''} ORDER BY n.at DESC, n.id DESC LIMIT ${p.limit + 1}`, [req.uid])).rows;
    // Zusammenfassung: nur Karten aus Boards, die die Person jetzt sieht; ohne Karten keine Zeile
    const vis = rows.some(r => r.kind === 'due_digest') ? new Set((await pool.query(`SELECT id::text FROM boards WHERE id IN ${VISIBLE('$1', 1)}`, [req.uid])).rows.map(r => r.id)) : new Set<string>();
    const items = rows.slice(0, p.limit).flatMap(r => {
      if (r.kind !== 'due_digest') return [r];
      const cards = (r.data.cards ?? []).filter((x: any) => vis.has(x.boardId));
      return cards.length ? [{ ...r, data: { ...r.data, cards } }] : [];
    });
    return { items, more: rows.length > p.limit, unread: await unreadOf(req.uid) };
  });
  // ?seen=1: Pinak ist gerade sichtbar offen (die Oberfläche fragt dann jede Minute), solange gibt es keinen Push. ?ids=1: dazu die Ids der ungelesenen (Mitteilungen auf dem Gerät schließen)
  app.get('/api/notifications/count', async req => {
    const q = req.query as { seen?: string; ids?: string };
    if (PUSH && q.seen === '1' && req.sid) seen.set(req.sid, { uid: req.uid, at: Date.now() });
    const unread = await unreadOf(req.uid);
    return q.ids === '1' ? { unread, ids: (await pool.query(`SELECT n.id::text ${NOTE_FROM('$1')} AND n.read_at IS NULL ORDER BY n.at DESC LIMIT 500`, [req.uid])).rows.map(r => r.id) } : { unread };
  });
  // gelesen: einzelne, alle zu einer Karte (Karte geöffnet) oder alle
  app.post('/api/notifications/read', async (req, reply) => {
    const p = z.object({ ids: z.array(z.string().regex(/^\d{1,18}$/)).max(500).optional(), cardId: uuid.optional(), all: z.literal(true).optional() }).parse(req.body);
    if (p.all) await pool.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL', [req.uid]);
    else if (p.cardId) await pool.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND card_id=$2 AND read_at IS NULL', [req.uid, p.cardId]);
    else if (p.ids?.length) await pool.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND id = ANY($2::bigint[]) AND read_at IS NULL', [req.uid, p.ids]);
    bus.emit('u:' + req.uid); return ok(reply);
  });
  app.delete('/api/notifications/:nid', async (req, reply) => {
    const nid = z.string().regex(/^\d{1,18}$/).parse((req.params as { nid: string }).nid);
    await pool.query('DELETE FROM notifications WHERE id=$1 AND user_id=$2', [nid, req.uid]); bus.emit('u:' + req.uid); return ok(reply);
  });
  // welche Anlässe abgeschaltet sind (keine Zeile = alle an)
  app.get('/api/me/notify-prefs', async req => ({ off: ((await pool.query('SELECT off FROM notify_prefs WHERE user_id=$1', [req.uid])).rows[0]?.off ?? []) as string[] }));
  app.put('/api/me/notify-prefs', async (req, reply) => {
    const { off } = z.object({ off: z.array(z.enum(NOTIFY_KINDS)).max(NOTIFY_KINDS.length) }).parse(req.body);
    await pool.query('INSERT INTO notify_prefs(user_id,off) VALUES($1,$2) ON CONFLICT (user_id) DO UPDATE SET off=EXCLUDED.off', [req.uid, [...new Set(off)]]); return ok(reply);
  });
}
const unreadOf = async (u: string) => (await pool.query(`SELECT count(*)::int n ${NOTE_FROM('$1')} AND n.read_at IS NULL`, [u])).rows[0].n as number;

// ---------- Push-Mitteilungen ----------
// Grundsatz: niemand wird überhäuft. Push nur für Erwähnung, Zuordnung und die Zusammenfassung der Fälligkeiten; kein Push, solange Pinak sichtbar offen ist;
// je Karte eine Mitteilung auf dem Gerät (Neues ersetzt sie still); nach einer Mitteilung mit Ton PUSH_GAP_MINUTES sammeln; höchstens PUSH_DAILY_MAX am Tag; Ruhezeit je Person.
// Abos gehören zu Person und Gerät (nicht zur Sitzung): Abmelden auf dem Gerät, Sperre beim Anmeldedienst (block) und 404/410 des Push-Dienstes entfernen sie.
// Entschieden wird nach dem Commit (onResponse, sweepDue) und jede Minute (Ende des Zeitfensters, Neustart); je Person nie gleichzeitig. Gesendet wird ohne offene Transaktion.
const PUSH_MAX_DEVICES = 10, PUSH_OF: Record<string, string> = { mention: 'mention', member: 'member', due_digest: 'due' }, PUSH_CATS = ['mention', 'member', 'due'] as const;
const PUSH_AGE_MIN = PUSH_GAP_MS / 60_000 + 15; // ältere Meldungen kommen nie mehr als Mitteilung
const seen = new Map<string, { uid: string; at: number }>(), SEEN_MS = 90_000; // sichtbar offene Pinak-Fenster je Sitzung
const presentOf = (uid: string) => { const now = Date.now(); let on = false; for (const [k, v] of seen) { if (now - v.at > SEEN_MS) seen.delete(k); else if (v.uid === uid) on = true; } return on; };
const pushChain = new Map<string, Promise<void>>();
function pushSoon(uid: string) {
  if (!PUSH) return;
  const next = (pushChain.get(uid) ?? Promise.resolve()).then(() => pushUser(uid)).catch(e => app.log.warn(e, 'Push: Entscheidung fehlgeschlagen'))
    .finally(() => { if (pushChain.get(uid) === next) pushChain.delete(uid); });
  pushChain.set(uid, next);
}
type PushMsg = { payload: { t: string; b: string; url: string; tag: string; silent: boolean; n: number; ids: string[] }; urgency: 'high' | 'normal'; topic?: string };
// Inhalt für den Sperrbildschirm: Kartentitel + Satz wie in Pinak, nie Kommentartext oder Beschreibung
function pushMsg(s: NonNullable<Plan['send']>, rows: any[], unread: number, T: ServerTexts): PushMsg {
  const PUSH_TEXT = T.PUSH, L = T.locale, r = rows[rows.length - 1], base = { silent: !s.loud, n: unread, ids: rows.map(x => x.id as string) };
  if (s.what === 'cap') return { payload: { ...base, t: 'Pinak', b: PUSH_TEXT.cap, url: '/', tag: 'cap' }, urgency: 'normal', topic: 'cap' };
  if (s.what === 'summary') return { payload: { ...base, t: 'Pinak', b: say(PUSH_TEXT.summary, { n: rows.length }, L), url: '/', tag: 'summary' }, urgency: 'normal', topic: 'summary' };
  if (r.kind === 'due_digest') {
    const d = r.data ?? {}, b = [d.today ? (d.today === 1 ? PUSH_TEXT.dueToday1 : say(PUSH_TEXT.dueToday, { n: d.today }, L)) : '', d.overdue ? (d.overdue === 1 ? PUSH_TEXT.overdue1 : say(PUSH_TEXT.overdue, { n: d.overdue }, L)) : ''].filter(Boolean).join(' · ');
    return { payload: { ...base, t: PUSH_TEXT.dueTitle, b, url: '/', tag: 'due' }, urgency: 'normal', topic: 'due' };
  }
  const many = r.kind === 'member' && r.count > 1; // mehrere Karten auf einmal zugeordnet: ohne Kartentitel, mit Zahl
  return { payload: { ...base, t: (!many && r.title) || 'Pinak', b: many ? say(PUSH_TEXT.assignedMany, { name: r.name ?? PUSH_TEXT.formerPerson, n: r.count }, L) : say(r.kind === 'mention' ? PUSH_TEXT.mention : PUSH_TEXT.assigned, { name: r.name ?? PUSH_TEXT.formerPerson }), url: `/b/${r.board}?karte=${r.card}`, tag: 'card-' + r.card },
    urgency: 'high', topic: String(r.card).replace(/-/g, '') };
}
async function pushUser(uid: string) {
  if (!(await pool.query('SELECT 1 FROM push_subscriptions WHERE user_id=$1 LIMIT 1', [uid])).rowCount) return; // ohne Gerät nichts zu tun (keine Transaktion, keine Zeile in push_prefs)
  let send: Plan['send'], rows: any[] = [];
  await inTx(async c => {
    await c.query('INSERT INTO push_prefs(user_id) VALUES($1) ON CONFLICT DO NOTHING', [uid]);
    const p = (await c.query(`SELECT off, night, quiet_from, quiet_to, weekend, tz, day::text, sent, capped, loud_at, broke_at, to_char(now() AT TIME ZONE $2, 'YYYY-MM-DD') today,
      (SELECT min(created_at) FROM push_subscriptions WHERE user_id=$1) since FROM push_prefs WHERE user_id=$1 FOR UPDATE`, [uid, TIMEZONE])).rows[0];
    if (!p.since) return; // kein Gerät mit Push
    const kinds = Object.keys(PUSH_OF).filter(k => !p.off.includes(PUSH_OF[k]));
    rows = (await c.query(`SELECT n.id::text, n.kind, n.card_id::text card, n.at, n.data, n.count, c.title, b.id::text board, u.name,
        EXISTS (SELECT 1 FROM notifications o WHERE o.user_id=n.user_id AND o.card_id=n.card_id AND o.push_loud AND o.read_at IS NULL AND o.id<>n.id) "loudOpen"
      ${NOTE_FROM('$1', 'LEFT JOIN users u ON u.id=n.actor_id')} AND (n.card_id IS NULL OR (c.deleted_at IS NULL AND c.archived_at IS NULL)) AND n.push_at IS NULL AND n.read_at IS NULL AND n.kind = ANY($2::text[])
        AND n.at > GREATEST($3::timestamptz, now() - make_interval(mins => $4::int)) ORDER BY n.at, n.id`, [uid, kinds, p.since, PUSH_AGE_MIN])).rows;
    const today = p.day === p.today;
    const pl = plan(rows.map(r => ({ id: r.id, kind: r.kind, at: r.at.getTime(), loudOpen: r.loudOpen })),
      { sent: today ? p.sent : 0, capped: today && p.capped, loudAt: p.loud_at?.getTime() ?? null, brokeAt: p.broke_at?.getTime() ?? null },
      { now: Date.now(), gapMs: PUSH_GAP_MS, max: PUSH_DAILY_MAX, present: presentOf(uid), quiet: inQuiet(new Date(), p.tz ?? TIMEZONE, { night: p.night, from: p.quiet_from, to: p.quiet_to, weekend: p.weekend }) });
    if (pl.why === 'none' || pl.why === 'wait') return;
    await c.query('UPDATE notifications SET push_at=now(), push_loud=$3 WHERE user_id=$1 AND id = ANY($2::bigint[])', [uid, pl.mark, !!pl.send?.loud]);
    const st = pl.state, at = (v: number | null) => v === null ? null : new Date(v);
    await c.query('UPDATE push_prefs SET day=$2::date, sent=$3, capped=$4, loud_at=$5, broke_at=$6 WHERE user_id=$1', [uid, p.today, st.sent, st.capped, at(st.loudAt), at(st.brokeAt)]);
    send = pl.send; if (send) rows = rows.filter(r => send!.ids.includes(r.id));
  });
  if (send) await deliver(uid, pushMsg(send, rows, await unreadOf(uid), tr(await langOfUser(uid)))); // Sprache des Empfängers
}
// an alle Geräte der Person (oder nur eines); true, wenn mindestens eines angenommen hat
async function deliver(uid: string, m: PushMsg, only?: string, retry = true) {
  const subs = (await pool.query(`SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id=$1 ${only ? 'AND id=$2' : ''}`, only ? [uid, only] : [uid])).rows;
  const body = JSON.stringify(m.payload);
  return (await Promise.all(subs.map(s => sendOne(s, body, m, retry)))).some(Boolean);
}
async function sendOne(s: { id: string; endpoint: string; p256dh: string; auth: string }, body: string, m: PushMsg, retry: boolean): Promise<boolean> {
  const host = (() => { try { return new URL(s.endpoint).host; } catch { return '?'; } })(); // ins Protokoll nur den Dienst, nie die ganze Adresse
  if (!hostOk(s.endpoint, PUSH_HOSTS)) { await pool.query('DELETE FROM push_subscriptions WHERE id=$1', [s.id]); app.log.warn({ host }, 'Push-Abo bei einem nicht (mehr) erlaubten Dienst: entfernt'); return false; }
  try {
    await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 86_400, urgency: m.urgency, topic: m.topic, timeout: 5000 });
    await pool.query('UPDATE push_subscriptions SET last_ok_at=now() WHERE id=$1', [s.id]); return true;
  } catch (e) {
    const code = e instanceof webpush.WebPushError ? e.statusCode : 0;
    if (code === 404 || code === 410) { await pool.query('DELETE FROM push_subscriptions WHERE id=$1', [s.id]); app.log.info({ host }, 'Push-Abo vom Dienst nicht mehr gültig: entfernt'); return false; }
    // ein zweiter Versuch bei Überlastung, Störung oder Zeitüberschreitung (bei 429 nach Retry-After, höchstens 60 s)
    if (retry && (code === 429 || code >= 500 || !code)) {
      const ra = Number((e as any).headers?.['retry-after']), wait = Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 5000, 60_000);
      setTimeout(() => void sendOne(s, body, m, false).catch(() => {}), wait).unref(); return false;
    }
    app.log.warn({ host, status: code, reason: e instanceof webpush.WebPushError ? String(e.body ?? '').slice(0, 200) : String((e as Error).message) }, 'Push-Mitteilung nicht zugestellt'); return false;
  }
}
if (PUSH) {
  // Kennung eines Geräts für die Oberfläche („dieses Gerät“), ohne die Adresse selbst herauszugeben
  const tagOf = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);
  const keyStr = (min: number, max: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${min},${max}}={0,2}$`));
  const sub = z.object({ endpoint: z.string().max(2000), keys: z.object({ p256dh: keyStr(40, 200), auth: keyStr(8, 64) }), tz: z.string().max(64).optional() });
  const tzOk = (v?: string) => { if (!v) return null; try { new Intl.DateTimeFormat('de', { timeZone: v }); return v; } catch { return null; } };
  app.get('/api/push', async req => {
    const devs = (await pool.query('SELECT id, endpoint, browser, os, created_at "createdAt", last_ok_at "lastOkAt" FROM push_subscriptions WHERE user_id=$1 ORDER BY created_at, id', [req.uid])).rows;
    const p = (await pool.query('SELECT off, night, quiet_from "from", quiet_to "to", weekend FROM push_prefs WHERE user_id=$1', [req.uid])).rows[0];
    return { devices: devs.map(({ endpoint, ...d }) => ({ ...d, tag: tagOf(endpoint) })), off: p?.off ?? [], quiet: p ? { night: p.night, from: p.from, to: p.to, weekend: p.weekend } : QUIET_DEFAULT,
      gap: PUSH_GAP_MS / 60_000, max: PUSH_DAILY_MAX, maxDevices: PUSH_MAX_DEVICES };
  });
  // Push auf diesem Gerät einschalten (gleiche Adresse = dasselbe Gerät: aktualisieren; gehörte sie jemand anderem, wechselt sie zu dieser Person)
  app.post('/api/push/devices', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const d = sub.parse(req.body);
    if (!hostOk(d.endpoint, PUSH_HOSTS)) return reply.code(400).send(err('push-host'));
    const { browser, os } = deviceOf(req.headers['user-agent']);
    return inTx(async c => {
      await c.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [req.uid]); // Grenze auch bei gleichzeitigen Anfragen
      if ((await c.query('SELECT count(*)::int n FROM push_subscriptions WHERE user_id=$1 AND endpoint<>$2', [req.uid, d.endpoint])).rows[0].n >= PUSH_MAX_DEVICES) return reply.code(409).send(err('push-devices', { max: PUSH_MAX_DEVICES }));
      const r = await c.query(`INSERT INTO push_subscriptions(user_id,endpoint,p256dh,auth,browser,os) VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT (endpoint) DO UPDATE SET p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth, browser=EXCLUDED.browser, os=EXCLUDED.os,
          created_at=CASE WHEN push_subscriptions.user_id=EXCLUDED.user_id THEN push_subscriptions.created_at ELSE now() END, last_ok_at=CASE WHEN push_subscriptions.user_id=EXCLUDED.user_id THEN push_subscriptions.last_ok_at END, user_id=EXCLUDED.user_id
        RETURNING id`, [req.uid, d.endpoint, d.keys.p256dh, d.keys.auth, browser, os]);
      await c.query('INSERT INTO push_prefs(user_id,tz) VALUES($1,$2) ON CONFLICT (user_id) DO UPDATE SET tz=COALESCE(EXCLUDED.tz, push_prefs.tz)', [req.uid, tzOk(d.tz)]);
      return { id: r.rows[0].id as string, tag: tagOf(d.endpoint) };
    });
  });
  app.delete('/api/push/devices/:id', async (req, reply) => { await pool.query('DELETE FROM push_subscriptions WHERE id=$1 AND user_id=$2', [pid(req), req.uid]); return ok(reply); });
  // dieses Gerät austragen (Ausschalten, Abmelden): über die eigene Adresse, die der Browser kennt
  app.post('/api/push/forget', async (req, reply) => {
    const { endpoint } = z.object({ endpoint: z.string().max(2000) }).parse(req.body);
    await pool.query('DELETE FROM push_subscriptions WHERE endpoint=$1 AND user_id=$2', [endpoint, req.uid]); return ok(reply);
  });
  const minute = z.number().int().min(0).max(1439);
  app.put('/api/push/prefs', async (req, reply) => {
    const p = z.object({ off: z.array(z.enum(PUSH_CATS)).max(PUSH_CATS.length), quiet: z.object({ night: z.boolean(), from: minute, to: minute, weekend: z.boolean() }) }).parse(req.body);
    await pool.query(`INSERT INTO push_prefs(user_id,off,night,quiet_from,quiet_to,weekend) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT (user_id) DO UPDATE SET off=EXCLUDED.off, night=EXCLUDED.night, quiet_from=EXCLUDED.quiet_from, quiet_to=EXCLUDED.quiet_to, weekend=EXCLUDED.weekend`,
      [req.uid, [...new Set(p.off)], p.quiet.night, p.quiet.from, p.quiet.to, p.quiet.weekend]);
    return ok(reply);
  });
  // Testmitteilung an ein eigenes Gerät (ohne Bremsen, zählt nicht zur Tagesgrenze)
  app.post('/api/push/devices/:id/test', { config: { rateLimit: { max: 3, timeWindow: '1 minute' } } }, async (req, reply) => {
    const id = pid(req);
    if (!(await pool.query('SELECT 1 FROM push_subscriptions WHERE id=$1 AND user_id=$2', [id, req.uid])).rowCount) return reply.code(404).send(err('not-found'));
    const okSent = await deliver(req.uid, { payload: { t: 'Pinak', b: tr(await langOfUser(req.uid)).PUSH.test, url: '/', tag: 'test', silent: false, n: await unreadOf(req.uid), ids: [] }, urgency: 'high', topic: 'test' }, id, false);
    return okSent ? ok(reply) : reply.code(502).send(err('push-failed'));
  });
  // Pinak ist auf diesem Gerät nicht mehr sichtbar (Fenster verlassen): ab jetzt wieder Push
  app.post('/api/push/away', async (req, reply) => { if (req.sid) seen.delete(req.sid); return ok(reply); });
  // jede Minute: Ende eines Zeitfensters, Neustart, mehrere Instanzen
  setInterval(async () => {
    try {
      const r = await pool.query(`SELECT DISTINCT n.user_id::text u FROM notifications n WHERE n.push_at IS NULL AND n.read_at IS NULL AND n.kind = ANY($2::text[]) AND n.at > now() - make_interval(mins => $1::int)
        AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id=n.user_id)`, [PUSH_AGE_MIN, Object.keys(PUSH_OF)]);
      for (const x of r.rows) pushSoon(x.u);
    } catch (e) { app.log.warn(e, 'Push: Prüfung fehlgeschlagen'); }
  }, 60_000).unref();
}
// Fälligkeiten: einmal am Tag ab 7:00 in TIMEZONE je Person eine Zusammenfassung „heute fällig“ + „seit gestern überfällig“ (jede überfällige Karte also nur einmal),
// nur zugeordnete, offene Karten außerhalb des Papierkorbs; ohne Karten keine Meldung. notify_runs sorgt dafür, dass es je Tag nur einmal läuft (auch bei Neustart oder mehreren Instanzen).
export const sweepDue = async () => {
  try {
    const { d, h } = (await pool.query(`SELECT to_char(now() AT TIME ZONE $1, 'YYYY-MM-DD') d, extract(hour FROM now() AT TIME ZONE $1)::int h`, [TIMEZONE])).rows[0];
    if (h < 7 || !(await pool.query('INSERT INTO notify_runs(day) VALUES($1::date) ON CONFLICT DO NOTHING', [d])).rowCount) return;
    const rows = (await pool.query(`SELECT cm.user_id::text u, c.id, c.title, c.due, b.id::text "boardId", b.name board, l.name list, (c.due AT TIME ZONE $1)::date < $2::date overdue
      FROM card_members cm JOIN cards c ON c.id=cm.card_id JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id
      WHERE c.deleted_at IS NULL AND c.archived_at IS NULL AND l.deleted_at IS NULL AND NOT c.due_done AND (c.due AT TIME ZONE $1)::date BETWEEN $2::date - 1 AND $2::date
        AND c.due >= (($2::date - 1)::timestamp AT TIME ZONE $1) AND c.due < (($2::date + 1)::timestamp AT TIME ZONE $1)
        AND NOT EXISTS (SELECT 1 FROM notify_prefs p WHERE p.user_id=cm.user_id AND 'due' = ANY(p.off)) AND board_level(b.id, cm.user_id) >= 1
      ORDER BY c.due, c.id`, [TIMEZONE, d])).rows;
    const by = new Map<string, any[]>(); for (const r of rows) { const { u, ...x } = r; (by.get(u) ?? by.set(u, []).get(u)!).push(x); }
    for (const [u, cards] of by) {
      await pool.query(`INSERT INTO notifications(user_id,kind,data) VALUES($1,'due_digest',$2::jsonb)`, [u, JSON.stringify({ day: d, today: cards.filter(x => !x.overdue).length, overdue: cards.filter(x => x.overdue).length, cards: cards.slice(0, 100) })]);
      bus.emit('u:' + u); pushSoon(u);
    }
    await pool.query(`DELETE FROM notify_runs WHERE day < $1::date - 30`, [d]);
  } catch (e) { app.log.warn(e, 'Zusammenfassung der Fälligkeiten fehlgeschlagen'); }
};
