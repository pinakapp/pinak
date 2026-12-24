// Verlauf je Karte (logCard, logMany) und Empfänger der Benachrichtigungen (tell, tellComment); läuft in der Transaktion der Änderung.
import { type SQL, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { PoolClient } from 'pg';
import { HISTORY_DAYS, NOTIFY } from './config';
import { type Tx } from './core';

// ---------- Verlauf je Karte ----------
// logCard schreibt einen Eintrag in derselben Transaktion wie die Änderung (ex = Drizzle-Transaktion oder pg-Verbindung mit BEGIN).
// Arten mit alt/neu (data.from/to) und demselben Gegenstand (data.id: Label, Person, Punkt) fasst er zusammen: ändert dieselbe Person (bzw. derselbe Schlüssel)
// dasselbe innerhalb von MERGE_MIN Minuten noch einmal, wird der vorige Eintrag aktualisiert (alter Wert bleibt); kommt dabei der alte Wert heraus, verschwindet er.
// „desc“ (Beschreibung, ohne Inhalt) wird nur zeitlich zusammengefasst. Einträge mit cause (Folge einer Regel) werden nie zusammengefasst.
const PG = new PgDialect(), MERGE_MIN = 15;
const MERGE = new Set(['title', 'desc', 'due', 'done', 'move', 'label', 'member', 'item']);
type Ex = Tx | PoolClient;
type Ev = { kind: string; data?: Record<string, unknown>; cause?: string | null };
const rowsOf = async (ex: Ex, q: SQL): Promise<any[]> => 'execute' in ex ? (await ex.execute(q)).rows : (({ sql: t, params }) => (ex as PoolClient).query(t, params as unknown[]).then(r => r.rows))(PG.sqlToQuery(q));
const valKey = (v: unknown) => JSON.stringify(v && typeof v === 'object' && 'id' in v ? (v as { id: unknown }).id : v ?? null);
export type Actor = { uid?: string; key?: { id: string }; inbox?: Set<string> };
const actor = (req: Actor) => ({ uid: req.uid ?? null, key: req.key?.id ?? null });
export async function logCard(ex: Ex, req: Actor, card: string, e: Ev) {
  await tell(ex, req, card, e); // Benachrichtigungen hängen nicht am Verlauf (CARD_HISTORY_DAYS=0 meldet trotzdem)
  if (!HISTORY_DAYS) return;
  const { uid, key } = actor(req), data = e.data ?? {}, cause = e.cause ?? null, hasTo = 'to' in data;
  if (MERGE.has(e.kind) && !cause) {
    const subj = typeof data.id === 'string' ? data.id : '';
    const prev = (await rowsOf(ex, sql`SELECT id, data FROM card_events WHERE card_id=${card} AND user_id IS NOT DISTINCT FROM ${uid}::uuid AND key_id IS NOT DISTINCT FROM ${key}::uuid
      AND kind=${e.kind} AND cause IS NULL AND COALESCE(data->>'id','')=${subj} AND at > now() - make_interval(mins => ${MERGE_MIN}) ORDER BY at DESC, id DESC LIMIT 1 FOR UPDATE`))[0];
    if (prev) {
      const next = hasTo ? { ...data, from: prev.data.from } : { ...prev.data, ...data };
      if (hasTo && valKey(next.from) === valKey(next.to)) await rowsOf(ex, sql`DELETE FROM card_events WHERE id=${prev.id}`);
      else await rowsOf(ex, sql`UPDATE card_events SET data=${JSON.stringify(next)}::jsonb, at=now() WHERE id=${prev.id}`);
      return;
    }
  }
  if (hasTo && valKey(data.from) === valKey(data.to)) return;
  await rowsOf(ex, sql`INSERT INTO card_events(card_id,user_id,key_id,kind,cause,data) VALUES(${card}, ${uid}::uuid, ${key}::uuid, ${e.kind}, ${cause}, ${JSON.stringify(data)}::jsonb)`);
}
export const nameOf = async (c: PoolClient, uid: string) => ((await c.query('SELECT name FROM users WHERE id=$1', [uid])).rows[0]?.name as string | undefined) ?? '';
// Massenänderung (Liste als Endliste, Liste gelöscht): ein Eintrag je Karte in einer Anweisung, nie zusammengefasst
export const logMany = async (ex: Ex, req: Actor, ids: string[], kind: string, cause: string, data: Record<string, unknown>) => {
  if (!HISTORY_DAYS || !ids.length) return;
  const { uid, key } = actor(req);
  await rowsOf(ex, sql`INSERT INTO card_events(card_id,user_id,key_id,kind,cause,data) SELECT x, ${uid}::uuid, ${key}::uuid, ${kind}, ${cause}, ${JSON.stringify(data)}::jsonb FROM unnest(${`{${ids.join(',')}}`}::uuid[]) x`);
};
// ---------- Benachrichtigungen ----------
// tell bekommt jedes Ereignis von logCard (gleiche Transaktion) und schreibt Meldungen für die Betroffenen: zugeordnete und beobachtende Personen
// (ohne ausdrückliches „nicht beobachten“), nie für die auslösende Person selbst (auch nicht über ihren Schlüssel), nur mit Zugriff aufs Board und eingeschaltetem Anlass.
// Folgen einer Regel (cause, z. B. Endliste) meldet die auslösende Änderung mit; Massenänderungen (logMany) melden nichts.
// Wie im Verlauf: ungelesene Meldung derselben Art vom selben Auslöser innerhalb MERGE_MIN Minuten wird aktualisiert, hin und zurück löscht sie.
// Empfänger werden in req.inbox gesammelt und nach der Antwort per SSE benachrichtigt (erst dann ist die Transaktion abgeschlossen).
const TELL = new Set(['member', 'move', 'done', 'due', 'title', 'deleted', 'restored']), TELL_MERGE = new Set(['move', 'done', 'due', 'title']);
export const NOTIFY_KINDS = ['mention', 'member', 'comment', 'change', 'due'] as const, COMMENT_BUNDLE_MIN = 60;
const inboxOf = (req: Actor, u: string) => { (req.inbox ??= new Set()).add(u); };
const boardOfCardSql = (card: string) => sql`(SELECT l.board_id FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id=${card})`;
const prefOn = (u: SQL, cat: string) => sql`NOT EXISTS (SELECT 1 FROM notify_prefs p WHERE p.user_id=${u} AND ${cat}::text = ANY(p.off))`;
// zugeordnet ∪ beobachtet, ohne „nicht beobachten“, ohne die auslösende Person
const recipients = (card: string, uid: string | null, cat: string) => sql`SELECT r.u FROM (SELECT user_id u FROM card_members WHERE card_id=${card} UNION SELECT user_id FROM card_watchers WHERE card_id=${card} AND watch) r
  WHERE r.u IS DISTINCT FROM ${uid}::uuid AND NOT EXISTS (SELECT 1 FROM card_watchers w WHERE w.card_id=${card} AND w.user_id=r.u AND NOT w.watch)
  AND ${prefOn(sql`r.u`, cat)} AND board_level(${boardOfCardSql(card)}, r.u) >= 1 AND NOT EXISTS (SELECT 1 FROM users sv WHERE sv.id=r.u AND sv.service_project IS NOT NULL)`;
async function tell(ex: Ex, req: Actor, card: string, e: Ev) {
  if (!NOTIFY || !TELL.has(e.kind) || e.cause) return;
  const { uid, key } = actor(req), data: Record<string, any> = e.data ?? {};
  let to: string[];
  if (e.kind === 'member') {
    if (typeof data.id !== 'string' || data.id === uid) return;
    // entfernt: keine Meldung; eine noch ungelesene Zuordnung verschwindet wieder
    if (data.to !== true) { await rowsOf(ex, sql`DELETE FROM notifications WHERE user_id=${data.id}::uuid AND card_id=${card} AND kind='member' AND read_at IS NULL`); inboxOf(req, data.id); return; }
    to = (await rowsOf(ex, sql`SELECT ${data.id}::uuid u WHERE ${prefOn(sql`${data.id}::uuid`, 'member')} AND board_level(${boardOfCardSql(card)}, ${data.id}::uuid) >= 1`)).map(r => r.u);
  } else to = (await rowsOf(ex, recipients(card, uid, 'change'))).map(r => r.u);
  for (const u of to) {
    if (TELL_MERGE.has(e.kind)) {
      const prev = (await rowsOf(ex, sql`SELECT id, data FROM notifications WHERE user_id=${u} AND card_id=${card} AND kind=${e.kind} AND read_at IS NULL
        AND actor_id IS NOT DISTINCT FROM ${uid}::uuid AND key_id IS NOT DISTINCT FROM ${key}::uuid AND at > now() - make_interval(mins => ${MERGE_MIN}) ORDER BY at DESC, id DESC LIMIT 1 FOR UPDATE`))[0];
      if (prev) {
        const next: Record<string, any> = { ...data, from: prev.data.from };
        if (valKey(next.from) === valKey(next.to)) await rowsOf(ex, sql`DELETE FROM notifications WHERE id=${prev.id}`);
        else await rowsOf(ex, sql`UPDATE notifications SET data=${JSON.stringify(next)}::jsonb, at=now() WHERE id=${prev.id}`);
        inboxOf(req, u); continue;
      }
      if ('to' in data && valKey(data.from) === valKey(data.to)) continue;
    }
    await rowsOf(ex, sql`INSERT INTO notifications(user_id,card_id,actor_id,key_id,kind,data) VALUES(${u}, ${card}, ${uid}::uuid, ${key}::uuid, ${e.kind}, ${JSON.stringify(data)}::jsonb)`);
    inboxOf(req, u);
  }
}
// Mehrere Karten auf einmal zugeordnet (Mehrfachauswahl F1): eine Meldung je Person statt einer je Karte („… hat dich 5 Karten zugeordnet“),
// an der ersten Karte (cards in Board-Reihenfolge), count = Zahl der Karten; Push wie eine Zuordnung. Wieder entfernt: ungelesene Zuordnungen zu diesen Karten verschwinden.
export async function tellAssigned(ex: Ex, req: Actor, cards: string[], user: string, on: boolean) {
  const { uid, key } = actor(req);
  if (!NOTIFY || !cards.length || user === uid) return;
  if (!on) { await rowsOf(ex, sql`DELETE FROM notifications WHERE user_id=${user}::uuid AND card_id = ANY(${`{${cards.join(',')}}`}::uuid[]) AND kind='member' AND read_at IS NULL`); inboxOf(req, user); return; }
  const r = await rowsOf(ex, sql`INSERT INTO notifications(user_id,card_id,actor_id,key_id,kind,count,data) SELECT ${user}::uuid, ${cards[0]}::uuid, ${uid}::uuid, ${key}::uuid, 'member', ${cards.length}, ${JSON.stringify({ id: user, cards: cards.length })}::jsonb
    WHERE ${prefOn(sql`${user}::uuid`, 'member')} AND board_level(${boardOfCardSql(cards[0])}, ${user}::uuid) >= 1 RETURNING id`);
  if (r.length) inboxOf(req, user);
}
// Erwähnungen: nur Personen mit Zugriff aufs Board (andere still verworfen), höchstens 20
export const validMentions = async (c: PoolClient, board: string, ids?: string[]) => !ids?.length ? [] as string[]
  : (await c.query('SELECT DISTINCT u::text FROM unnest($2::uuid[]) u WHERE board_level($1, u) >= 1 AND NOT EXISTS (SELECT 1 FROM users sv WHERE sv.id=u AND sv.service_project IS NOT NULL)', [board, ids.slice(0, 20)])).rows.map(r => r.u as string);
// Kommentar: Erwähnte bekommen „erwähnt“ (nie gebündelt); neu geschrieben: wer kommentiert, beobachtet die Karte (ein ausdrückliches Aus bleibt),
// Zugeordnete und Beobachtende (ohne Erwähnte) bekommen „kommentiert“, ungelesene innerhalb COMMENT_BUNDLE_MIN Minuten werden zu einer Zeile gebündelt
export async function tellComment(c: PoolClient, req: Actor, card: string, comment: string, body: string, mentions: string[], isNew: boolean) {
  const { uid, key } = actor(req), excerpt = JSON.stringify({ excerpt: body.slice(0, 300) });
  if (isNew && uid) await c.query('INSERT INTO card_watchers(card_id,user_id,watch) SELECT $1,$2,true WHERE NOT EXISTS (SELECT 1 FROM users WHERE id=$2 AND service_project IS NOT NULL) ON CONFLICT DO NOTHING', [card, uid]); // Dienstkonten beobachten nie
  if (!NOTIFY) return;
  const men = mentions.filter(u => u !== uid);
  if (men.length) {
    const r = await c.query(`INSERT INTO notifications(user_id,card_id,actor_id,key_id,comment_id,kind,data) SELECT u, $2, $3, $4, $5, 'mention', $6::jsonb FROM unnest($1::uuid[]) u
      WHERE NOT EXISTS (SELECT 1 FROM notify_prefs p WHERE p.user_id=u AND 'mention' = ANY(p.off)) RETURNING user_id::text`, [men, card, uid, key, comment, excerpt]);
    for (const x of r.rows) inboxOf(req, x.user_id);
  }
  if (!isNew) return;
  for (const u of (await rowsOf(c, recipients(card, uid, 'comment'))).map(r => r.u as string).filter(u => !men.includes(u))) {
    const up = await c.query(`UPDATE notifications SET count=count+1, actor_id=$3, key_id=$4, comment_id=$5, data=$6::jsonb, at=now()
      WHERE id=(SELECT id FROM notifications WHERE user_id=$1 AND card_id=$2 AND kind='comment' AND read_at IS NULL AND at > now() - make_interval(mins => ${COMMENT_BUNDLE_MIN}) ORDER BY at DESC LIMIT 1 FOR UPDATE)`,
      [u, card, uid, key, comment, excerpt]);
    if (!up.rowCount) await c.query(`INSERT INTO notifications(user_id,card_id,actor_id,key_id,comment_id,kind,data) VALUES($1,$2,$3,$4,$5,'comment',$6::jsonb)`, [u, card, uid, key, comment, excerpt]);
    inboxOf(req, u);
  }
}
