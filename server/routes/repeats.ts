// Wiederkehrende Karten: Regel an einer Vorlage einrichten, ändern, beenden; der Lauf sweepRepeats legt die Runden
// als Kopien der Vorlage an (Kern copyInTx in copy.ts, Termine in web/src/recur.ts). Ab Bearbeiter, nur mit Sitzung (nicht in KEY_ROUTES). Runden ohne Benachrichtigung.
import { z } from 'zod';
import { pool } from '../db';
import { err } from '../texts';
import { app, notify } from '../app';
import { TIMEZONE } from '../config';
import { pid, guard, Q, inTx, ok } from '../core';
import { logCard } from '../history';
import { copyInTx } from '../copy';
import { dueOf, nextAfter, upcoming } from '../../web/src/recur';
import { MAX_REPEATS, REPEAT } from '../repeat';

const COLS = `r.rule, r.starts_at "startsAt", r.list_id "listId", r.due_days "dueDays", r.due_time "dueTime", r.when_open "whenOpen", r.ends_at "endsAt", r.max_runs "maxRuns", r.runs, r.next_at "nextAt", r.paused`;

// Regel lesen (ab Betrachter, auch an archivierten Vorlagen): mit den nächsten Terminen und der Zeitzone, in der gerechnet wird
app.get('/api/cards/:id/repeat', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 1); if (!b) return;
  const r = (await pool.query(`SELECT ${COLS} FROM card_repeats r WHERE r.card_id=$1`, [id])).rows[0];
  const next = r?.nextAt && !r.paused ? upcoming(r.rule, r.startsAt, TIMEZONE, r.nextAt, 5, r.endsAt).map(d => d.toISOString()) : [];
  return { repeat: r ? { ...r, upcoming: next } : null, timezone: TIMEZONE };
});

// Einrichten oder ändern (ab Bearbeiter, nicht an archivierten Vorlagen): Liste im selben Board, keine Endliste; höchstens MAX_REPEATS je Board.
// Ein Beginn in der Vergangenheit holt nichts nach. Ändern: schon angelegte Karten bleiben; die Zählung der Runden läuft weiter,
// außer mit restart; bleiben Rhythmus und Beginn gleich, bleibt auch der nächste Termin; ist die Zahl der Runden schon erreicht, endet die Regel (next_at leer).
// Ändern weckt eine ruhende Regel. Der Verlauf nennt die geänderten Teile (parts), ohne alte Werte. Die Regel ist dabei gesperrt (ein gleichzeitiger Lauf überspringt sie).
const sameJson = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') { const ka = Object.keys(a).sort(), kb = Object.keys(b).sort(); return sameJson(ka, kb) && ka.every(k => sameJson((a as any)[k], (b as any)[k])); }
  return a === b;
};
const ms = (d: Date | null) => d?.getTime() ?? null;
app.put('/api/cards/:id/repeat', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id); if (!b) return;
  const p = REPEAT.parse(req.body), { restart } = z.object({ restart: z.boolean().default(false) }).parse(req.body);
  if (!(await pool.query('SELECT 1 FROM lists WHERE id=$1 AND board_id=$2 AND deleted_at IS NULL AND NOT done', [p.listId, b])).rowCount) return reply.code(400).send(err('repeat-list'));
  const start = new Date(p.startsAt), ends = p.endsAt ? new Date(p.endsAt) : null, dueTime = p.dueDays === null ? null : p.dueTime;
  const fresh = nextAfter(p.rule, start, TIMEZONE, new Date(Math.max(Date.now(), start.getTime() - 1)), ends);
  if (!fresh) return reply.code(400).send(err('repeat-no-dates'));
  const r = await inTx(async c => {
    await c.query('SELECT 1 FROM boards WHERE id=$1 FOR NO KEY UPDATE', [b]); // Grenze je Board
    const old = (await c.query('SELECT rule, starts_at, list_id, due_days, due_time, when_open, ends_at, max_runs, runs, next_at, paused FROM card_repeats WHERE card_id=$1 FOR UPDATE', [id])).rows[0];
    if (!old && (await c.query('SELECT count(*)::int n FROM card_repeats r JOIN cards k ON k.id=r.card_id JOIN lists l ON l.id=k.list_id WHERE l.board_id=$1 AND k.deleted_at IS NULL', [b])).rows[0].n >= MAX_REPEATS) return null;
    const rhythm = !!old && sameJson(old.rule, p.rule) && ms(old.starts_at) === start.getTime();
    const runs = old && !restart ? old.runs : 0, done = p.maxRuns !== null && runs >= p.maxRuns;
    // gleicher Rhythmus: der geplante Termin bleibt (auch ein gerade fälliger), sofern er noch vor dem Ende liegt
    const next = done ? null : rhythm && old.next_at && (!ends || old.next_at <= ends) ? old.next_at as Date : fresh;
    const parts = !old ? [] : [
      !sameJson(old.rule, p.rule) && 'rule', ms(old.starts_at) !== start.getTime() && 'start', old.list_id !== p.listId && 'list',
      (old.due_days !== p.dueDays || old.due_time !== dueTime) && 'due', old.when_open !== p.whenOpen && 'whenOpen',
      (ms(old.ends_at) !== ms(ends) || old.max_runs !== p.maxRuns) && 'end', restart && old.runs > 0 && 'restart', old.paused && 'resume',
    ].filter(Boolean);
    await c.query(`INSERT INTO card_repeats(card_id, rule, starts_at, list_id, due_days, due_time, when_open, ends_at, max_runs, next_at, runs, created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT (card_id) DO UPDATE SET rule=EXCLUDED.rule, starts_at=EXCLUDED.starts_at, list_id=EXCLUDED.list_id, due_days=EXCLUDED.due_days, due_time=EXCLUDED.due_time,
        when_open=EXCLUDED.when_open, ends_at=EXCLUDED.ends_at, max_runs=EXCLUDED.max_runs, next_at=EXCLUDED.next_at, runs=EXCLUDED.runs, paused=false`,
      [id, JSON.stringify(p.rule), start, p.listId, p.dueDays, dueTime, p.whenOpen, ends, p.maxRuns, next, runs, req.uid]);
    await logCard(c, req, id, { kind: 'repeat', data: old ? { on: true, changed: true, parts } : { on: true, changed: false } });
    return { next };
  });
  if (!r) return reply.code(400).send(err('repeat-max', { max: MAX_REPEATS }));
  notify(b); return { nextAt: r.next?.toISOString() ?? null };
});

// Beenden (ab Bearbeiter, auch an archivierten Vorlagen): die Vorlage bleibt als normale Karte
app.delete('/api/cards/:id/repeat', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 2, { archived: true }); if (!b) return;
  await inTx(async c => { if ((await c.query('DELETE FROM card_repeats WHERE card_id=$1', [id])).rowCount) await logCard(c, req, id, { kind: 'repeat', data: { on: false } }); });
  notify(b); return ok(reply);
});

// ---------- Lauf (alle 30 Sekunden und beim Start) ----------
// Je fälliger Regel eine Transaktion: Regel gesperrt (SKIP LOCKED), höchstens eine Runde je Termin – war der Server aus, entsteht nur eine Karte, danach gilt der nächste künftige Termin.
// Vorlage archiviert oder im Papierkorb: die Regel ruht (Termine verstreichen ohne Karte). Vorige Runde noch offen und „auslassen“: keine Karte. Ziel: die gewählte Liste,
// sonst die der Vorlage, sonst die erste normale Liste (nie eine Endliste); gibt es keine, verstreicht der Termin.
export async function sweepRepeats() {
  try { for (let i = 0; i < 200 && await runOne(); i++); } catch (e) { app.log.warn(e, 'Wiederkehrende Karten: Lauf fehlgeschlagen'); }
}
async function runOne(): Promise<boolean> {
  const c = await pool.connect();
  let r: any = null, following: Date | null = null;
  try {
    await c.query('BEGIN');
    r = (await c.query(`SELECT r.*, k.title, k.list_id tpl_list, k.archived_at, k.deleted_at, l.board_id FROM card_repeats r JOIN cards k ON k.id=r.card_id JOIN lists l ON l.id=k.list_id
      WHERE r.next_at <= now() AND NOT r.paused ORDER BY r.next_at LIMIT 1 FOR UPDATE OF r SKIP LOCKED`)).rows[0];
    if (!r) { await c.query('COMMIT'); return false; }
    const at: Date = r.next_at;
    following = nextAfter(r.rule, r.starts_at, TIMEZONE, new Date(Math.max(Date.now(), at.getTime())), r.ends_at);
    let made: string | null = null;
    const active = !r.archived_at && !r.deleted_at && (r.max_runs === null || r.runs < r.max_runs);
    const open = r.when_open === 'skip' && r.last_card && (await c.query('SELECT 1 FROM cards WHERE id=$1 AND deleted_at IS NULL AND archived_at IS NULL AND NOT due_done', [r.last_card])).rowCount;
    if (active && !open) {
      await c.query('SELECT 1 FROM boards WHERE id=$1 FOR NO KEY UPDATE', [r.board_id]);
      const ls = (await c.query('SELECT id, name, done FROM lists WHERE board_id=$1 AND deleted_at IS NULL ORDER BY pos, id', [r.board_id])).rows;
      const list = ls.find(l => l.id === r.list_id && !l.done) ?? ls.find(l => l.id === r.tpl_list && !l.done) ?? ls.find(l => !l.done);
      if (list) {
        const due = r.due_days === null ? null : dueOf(at, r.due_days, r.due_time ?? '12:00', TIMEZONE);
        const x = await copyInTx(c, {}, r.card_id, { listId: list.id, title: r.title, position: 'bottom', reopen: true, due,
          parts: { description: true, checklists: true, labels: true, members: true, due: false, attachments: false }, event: { kind: 'repeated', cause: 'auto' } },
          { board_id: r.board_id, name: list.name, done: false, project_id: '' });
        made = x?.id ?? null;
      }
    }
    const runs = r.runs + (made ? 1 : 0), ended = !following || (r.max_runs !== null && runs >= r.max_runs);
    await c.query('UPDATE card_repeats SET next_at=$2, runs=$3, last_card=COALESCE($4, last_card) WHERE card_id=$1', [r.card_id, ended ? null : following, runs, made]);
    await c.query('COMMIT');
    if (made) notify(r.board_id);
    return true;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    app.log.warn(e, 'Wiederkehrende Karte: Runde nicht angelegt');
    if (r) await pool.query('UPDATE card_repeats SET next_at=$2 WHERE card_id=$1', [r.card_id, following]).catch(() => {}); // nicht alle 30 Sekunden erneut versuchen
    return !!r;
  } finally { c.release(); }
}
