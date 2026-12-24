// Zeiterfassung (Timer, Einträge) und Zeitauswertung (TIME_REPORTS).
import { sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { db, pool } from '../db';
import { err, type Code } from '../texts';
import { app, notify } from '../app';
import { REPORTS } from '../config';
import { pid, guard, Q, ok, timeOn, iso, uuid, can, canUser, ARCHIVED, VISIBLE } from '../core';

// ---------- Zeiterfassung (ein laufender Timer pro Benutzer) ----------
// Je Projekt abschaltbar (projects.time_tracking): dann kein Starten, Nachtragen, Ändern, Löschen (409); Stoppen geht immer. Boards ohne Projekt: an
const TIME_OFF = err('time-off');
app.post('/api/cards/:id/timer/start', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id); if (!b) return;
  // Beenden und Starten in einer Transaktion, je Person nacheinander (Zeile der Person gesperrt): ein Doppelklick oder zwei Geräte gleichzeitig verletzen sonst den Index „ein laufender Timer je Person“ (500)
  // Die Projektzeile wird geteilt gesperrt: ein gleichzeitiges Ausschalten (sperrt sie exklusiv und beendet alle Timer) wartet bzw. wird abgewartet
  const stopped = await db.transaction(async tx => {
    const on = (await tx.execute(sql`SELECT time_tracking t FROM projects WHERE id=(SELECT project_id FROM boards WHERE id=${b}) FOR SHARE`)).rows[0] as { t: boolean } | undefined; // Board ohne Projekt: keine Zeile = an
    if (on && !on.t) return null;
    await tx.execute(sql`SELECT 1 FROM users WHERE id=${req.uid} FOR UPDATE`);
    const r = (await tx.execute(sql`UPDATE time_entries SET ended_at=now() WHERE user_id=${req.uid} AND ended_at IS NULL RETURNING card_id`)).rows as { card_id: string }[];
    await tx.execute(sql`INSERT INTO time_entries(card_id,user_id) VALUES(${id},${req.uid})`);
    return r;
  });
  if (!stopped) return reply.code(409).send(TIME_OFF);
  for (const r of stopped) { const ob = (await pool.query(Q.card, [r.card_id])).rows[0]?.b; if (ob && ob !== b) notify(ob); }
  notify(b); return ok(reply);
});
// Stoppen auch als Betrachter (eigener Timer, z. B. nach dem Herabstufen während er läuft)
app.post('/api/cards/:id/timer/stop', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 1); if (!b) return;
  // nur melden, wenn wirklich ein Timer lief (sonst lud jede Ansicht des Boards neu, auch auf Zuruf einer Betrachterin)
  if ((await pool.query('UPDATE time_entries SET ended_at=now() WHERE card_id=$1 AND user_id=$2 AND ended_at IS NULL', [id, req.uid])).rowCount) notify(b);
  return ok(reply);
});
// Nachtragen und Korrigieren: Beginn/Ende prüfen (Ende nach Beginn, nicht in der Zukunft, höchstens 24 h, keine Überschneidung mit anderen Einträgen derselben Person)
const MAX_ENTRY_MS = 24 * 3600e3;
// Prüfen und Schreiben unter der Sperre der Person (wie timer/start): zwei gleichzeitige Anfragen (Doppelklick, zwei Geräte) können sonst beide die Prüfung bestehen und sich überschneiden
const withUserLock = async <T>(uid: string, fn: (c: PoolClient) => Promise<T>) => {
  const c = await pool.connect();
  try { await c.query('BEGIN'); await c.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [uid]); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
};
const checkRange = async (c: { query: PoolClient['query'] }, uid: string, start: Date, end: Date, exceptId?: string): Promise<Code | null> => {
  if (!(end > start)) return 'time-end-before-start';
  if (end.getTime() > Date.now() + 60e3) return 'time-future';
  if (start.getFullYear() < 2000) return 'time-invalid';
  if (end.getTime() - start.getTime() > MAX_ENTRY_MS) return 'time-too-long';
  const clash = (await c.query(`SELECT 1 FROM time_entries t JOIN cards c ON c.id=t.card_id WHERE t.user_id=$1 AND ($4::uuid IS NULL OR t.id<>$4) AND t.started_at < $3 AND COALESCE(t.ended_at, 'infinity') > $2 AND c.deleted_at IS NULL LIMIT 1`, [uid, start, end, exceptId ?? null])).rowCount;
  return clash ? 'time-overlap' : null;
};
app.post('/api/cards/:id/time-entries', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id); if (!b) return;
  if (!(await timeOn(b))) return reply.code(409).send(TIME_OFF);
  const p = z.object({ startedAt: iso, endedAt: iso, userId: uuid.optional() }).parse(req.body);
  // für andere nur die Projektleitung (auch zum Wiederherstellen eines gelöschten Eintrags), mit Vermerk „geändert von“; die Person muss im Board sein
  const target = p.userId ?? req.uid, other = target !== req.uid;
  if (other && (!(await can(b, req, 3)) || !(await canUser(b, target, 1)))) return reply.code(403).send(err('time-others-lead-only'));
  const msg = await withUserLock(target, async c => {
    const m = await checkRange(c, target, new Date(p.startedAt), new Date(p.endedAt)); if (m) return m;
    await c.query('INSERT INTO time_entries(card_id,user_id,started_at,ended_at,manual,edited_by,edited_at) VALUES($1,$2,$3,$4,true,$5,CASE WHEN $5::uuid IS NULL THEN NULL ELSE now() END)', [id, target, p.startedAt, p.endedAt, other ? req.uid : null]);
    return null;
  });
  if (msg) return reply.code(msg === 'time-overlap' ? 409 : 400).send(err(msg));
  notify(b); return ok(reply);
});
app.patch('/api/time-entries/:id', async (req, reply) => {
  const id = pid(req);
  const e = (await pool.query('SELECT t.user_id,t.started_at,t.ended_at,l.board_id b,c.archived_at IS NOT NULL arch FROM time_entries t JOIN cards c ON c.id=t.card_id JOIN lists l ON l.id=c.list_id WHERE t.id=$1 AND c.deleted_at IS NULL', [id])).rows[0];
  if (!e || !(await can(e.b, req, 2))) return reply.code(404).send(err('not-found'));
  if (e.arch) return reply.code(409).send(ARCHIVED);
  if (e.user_id !== req.uid && !(await can(e.b, req, 3))) return reply.code(403).send(err('time-own-only'));
  if (!(await timeOn(e.b))) return reply.code(409).send(TIME_OFF);
  const p = z.object({ startedAt: iso.optional(), endedAt: iso.optional() }).refine(v => v.startedAt || v.endedAt, 'nichts zu ändern').parse(req.body);
  const start = new Date(p.startedAt ?? e.started_at);
  // ein laufender Eintrag darf beendet werden (Ende angeben) oder seinen Beginn ändern; solange er läuft, prüft nur der Beginn (nicht in der Zukunft, keine Überschneidung)
  const end = p.endedAt ? new Date(p.endedAt) : e.ended_at ? new Date(e.ended_at) : null;
  // Vermerk „geändert von“, wenn die Projektleitung einen fremden Eintrag ändert; ändert die Person ihn selbst, entfällt er
  const by = e.user_id === req.uid ? null : req.uid;
  const msg = await withUserLock(e.user_id, async c => {
    const m = await checkRange(c, e.user_id, start, end ?? new Date(), id); if (m) return m;
    await c.query('UPDATE time_entries SET started_at=$2, ended_at=$3, edited_by=$4, edited_at=CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END WHERE id=$1', [id, start, end, by]);
    return null;
  });
  if (msg) return reply.code(msg === 'time-overlap' ? 409 : 400).send(err(msg));
  notify(e.b); return ok(reply);
});
app.delete('/api/time-entries/:id', async (req, reply) => {
  const id = pid(req);
  const e = (await pool.query('SELECT t.user_id,l.board_id b,c.archived_at IS NOT NULL arch FROM time_entries t JOIN cards c ON c.id=t.card_id JOIN lists l ON l.id=c.list_id WHERE t.id=$1 AND c.deleted_at IS NULL', [id])).rows[0];
  if (!e || !(await can(e.b, req, 1))) return reply.code(404).send(err('not-found'));
  if (e.arch) return reply.code(409).send(ARCHIVED);
  if (e.user_id !== req.uid && !(await can(e.b, req, 3))) return reply.code(403).send(err('time-own-only'));
  if (!(await timeOn(e.b))) return reply.code(409).send(TIME_OFF);
  await pool.query('DELETE FROM time_entries WHERE id=$1', [id]); notify(e.b); return ok(reply);
});

// ---------- Zeitauswertung ----------
// Meine Zeiten: eigene Einträge in Boards, die die Person gerade sieht; Projektzeiten: alle Einträge eines Projekts, nur für die wirksame Projektleitung.
// Immer nur Projekte mit Zeiterfassung und Karten außerhalb des Papierkorbs; nur mit Sitzung (nicht in KEY_ROUTES).
// Der Server liefert Summen je Tag (bzw. Monat) in der Zeitzone des Geräts, Karte und Person, an den Grenzen geschnitten; Berichte und Pivot baut die Oberfläche (timeReport.ts).
// „Auswertung nach Personen“ aus (projects.report_people): Summen ohne Person, keine Einzeleinträge.
const REPORT_LIMIT = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
const tzOk = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
const reportQ = z.object({ scope: z.enum(['me', 'project']), project: uuid.optional(), from: iso, to: iso, tz: z.string().max(64).refine(tzOk), bucket: z.enum(['day', 'month']).default('day') });
type ReportQ = z.infer<typeof reportQ>;
const TE_FROM = 'FROM time_entries t JOIN cards c ON c.id=t.card_id JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id LEFT JOIN projects p ON p.id=b.project_id';
// Projekte mit Zeiterfassung, die die Person wirksam leitet
const LEAD_PROJECTS = `SELECT p.id, p.name, p.report_people people FROM projects p JOIN project_members pm ON pm.project_id=p.id AND pm.role='lead' JOIN users u ON u.id=pm.user_id AND u.can_lead WHERE pm.user_id=$1 AND p.time_tracking`;
const reportScope = async (req: any, reply: any, q: Pick<ReportQ, 'scope' | 'project' | 'from' | 'to' | 'bucket'>) => {
  const days = (Date.parse(q.to) - Date.parse(q.from)) / 864e5;
  if (!(days > 0) || days > (q.bucket === 'day' ? 400 : 3700)) { reply.code(400).send(err('report-range')); return null; }
  if (q.scope === 'me') return { sql: `t.user_id=$1 AND b.id IN ${VISIBLE('$1', 1)}`, args: [req.uid] as unknown[], people: true };
  const p = q.project && (await pool.query(`${LEAD_PROJECTS} AND p.id=$2`, [req.uid, q.project])).rows[0];
  if (!p) { reply.code(403).send(err('report-lead-only')); return null; }
  return { sql: 'b.project_id=$1', args: [p.id] as unknown[], people: !!p.people };
};
// Was die Person auswerten darf (für /api/me): mine = Bearbeiter in einem Board mit Zeiterfassung oder eigene Zeiten in sichtbaren Boards; projects = geleitete Projekte mit Zeiterfassung
export const timeViews = async (uid: string) => {
  const mine = (await pool.query(`SELECT EXISTS (SELECT 1 FROM boards b JOIN projects p ON p.id=b.project_id WHERE p.time_tracking AND b.id IN ${VISIBLE('$1', 2)})
    OR EXISTS (SELECT 1 ${TE_FROM} WHERE t.user_id=$1 AND p.time_tracking AND c.deleted_at IS NULL AND b.id IN ${VISIBLE('$1', 1)}) ok`, [uid])).rows[0].ok as boolean;
  const projects = (await pool.query(`${LEAD_PROJECTS} ORDER BY lower(p.name), p.id`, [uid])).rows;
  return { mine, projects };
};
if (REPORTS) {
app.get('/api/time/report', REPORT_LIMIT, async (req, reply) => {
  const q = reportQ.parse(req.query), sc = await reportScope(req, reply, q); if (!sc) return;
  const n = sc.args.length, F = `$${n + 1}::timestamptz`, T = `$${n + 2}::timestamptz`, Z = `$${n + 3}::text`, G = `$${n + 4}::text`, step = `('1 '||${G})::interval`;
  const part = `GREATEST(0, extract(epoch from LEAST(k.en, ${T}, (k.g + ${step}) AT TIME ZONE ${Z}) - GREATEST(k.s, ${F}, k.g AT TIME ZONE ${Z})))`;
  const rows = (await pool.query(`WITH e AS (SELECT t.card_id, t.user_id, t.manual, t.started_at s, COALESCE(t.ended_at, now()) en, t.ended_at IS NULL run ${TE_FROM}
      WHERE COALESCE(p.time_tracking, true) AND c.deleted_at IS NULL AND ${sc.sql} AND t.started_at < ${T} AND COALESCE(t.ended_at, now()) > ${F}),
    k AS (SELECT e.*, g FROM e CROSS JOIN LATERAL generate_series(date_trunc(${G}, GREATEST(e.s, ${F}) AT TIME ZONE ${Z}), date_trunc(${G}, LEAST(e.en, ${T}) AT TIME ZONE ${Z}), ${step}) g)
    SELECT to_char(k.g, 'YYYY-MM-DD') d, k.card_id c, ${sc.people ? 'k.user_id' : 'NULL::uuid'} u, round(sum(${part}))::int s, COALESCE(round(sum(${part}) FILTER (WHERE k.manual)), 0)::int m, bool_or(k.run) r
    FROM k GROUP BY 1, 2, 3 HAVING sum(${part}) >= 1 ORDER BY 1 LIMIT 50001`, [...sc.args, q.from, q.to, q.tz, q.bucket])).rows;
  if (rows.length > 50000) return reply.code(400).send(err('report-too-large'));
  const cardIds = [...new Set(rows.map(r => r.c as string))];
  const cards = (await pool.query(`SELECT c.id, c.title, c.due_done done, c.archived_at IS NOT NULL archived, l.name list, l.board_id board, COALESCE((SELECT array_agg(cl.label_id::text) FROM card_labels cl WHERE cl.card_id=c.id), '{}') labels
    FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id = ANY($1::uuid[])`, [cardIds])).rows;
  const boardIds = [...new Set(cards.map(c => c.board as string))];
  const boardRows = (await pool.query('SELECT b.id, b.name, b.icon_bg "iconBg", b.project_id project, p.name "projectName" FROM boards b LEFT JOIN projects p ON p.id=b.project_id WHERE b.id = ANY($1::uuid[]) ORDER BY b.created_at, b.id', [boardIds])).rows;
  // exklusive Label-Gruppen der Boards („Bereich“); gleiche Gruppennamen in mehreren Boards gelten als eine Gruppe
  const groups = (await pool.query('SELECT g.name "group", lb.id, lb.name FROM label_groups g JOIN labels lb ON lb.group_id=g.id WHERE g.exclusive AND g.board_id = ANY($1::uuid[]) ORDER BY g.pos, lb.pos NULLS LAST, lb.name, lb.id', [boardIds])).rows;
  const people = sc.people ? (await pool.query('SELECT id, name, color, avatar_sha avatar FROM users WHERE id = ANY($1::uuid[]) ORDER BY lower(name), id', [[...new Set(rows.map(r => r.u as string))]])).rows : [];
  // Zeit auf Karten im Papierkorb (nicht enthalten, die Oberfläche nennt sie im Hinweis)
  const trashed = (await pool.query(`SELECT COALESCE(round(sum(GREATEST(0, extract(epoch from LEAST(COALESCE(t.ended_at, now()), ${T}) - GREATEST(t.started_at, ${F}))))), 0)::int n ${TE_FROM}
    WHERE COALESCE(p.time_tracking, true) AND c.deleted_at IS NOT NULL AND ${sc.sql} AND t.started_at < ${T} AND COALESCE(t.ended_at, now()) > ${F}`, [...sc.args, q.from, q.to])).rows[0].n;
  return { people: sc.people, facts: rows.map(r => ({ d: r.d, c: r.c, u: r.u, s: r.s, m: r.m, ...(r.r ? { r: true } : {}) })), cards, boards: boardRows, groups, users: people, trashed };
});
// Einzelne Einträge (Aufklappen bis zum Eintrag, Tagesliste, Stundenzettel, CSV „alle Einträge“); nicht bei „Auswertung nach Personen“ aus
app.get('/api/time/entries', REPORT_LIMIT, async (req, reply) => {
  const q = reportQ.extend({ card: uuid.optional() }).parse(req.query), sc = await reportScope(req, reply, q); if (!sc) return;
  if (!sc.people) return reply.code(403).send(err('report-people-off'));
  const n = sc.args.length;
  const rows = (await pool.query(`SELECT t.id, t.card_id "cardId", t.user_id "userId", u.name, t.started_at "startedAt", t.ended_at "endedAt", t.manual, eu.name "editedBy"
    ${TE_FROM} JOIN users u ON u.id=t.user_id LEFT JOIN users eu ON eu.id=t.edited_by
    WHERE COALESCE(p.time_tracking, true) AND c.deleted_at IS NULL AND ${sc.sql} AND t.started_at < $${n + 2}::timestamptz AND COALESCE(t.ended_at, now()) > $${n + 1}::timestamptz AND ($${n + 3}::uuid IS NULL OR t.card_id=$${n + 3})
    ORDER BY t.started_at, t.id LIMIT 20001`, [...sc.args, q.from, q.to, q.card ?? null])).rows;
  if (rows.length > 20000) return reply.code(400).send(err('report-too-large'));
  return rows;
});
} // REPORTS
