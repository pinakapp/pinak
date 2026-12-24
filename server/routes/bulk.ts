// Mehrere Karten auf einmal ändern: Verschieben, Archivieren, Löschen, Zuordnen, Fälligkeit,
// dazu Zurückholen und Wiederherstellen für „Rückgängig“. Ab Bearbeiter, nur mit Sitzung (nicht in KEY_ROUTES: kein MCP, keine v1).
// Alles oder nichts: jede Karte muss in diesem Board liegen und im passenden Zustand sein, sonst ändert sich keine. Eine Transaktion, Karten in fester
// Reihenfolge gesperrt (ORDER BY id, gegen Verklemmen mit den Einzelrouten). Regeln wie bei den Einzelrouten (Endliste über doneRule, Timer enden beim
// Archivieren und Löschen); Verlauf je Karte mit cause 'bulk' (data.bulk = Zahl der Karten), ohne Benachrichtigungen außer der gebündelten Zuordnung (tellAssigned).
import { sql, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { cards } from '../schema';
import { err, type Code } from '../texts';
import { app, notify } from '../app';
import { pid, can, uuid, boardOfList, canUser, isService, renumber, type Tx } from '../core';
import { logCard, tellAssigned } from '../history';
import { doneRule } from './cards';

export const BULK_MAX = 200; // Mehrfachauswahl F5 (Oberfläche: selection.ts)
const ids = z.array(uuid).min(1).max(BULK_MAX).transform(a => [...new Set(a)]);
const BODY = z.discriminatedUnion('action', [
  z.object({ action: z.literal('move'), ids, list: uuid }),
  z.object({ action: z.literal('archive'), ids }),
  z.object({ action: z.literal('delete'), ids }),
  z.object({ action: z.literal('unarchive'), ids }),
  z.object({ action: z.literal('restore'), ids }),
  z.object({ action: z.literal('member'), ids, user: uuid, on: z.boolean() }),
  z.object({ action: z.literal('due'), ids, due: z.string().datetime({ offset: true }).nullable() }),
]);
type Row = { id: string; list_id: string; list: string; board: string; gone: boolean; del: boolean; arch: boolean; due: Date | null; due_done: boolean };
type Ls = { id: string; name: string; done: boolean }[];
const arr = (xs: string[]) => `{${xs.join(',')}}`;
const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
const fail = (status: number, code: Code) => ({ status, body: err(code) });

app.post('/api/boards/:id/cards/bulk', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
  const b = pid(req);
  if (!(await can(b, req, 2))) return reply.code(404).send(err('not-found'));
  const p = BODY.parse(req.body);
  if (p.action === 'move' && (await boardOfList(p.list)) !== b) return reply.code(400).send(err('list-other-board'));
  if (p.action === 'member' && p.on) {
    if (!(await canUser(b, p.user, 1))) return reply.code(400).send(err('not-member'));
    if (await isService(p.user)) return reply.code(400).send(err('service-not-assignable'));
  }
  const r = await db.transaction(async tx => {
    // Board-Reihenfolge (Liste, dann Position) für das Verschieben und die erste Karte der Benachrichtigung; gesperrt in fester Reihenfolge
    const locked = (await tx.execute(sql`SELECT c.id FROM cards c WHERE c.id = ANY(${arr(p.ids)}::uuid[]) ORDER BY c.id FOR UPDATE OF c`)).rows;
    const rows = (await tx.execute(sql`SELECT c.id, c.list_id, l.name list, l.board_id board, l.deleted_at IS NOT NULL gone, c.deleted_at IS NOT NULL del, c.archived_at IS NOT NULL arch, c.due, c.due_done
      FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id = ANY(${arr(p.ids)}::uuid[]) ORDER BY l.pos, l.id, c.pos, c.id`)).rows as Row[];
    if (locked.length !== p.ids.length || rows.length !== p.ids.length || rows.some(x => x.board !== b)) return fail(400, 'bulk-cards');
    const ok = p.action === 'restore' ? rows.every(x => x.del) : p.action === 'unarchive' ? rows.every(x => x.arch && !x.del) : rows.every(x => !x.del && !x.arch);
    if (!ok) return fail(409, 'bulk-changed');
    const n = rows.length, ev = (kind: string, data: Record<string, unknown> = {}) => ({ kind, data: { ...data, bulk: n }, cause: 'bulk' as const });
    const lists = async () => (await tx.execute(sql`SELECT id, name, done FROM lists WHERE board_id=${b} AND deleted_at IS NULL ORDER BY pos, id`)).rows as Ls;
    switch (p.action) {
      case 'move': {
        const to = (await lists()).find(l => l.id === p.list)!;
        let pos = Number(((await tx.execute(sql`SELECT max(pos) m FROM cards WHERE list_id=${p.list} AND deleted_at IS NULL AND id <> ALL(${arr(p.ids)}::uuid[])`)).rows[0] as any)?.m ?? 0);
        for (const x of rows) {
          pos += 1024;
          const rule = await doneRule(tx, b, x.id, { listId: p.list });
          await tx.update(cards).set({ ...rule, listId: p.list, pos }).where(eq(cards.id, x.id));
          if (x.list_id !== p.list) await logCard(tx, req, x.id, ev('move', { from: { id: x.list_id, name: x.list }, to: { id: to.id, name: to.name } }));
          if (rule.dueDone !== undefined && rule.dueDone !== x.due_done) await logCard(tx, req, x.id, { kind: 'done', data: { from: x.due_done, to: rule.dueDone }, cause: 'endlist' });
        }
        return { n, list: p.list };
      }
      case 'archive':
        await tx.execute(sql`UPDATE cards SET archived_at=now(), archived_by=${req.uid}, archived_batch=NULL, archived_auto=false WHERE id = ANY(${arr(p.ids)}::uuid[])`);
        await endTimers(tx, p.ids);
        for (const x of rows) await logCard(tx, req, x.id, ev('archived', { list: x.list }));
        return { n };
      case 'delete':
        await tx.execute(sql`UPDATE cards SET deleted_at=now(), deleted_by=${req.uid} WHERE id = ANY(${arr(p.ids)}::uuid[])`);
        await endTimers(tx, p.ids);
        for (const x of rows) await logCard(tx, req, x.id, ev('deleted'));
        return { n };
      // „Rückgängig“ direkt danach: Liste und Position sind unverändert (Archivieren und Löschen ändern sie nicht). Ist die Liste inzwischen gelöscht,
      // oben in die erste Liste, mit Endlisten passt das Häkchen dann zur Zielliste (wie bei den Einzelrouten)
      case 'unarchive': case 'restore': {
        const gone = rows.filter(x => x.gone), ls = gone.length ? await lists() : [];
        if (gone.length && !ls.length) return fail(409, 'no-list');
        if (gone.length) {
          const first = ls[0], endl = ls.some(l => l.done);
          let pos = Number(((await tx.execute(sql`SELECT min(pos) m FROM cards WHERE list_id=${first.id} AND deleted_at IS NULL`)).rows[0] as any)?.m ?? 1024) - 1024 * gone.length;
          for (const x of gone) {
            const set: Record<string, unknown> = { listId: first.id, pos }; pos += 1024;
            if (endl && first.done !== x.due_done) Object.assign(set, { dueDone: first.done, doneAt: first.done ? new Date() : null, doneFrom: null });
            await tx.update(cards).set(set).where(eq(cards.id, x.id));
          }
        }
        await tx.execute(p.action === 'restore' ? sql`UPDATE cards SET deleted_at=NULL, deleted_by=NULL, returned_at=CASE WHEN archived_at IS NULL THEN now() ELSE returned_at END WHERE id = ANY(${arr(p.ids)}::uuid[])`
          : sql`UPDATE cards SET archived_at=NULL, archived_by=NULL, archived_batch=NULL, archived_auto=false, returned_at=now() WHERE id = ANY(${arr(p.ids)}::uuid[])`);
        for (const l of new Set(gone.map(x => x.list_id))) await tx.execute(sql`DELETE FROM lists WHERE id=${l} AND deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cards WHERE list_id=${l})`);
        for (const x of rows) {
          const moved = x.gone, list = moved ? ls[0].name : x.list;
          await logCard(tx, req, x.id, ev(p.action === 'restore' ? 'restored' : 'unarchived', { list, moved, ...(p.action === 'restore' && x.arch ? { archive: true } : {}) }));
          if (moved && ls.some(l => l.done) && ls[0].done !== x.due_done) await logCard(tx, req, x.id, { kind: 'done', data: { from: x.due_done, to: ls[0].done }, cause: 'endlist' });
        }
        return { n };
      }
      case 'member': {
        const changed = (p.on
          ? await tx.execute(sql`INSERT INTO card_members(card_id,user_id) SELECT x, ${p.user}::uuid FROM unnest(${arr(p.ids)}::uuid[]) x ON CONFLICT DO NOTHING RETURNING card_id`)
          : await tx.execute(sql`DELETE FROM card_members WHERE user_id=${p.user} AND card_id = ANY(${arr(p.ids)}::uuid[]) RETURNING card_id`)).rows.map((x: any) => x.card_id as string);
        if (!changed.length) return { n: 0 };
        const name = ((await tx.execute(sql`SELECT name FROM users WHERE id=${p.user}`)).rows[0] as any)?.name ?? '', set = new Set(changed);
        const order = rows.filter(x => set.has(x.id)).map(x => x.id); // Board-Reihenfolge
        for (const id of order) await logCard(tx, req, id, ev('member', { id: p.user, name, from: !p.on, to: p.on }));
        await tellAssigned(tx, req, order, p.user, p.on);
        return { n: order.length };
      }
      case 'due': {
        const due = p.due ? new Date(p.due) : null, change = rows.filter(x => iso(x.due) !== iso(due));
        if (!change.length) return { n: 0 };
        await tx.execute(sql`UPDATE cards SET due=${due} WHERE id = ANY(${arr(change.map(x => x.id))}::uuid[])`);
        for (const x of change) await logCard(tx, req, x.id, ev('due', { from: iso(x.due), to: iso(due) }));
        return { n: change.length };
      }
    }
  });
  if ('status' in r) return reply.code(r.status).send(r.body);
  if ('list' in r && r.list) await renumber('cards', 'list_id', r.list);
  if (r.n) notify(b);
  return { n: r.n };
});
const endTimers = (tx: Tx, ids: string[]) => tx.execute(sql`UPDATE time_entries SET ended_at=now() WHERE card_id = ANY(${arr(ids)}::uuid[]) AND ended_at IS NULL`);
