// Karte kopieren: Kern ohne Route, damit ihn später auch die wiederkehrenden Karten nutzen.
// Kommentare, Verlauf, Zeiten, Häkchen und Beobachter kommen nie mit; zugeordnete Personen werden ohne Benachrichtigung übernommen.
import { randomUUID } from 'node:crypto';
import { copyFile, constants } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { pool } from './db';
import { app } from './app';
import { MAX_ATT_PER_CARD, QUOTA, UPLOADS } from './config';
import { claimDisk, gb, renumber, rmFiles, usedBy } from './core';
import { type Actor, logCard } from './history';
import { err } from './texts';
import { remapAtt } from '../web/src/attRef';

export type Parts = { description: boolean; checklists: boolean; labels: boolean; members: boolean; due: boolean; attachments: boolean };
// due: Fälligkeit statt der der Vorlage (wiederkehrende Karten); event: eigener Verlaufseintrag statt „copied“ (ohne Person: cause 'auto')
export type CopyTo = { listId: string; title: string; position: 'below' | 'top' | 'bottom'; parts: Parts; reopen: boolean; due?: Date | null; event?: { kind: string; cause?: string } };
type Target = { board_id: string; name: string; done: boolean; project_id: string };
type File = { id: string; from: string; name: string; mime: string; size: number; path: string; thumb: string | null; onCard: boolean };
type Result = { ok: true; id: string } | { ok: false; status: number; body: Record<string, unknown> };

// Labels in einem anderen Board: gleicher Name in gleichnamiger Gruppe (ohne Groß-/Kleinschreibung), Labels ohne Namen über die Farbe.
// Dieselbe Regel steht in web/src/CopyDialog.tsx (labelKey), damit der Dialog vorher sagt, was entfällt.
export const labelKey = (name: string, color: string, group: string | null) => `${(group ?? '').trim().toLowerCase()}|${name.trim() ? name.trim().toLowerCase() : color.toLowerCase()}`;
const LABELS = 'SELECT l.id, l.name, l.color, g.name grp, l.group_id, COALESCE(g.exclusive, false) excl FROM labels l LEFT JOIN label_groups g ON g.id=l.group_id';
const gone = (): Result => ({ ok: false, status: 404, body: err('not-found') });

export async function copyCard(actor: Actor, src: string, to: CopyTo): Promise<Result> {
  const target = (await pool.query('SELECT l.board_id, l.name, l.done, b.project_id FROM lists l JOIN boards b ON b.id=l.board_id WHERE l.id=$1 AND l.deleted_at IS NULL', [to.listId])).rows[0];
  if (!target) return gone();
  // Anhänge zuerst kopieren (außerhalb der Transaktion: große Dateien dauern länger, als eine Transaktion offen bleiben darf), eingetragen werden sie unter der Sperre des Projekts
  const files: File[] = [];
  if (to.parts.attachments) {
    const atts = (await pool.query(`SELECT id, name, mime, size, path, thumb_mime, on_card FROM attachments WHERE card_id=$1 ORDER BY created_at LIMIT ${MAX_ATT_PER_CARD}`, [src])).rows;
    const total = atts.reduce((n, a) => n + Number(a.size), 0);
    if (QUOTA && atts.length) { const used = await usedBy(pool, target.project_id); if (used + total > QUOTA) return quotaFull(used); }
    const release = atts.length ? await claimDisk(total) : () => {}; // Platz belegen, solange kopiert wird (wie beim Hochladen)
    if (!release) { app.log.warn('Karte kopieren abgelehnt: Datenträger fast voll (UPLOAD_MIN_FREE_MB)'); return { ok: false, status: 507, body: err('disk') }; }
    try {
      for (const a of atts) {
        const id = randomUUID(), path = `${UPLOADS}/${id}`;
        try { await copyFile(a.path, path, constants.COPYFILE_FICLONE); } catch (e) { app.log.warn(e, `Karte kopieren: Datei eines Anhangs fehlt (${a.path})`); continue; }
        let thumb = a.thumb_mime as string | null;
        if (thumb) await copyFile(a.path + '.thumb', path + '.thumb', constants.COPYFILE_FICLONE).catch(() => { thumb = null; });
        files.push({ id, from: a.id, name: a.name, mime: a.mime, size: Number(a.size), path, thumb, onCard: a.on_card });
      }
    } catch (e) { await rmFiles(files.map(f => f.path)); throw e; } finally { release(); }
  }
  const c = await pool.connect();
  let id = '', below = false;
  try {
    await c.query('BEGIN');
    if (files.length) await c.query('SELECT 1 FROM projects WHERE id=$1 FOR UPDATE', [target.project_id]); // Speichergrenze wie beim Hochladen (lockProject)
    await c.query('SELECT 1 FROM boards WHERE id=$1 FOR NO KEY UPDATE', [target.board_id]); // Regel „nur ein Label“ wie withLabelLock (routes/labels.ts)
    if (files.length && QUOTA) { const used = await usedBy(c, target.project_id); if (used + files.reduce((n, f) => n + f.size, 0) > QUOTA) return await undo(c, files, quotaFull(used)); }
    const r = await copyInTx(c, actor, src, to, target, files);
    if (!r) return await undo(c, files, gone());
    await c.query('COMMIT');
    ({ id, below } = r);
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); await rmFiles(files.map(f => f.path)); throw e; } finally { c.release(); }
  // nach dem COMMIT gehören die Dateien zur Karte: ein Fehler beim Neunummerieren darf sie nicht mehr löschen, die Kopie gilt trotzdem
  if (below) await renumber('cards', 'list_id', to.listId).catch(e => app.log.warn(e, 'Karte kopieren: Neunummerieren fehlgeschlagen'));
  return { ok: true, id };
}

// Kopieren innerhalb einer offenen Transaktion (Sperren nimmt der Aufrufer: Board FOR NO KEY UPDATE, bei Dateien das Projekt); null = Vorlage oder Liste weg
export async function copyInTx(c: PoolClient, actor: Actor, src: string, to: CopyTo, target: Target, files: File[] = []): Promise<{ id: string; below: boolean } | null> {
  const s = (await c.query('SELECT c.title, c.description, c.due, c.list_id, c.pos, l.board_id FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id=$1 AND c.deleted_at IS NULL', [src])).rows[0];
  const list = (await c.query('SELECT 1 FROM lists WHERE id=$1 AND deleted_at IS NULL', [to.listId])).rowCount;
  if (!s || !list) return null;
  // Position: unter der Vorlage (nur in ihrer Liste), oben oder unten
  const below = to.position === 'below' && s.list_id === to.listId;
  const pos = below ? (Number((await c.query('SELECT COALESCE(min(pos), $2::float8 + 2048) m FROM cards WHERE list_id=$1 AND pos > $2 AND deleted_at IS NULL', [to.listId, s.pos])).rows[0].m) + Number(s.pos)) / 2
    : Number((await c.query(to.position === 'bottom' ? 'SELECT COALESCE(max(pos),0)+1024 m FROM cards WHERE list_id=$1 AND deleted_at IS NULL' : 'SELECT COALESCE(min(pos),1024)-1024 m FROM cards WHERE list_id=$1 AND deleted_at IS NULL', [to.listId])).rows[0].m);
  const id = randomUUID();
  // Verweise auf Anhänge zeigen in der Kopie auf die mitkopierten Anhänge; ohne Anhänge bleiben sie auf die der Vorlage gerichtet (wiederkehrende Karten: Vorlage im selben Board)
  const desc = !to.parts.description ? '' : files.length ? remapAtt(s.description, new Map(files.map(f => [f.from, f.id]))) : s.description;
  await c.query('INSERT INTO cards(id, list_id, title, description, due, pos, due_done, done_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [id, to.listId, to.title, desc, to.due !== undefined ? to.due : to.parts.due ? s.due : null, pos, !!target.done, target.done ? new Date() : null]);
  if (to.parts.checklists) {
    const ks = (await c.query('SELECT id, title, pos FROM checklists WHERE card_id=$1', [src])).rows.map(k => ({ ...k, nid: randomUUID() }));
    if (ks.length) {
      await c.query('INSERT INTO checklists(id, card_id, title, pos) SELECT x.nid, $1, x.title, x.pos FROM json_to_recordset($2) x(nid uuid, title text, pos float8)', [id, JSON.stringify(ks)]);
      await c.query(`INSERT INTO checklist_items(checklist_id, text, done, pos) SELECT m.nid, i.text, i.done AND NOT $3, i.pos FROM checklist_items i JOIN unnest($1::uuid[], $2::uuid[]) m(oid, nid) ON m.oid=i.checklist_id`,
        [ks.map(k => k.id), ks.map(k => k.nid), to.reopen]);
    }
  }
  if (to.parts.labels) {
    if (s.board_id === target.board_id) await c.query('INSERT INTO card_labels(card_id, label_id) SELECT $2, label_id FROM card_labels WHERE card_id=$1', [src, id]);
    else {
      const mine = (await c.query(`${LABELS} JOIN card_labels cl ON cl.label_id=l.id WHERE cl.card_id=$1 ORDER BY g.pos NULLS LAST, l.pos NULLS LAST, l.name, l.id`, [src])).rows;
      const there = new Map((await c.query(`${LABELS} WHERE l.board_id=$1`, [target.board_id])).rows.map(l => [labelKey(l.name, l.color, l.grp), l]));
      const pick: string[] = [], taken = new Set<string>(); // aus einer exklusiven Gruppe im Ziel nur das erste
      for (const l of mine) { const t = there.get(labelKey(l.name, l.color, l.grp)); if (!t || pick.includes(t.id) || (t.excl && taken.has(t.group_id))) continue; pick.push(t.id); if (t.excl) taken.add(t.group_id); }
      if (pick.length) await c.query('INSERT INTO card_labels(card_id, label_id) SELECT $1, x FROM unnest($2::uuid[]) x', [id, pick]);
    }
  }
  if (to.parts.members) await c.query('INSERT INTO card_members(card_id, user_id) SELECT $2, user_id FROM card_members WHERE card_id=$1 AND board_level($3, user_id) >= 1', [src, id, target.board_id]);
  for (const f of files) await c.query('INSERT INTO attachments(id, card_id, name, mime, size, path, uploaded_by, thumb_mime, on_card) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)', [f.id, id, f.name, f.mime, f.size, f.path, actor.uid ?? null, f.thumb, f.onCard]);
  await logCard(c, actor, id, { kind: to.event?.kind ?? 'copied', cause: to.event?.cause, data: { list: target.name, from: s.title } }); // keine Art in TELL: niemand wird benachrichtigt
  return { id, below };
}
const undo = async (c: PoolClient, files: { path: string }[], r: Result) => { await c.query('ROLLBACK'); await rmFiles(files.map(f => f.path)); return r; };
const quotaFull = (used: number): Result => ({ ok: false, status: 409, body: err('copy-quota', { used: gb(used), quota: gb(QUOTA) }) });
