// Projekt exportieren: ZIP mit LIESMICH.txt, projekt.json, uebersicht.html, Anhängen und Hintergrundbildern; nur die wirksame Projektleitung.
// Nicht in KEY_ROUTES (kein API-Schlüssel, kein MCP). Erst alle Daten in einem einheitlichen Stand lesen (REPEATABLE READ), Transaktion schließen, dann die Dateien streamen:
// ein langsamer Download hielte sonst die Transaktion offen (Grenze für Leerlauf in db.ts). Die ZIP entsteht beim Senden (yazl, ZIP64), ohne Zwischendatei auf dem Volume.
import { stat } from 'node:fs/promises';
import { Transform, pipeline } from 'node:stream';
import yazl from 'yazl';
import { z } from 'zod';
import { version as APP_VERSION } from '../../package.json';
import { pool } from '../db';
import { err, say, type ServerTexts } from '../texts';
import { reqLang, tr } from '../lang';
import { app, clean } from '../app';
import { markdownToHtml } from '../../web/src/pasteMarkdown'; // Kommentare mit Markdown wie in der Oberfläche
import { TIMEZONE } from '../config';
import { LEAD_ONLY, ok, pid, projectCtx, heavySlot } from '../core';
import { EXPORT_FORMAT } from '../import';

const PER_HOUR = 5, running = new Set<string>(), recent = new Map<string, number[]>();
// Zähler je Person nach einer Stunde ohne Export wegräumen (sonst bliebe für jede Person, die je exportiert hat, ein Eintrag)
setInterval(() => { const now = Date.now(); for (const [u, l] of recent) if (l.every(t => now - t >= 3600e3)) recent.delete(u); }, 3600e3).unref();
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' };
// Name in der ZIP: keine Pfadtrenner, Steuerzeichen oder führenden Punkte (sonst schriebe das Entpacken außerhalb des Ordners), Länge begrenzt
export const zipName = (s: string, fallback = 'datei') => s.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/^[.\s]+/, '').trim().slice(0, 120) || fallback;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const whenIn = (locale: string) => { const f = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: TIMEZONE }); return (d: Date | string | null) => d ? f.format(new Date(d)) : ''; };
const hm = (ms: number) => { const m = Math.round(ms / 60_000); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };

// Wer darf und darf gerade: Projektleitung (sonst 404 bzw. 403 wie bei den anderen Projektrouten), ein Export je Person gleichzeitig, PER_HOUR je Stunde
async function allowed(req: any, reply: any, id: string, count: boolean) {
  const ctx = await projectCtx(id, req.uid);
  if (!ctx.exists || !(ctx.inside || ctx.admin)) { reply.code(404).send(err('not-found')); return false; }
  if (!ctx.lead) { reply.code(403).send(LEAD_ONLY); return false; }
  if (running.has(req.uid)) { reply.code(409).send(err('export-running')); return false; }
  const now = Date.now(), list = (recent.get(req.uid) ?? []).filter(t => now - t < 3600e3);
  recent.set(req.uid, list);
  if (list.length >= PER_HOUR) { reply.code(429).send(err('export-limit', { max: PER_HOUR })); return false; }
  if (count) list.push(now);
  return true;
}

type Row = Record<string, any>;
// Alle Daten eines Projekts in einem Stand; Karten im Papierkorb nie, archivierte Karten immer – auch in gelöschten Listen (die bleiben dafür erhalten,
// routes/boards.ts): solche Listen kommen mit deleted: true und nur ihren archivierten Karten mit (Format 2)
async function collect(projectId: string, history: boolean) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const q = async (text: string, args: unknown[]) => (await c.query(text, args)).rows as Row[];
    const project = (await q('SELECT id, name, time_tracking "timeTracking", report_people "reportPeople", created_at "createdAt" FROM projects WHERE id=$1', [projectId]))[0];
    project.leads = (await q("SELECT user_id FROM project_members WHERE project_id=$1 AND role='lead' ORDER BY user_id", [projectId])).map(r => r.user_id);
    const boards = await q(`SELECT id, name, icon, icon_bg "iconBg", bg, card_bg "cardBg", card_fg "cardFg", list_style "listStyle", lists_locked "listsLocked", archive_days "archiveDays", due_soon_hours "dueSoonHours", created_at "createdAt"
      FROM boards WHERE project_id=$1 ORDER BY created_at, id`, [projectId]);
    const files: { path: string; name: string; size: number }[] = [];
    for (const b of boards) { // je Board nacheinander (kein Promise.all über viele Abfragen)
      const C = `SELECT c.id FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.deleted_at IS NULL AND (l.deleted_at IS NULL OR c.archived_at IS NOT NULL)`;
      b.members = await q('SELECT user_id "user", role FROM members WHERE board_id=$1 ORDER BY user_id', [b.id]);
      b.labelGroups = await q('SELECT id, name, exclusive, none_label "noneLabel", pos FROM label_groups WHERE board_id=$1 ORDER BY pos, id', [b.id]);
      b.labels = await q('SELECT id, name, color, pos, group_id "groupId" FROM labels WHERE board_id=$1 ORDER BY pos NULLS LAST, id', [b.id]);
      const bg = (await q('SELECT mime, size, path FROM backgrounds WHERE board_id=$1 AND user_id IS NULL', [b.id]))[0];
      b.background = bg ? { mime: bg.mime, size: bg.size, path: bg.path } : null;
      const lists = await q(`SELECT l.id, l.name, l.pos, l.done, l.deleted_at IS NOT NULL deleted FROM lists l WHERE l.board_id=$1
        AND (l.deleted_at IS NULL OR EXISTS (SELECT 1 FROM cards c WHERE c.list_id=l.id AND c.deleted_at IS NULL AND c.archived_at IS NOT NULL)) ORDER BY l.pos, l.id`, [b.id]);
      const cards = await q(`SELECT c.id, c.list_id, c.title, c.description "descriptionHtml", c.plain "descriptionText", c.pos, c.due, c.due_done "dueDone", c.done_at "doneAt",
          c.created_at "createdAt", c.archived_at "archivedAt", c.archived_by "archivedBy", c.archived_auto "archivedAuto", c.external_id "externalId", c.event_resolved_at "eventResolvedAt"
        FROM cards c WHERE c.id IN (${C}) ORDER BY c.pos, c.id`, [b.id]);
      const by = (rows: Row[]) => { const m = new Map<string, Row[]>(); for (const r of rows) { const k = r.card_id; delete r.card_id; if (!m.has(k)) m.set(k, []); m.get(k)!.push(r); } return m; };
      const labels = by(await q(`SELECT card_id, label_id FROM card_labels WHERE card_id IN (${C}) ORDER BY label_id`, [b.id]));
      const members = by(await q(`SELECT card_id, user_id FROM card_members WHERE card_id IN (${C}) ORDER BY user_id`, [b.id]));
      const checklists = await q(`SELECT id, card_id, title, pos FROM checklists WHERE card_id IN (${C}) ORDER BY pos, id`, [b.id]);
      const items = await q(`SELECT i.checklist_id, i.text, i.done, i.pos FROM checklist_items i JOIN checklists k ON k.id=i.checklist_id WHERE k.card_id IN (${C}) ORDER BY i.pos, i.id`, [b.id]);
      const atts = by(await q(`SELECT card_id, id, name, mime, size, path, on_card "onCard", uploaded_by "uploadedBy", created_at "createdAt" FROM attachments WHERE card_id IN (${C}) ORDER BY created_at, id`, [b.id]));
      const comments = by(await q(`SELECT card_id, id, user_id "user", body, created_at "createdAt", edited_at "editedAt", mentions FROM comments WHERE deleted_at IS NULL AND card_id IN (${C}) ORDER BY created_at, id`, [b.id]));
      const times = by(await q(`SELECT card_id, id, user_id "user", started_at "startedAt", ended_at "endedAt", manual, edited_by "editedBy", edited_at "editedAt" FROM time_entries WHERE card_id IN (${C}) ORDER BY started_at, id`, [b.id]));
      const repeats = new Map((await q(`SELECT card_id, rule, starts_at "startsAt", list_id "listId", due_days "dueDays", due_time "dueTime", when_open "whenOpen", ends_at "endsAt", max_runs "maxRuns"
        FROM card_repeats WHERE card_id IN (${C})`, [b.id])).map(r => { const k = r.card_id; delete r.card_id; return [k, r]; }));
      const events = history ? by(await q(`SELECT card_id, user_id "user", key_id IS NOT NULL "viaKey", at, kind, cause, data FROM card_events WHERE card_id IN (${C}) ORDER BY at, id`, [b.id])) : null;
      const itemsOf = new Map<string, Row[]>(); for (const i of items) { const k = i.checklist_id; delete i.checklist_id; if (!itemsOf.has(k)) itemsOf.set(k, []); itemsOf.get(k)!.push(i); }
      const chkOf = new Map<string, Row[]>(); for (const k of checklists) { const card = k.card_id; delete k.card_id; k.items = itemsOf.get(k.id) ?? []; if (!chkOf.has(card)) chkOf.set(card, []); chkOf.get(card)!.push(k); }
      const cardsOf = new Map<string, Row[]>();
      for (const card of cards) {
        const list = card.list_id; delete card.list_id;
        card.labels = (labels.get(card.id) ?? []).map(r => r.label_id);
        card.members = (members.get(card.id) ?? []).map(r => r.user_id);
        card.checklists = chkOf.get(card.id) ?? [];
        card.attachments = atts.get(card.id) ?? [];
        card.comments = comments.get(card.id) ?? [];
        card.timeEntries = times.get(card.id) ?? [];
        card.repeat = repeats.get(card.id) ?? null; // wiederkehrende Karte
        if (events) card.history = events.get(card.id) ?? [];
        if (!cardsOf.has(list)) cardsOf.set(list, []); cardsOf.get(list)!.push(card);
      }
      for (const l of lists) l.cards = cardsOf.get(l.id) ?? [];
      b.lists = lists;
    }
    // Personen: alle, auf die etwas verweist (einmal, mit Name und E-Mail; die Projektleitung sieht beides ohnehin)
    const ids = new Set<string>(project.leads);
    const add = (v: unknown) => { if (typeof v === 'string') ids.add(v); };
    for (const b of boards) {
      b.members.forEach((m: Row) => add(m.user));
      for (const l of b.lists) for (const card of l.cards) {
        add(card.archivedBy); card.members.forEach(add); card.attachments.forEach((a: Row) => add(a.uploadedBy));
        card.comments.forEach((cm: Row) => { add(cm.user); (cm.mentions ?? []).forEach(add); }); card.timeEntries.forEach((t: Row) => { add(t.user); add(t.editedBy); });
        card.history?.forEach((e: Row) => add(e.user));
      }
    }
    const people = (await q('SELECT id, name, email, service_project IS NOT NULL service FROM users WHERE id = ANY($1::uuid[]) ORDER BY lower(name), id', [[...ids]])).map(({ service, ...p }) => service ? { ...p, service: true } : p); // Dienstkonten mit service: true
    await c.query('COMMIT');
    return { project, boards, people, files };
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

const fileHref = (f: string) => f.split('/').map(encodeURIComponent).join('/');
// Lesbare Fassung: eine Datei ohne Skripte und ohne Verbindung nach außen (CSP), Beschreibungen sind beim Speichern bereinigt (clean)
function overview(d: Awaited<ReturnType<typeof collect>>, by: string, at: Date, T: ServerTexts, lang: string) {
  const X = T.EXPORT, when = whenIn(T.locale);
  const name = new Map(d.people.map(p => [p.id, p.name as string])), who = (u: string | null) => esc(u ? name.get(u) ?? X.formerPerson : X.formerPerson);
  const out: string[] = [`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self'">`,
    `<title>${esc(say(X.title, { name: d.project.name }))}</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color:#18181b}`,
    `h2{margin-top:2.5rem;border-bottom:2px solid #2563eb}h3{margin-top:1.75rem}article{border:1px solid #d4d4d8;border-radius:.75rem;padding:.75rem 1rem;margin:.75rem 0}`,
    `h4{margin:0 0 .25rem}.m{color:#52525b;font-size:13px}.c{border-left:3px solid #d4d4d8;padding-left:.75rem;margin:.5rem 0}ul.k{list-style:none;padding-left:.5rem}</style></head><body>`,
    `<h1>${esc(say(X.title, { name: d.project.name }))}</h1><p class="m">${esc(say(X.made, { date: when(at), name: by }))}</p>`,
    `<h2>${esc(X.boards)}</h2><ul>${d.boards.map(b => `<li><a href="#b-${b.id}">${esc(b.name)}</a></li>`).join('')}</ul>`];
  for (const b of d.boards) {
    const label = new Map<string, string>(b.labels.map((l: Row) => [l.id, l.name || l.color]));
    out.push(`<h2 id="b-${b.id}">${esc(b.name)}</h2>`);
    for (const l of b.lists) {
      out.push(`<h3>${esc(l.name)}${l.done ? ` <span class="m">(${esc(X.doneList)})</span>` : ''}${l.deleted ? ` <span class="m">(${esc(X.deletedList)})</span>` : ''}</h3>`);
      if (!l.cards.length) out.push(`<p class="m">${esc(X.noCards)}</p>`);
      for (const c of l.cards) {
        const meta = [c.due ? say(X.due, { date: when(c.due) }) : '', c.dueDone ? X.done : '', c.archivedAt ? say(X.archived, { date: when(c.archivedAt) }) : '',
          c.labels.length ? say(X.labels, { v: c.labels.map((id: string) => label.get(id) ?? '').join(', ') }) : '',
          c.members.length ? say(X.people, { v: c.members.map((u: string) => name.get(u) ?? X.formerPerson).join(', ') }) : '',
          c.timeEntries.length ? say(X.time, { v: hm(c.timeEntries.reduce((s: number, t: Row) => s + (t.endedAt ? new Date(t.endedAt).getTime() - new Date(t.startedAt).getTime() : 0), 0)) }) : ''].filter(Boolean);
        // Verweise auf Anhänge (att:<Id>) zeigen hier auf die Datei im ZIP; ohne Datei bleibt nur der Text
        const att = (html: string) => html.replace(/ href="att:([^"]+)"/gi, (_, id: string) => { const a = c.attachments.find((x: Row) => x.id === id.toLowerCase()); return a?.file ? ` href="${fileHref(a.file)}"` : ''; });
        out.push(`<article><h4>${esc(c.title)}</h4>${meta.length ? `<p class="m">${meta.map(esc).join(' · ')}</p>` : ''}${c.descriptionHtml ? `<div>${att(c.descriptionHtml)}</div>` : ''}`);
        for (const k of c.checklists) out.push(`<p><strong>${esc(k.title)}</strong></p><ul class="k">${k.items.map((i: Row) => `<li>${i.done ? '☑' : '☐'} ${esc(i.text)}</li>`).join('')}</ul>`);
        if (c.attachments.length) out.push(`<p><strong>${esc(X.attachments)}</strong></p><ul>${c.attachments.map((a: Row) => `<li>${a.file ? `<a href="${fileHref(a.file)}">${esc(a.name)}</a>` : `${esc(a.name)} <span class="m">${esc(X.notIncluded)}</span>`}</li>`).join('')}</ul>`);
        if (c.comments.length) out.push(`<p><strong>${esc(X.comments)}</strong></p>${c.comments.map((cm: Row) => `<div class="c"><span class="m">${who(cm.user)} · ${esc(when(cm.createdAt))}${cm.editedAt ? ` · ${esc(X.edited)}` : ''}</span>${att(clean(markdownToHtml(cm.body)))}</div>`).join('')}`);
        out.push('</article>');
      }
    }
  }
  out.push('</body></html>');
  return out.join('\n');
}

app.get('/api/projects/:id/export/check', async (req, reply) => { const id = pid(req); if (await allowed(req, reply, id, false)) return ok(reply); });

app.get('/api/projects/:id/export', async (req, reply) => {
  const id = pid(req), opt = z.object({ attachments: z.enum(['0', '1']).default('1'), history: z.enum(['0', '1']).default('0') }).parse(req.query ?? {});
  const withFiles = opt.attachments === '1', history = opt.history === '1';
  if (!(await allowed(req, reply, id, true))) return;
  running.add(req.uid);
  let released = false; const release = () => { if (!released) { released = true; running.delete(req.uid); } };
  // Sammeln und die großen Teile (projekt.json, uebersicht.html) bauen allein: alle Plätze für schwere Antworten, Board-Abrufe warten so lange.
  // Freigabe, sobald die Teile gebaut sind; die Anhänge kommen danach als Strom von der Platte
  let heavyDone: (() => void) | null = null;
  try {
    heavyDone = await heavySlot();
    const t0 = Date.now(), at = new Date(), d = await collect(id, history);
    const me = (await pool.query('SELECT name FROM users WHERE id=$1', [req.uid])).rows[0]?.name ?? '';
    const lang = await reqLang(req), T = tr(lang), X = T.EXPORT, when = whenIn(T.locale); // Sprache der exportierenden Person
    // Dateien vorher prüfen: fehlt eine, steht sie in LIESMICH.txt statt eines Abbruchs mitten im Download
    const missing: string[] = [], add: [string, string][] = [];
    const take = async (path: string, inZip: string) => { try { const s = await stat(path); if (!s.isFile()) throw 0; add.push([path, inZip]); return inZip; } catch { missing.push(inZip); return null; } };
    for (const b of d.boards) {
      const bg = b.background; b.background = null;
      if (bg && withFiles) b.background = { mime: bg.mime, size: bg.size, file: await take(bg.path, `hintergruende/${b.id}.${EXT[bg.mime] ?? 'bin'}`) };
      for (const l of b.lists) for (const c of l.cards) for (const a of c.attachments) { const p = a.path; delete a.path; a.file = withFiles ? await take(p, `anhaenge/${a.id}/${zipName(a.name)}`) : null; }
    }
    const json = { format: 'pinak-export', version: EXPORT_FORMAT, app: APP_VERSION, exportedAt: at.toISOString(), exportedBy: req.uid, options: { attachments: withFiles, history },
      people: d.people, project: d.project, boards: d.boards };
    const readme = [say(X.readmeTitle, { name: d.project.name }), '', say(X.readmeMade, { date: when(at), name: me, version: APP_VERSION }), '', say(X.readmeFiles, { format: EXPORT_FORMAT }), '',
      X.readmeScope, withFiles ? '' : X.readmeNoFiles, history ? X.readmeHistory : '', X.readmePrivacy, ...(missing.length ? ['', X.readmeMissing, ...missing.map(m => `- ${m}`)] : [])].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n') + '\n';
    const zip = new yazl.ZipFile();
    let bytes = 0;
    const counted = new Transform({ transform(chunk, _e, cb) { bytes += chunk.length; cb(null, chunk); } });
    // Lese- oder stat-Fehler meldet yazl am ZipFile selbst (nicht am outputStream): ohne Empfänger beendete das den Prozess; so bricht nur dieser Download ab
    zip.on('error', (e: Error) => { req.log.warn(e, 'Projekt-Export: Datei nicht lesbar'); counted.destroy(e); });
    zip.addBuffer(Buffer.from(readme), 'LIESMICH.txt', { mtime: at });
    zip.addBuffer(Buffer.from(JSON.stringify(json, null, 1)), 'projekt.json', { mtime: at });
    zip.addBuffer(Buffer.from(overview(d, me, at, T, lang)), 'uebersicht.html', { mtime: at });
    heavyDone(); heavyDone = null;
    for (const [path, inZip] of add) zip.addFile(path, inZip, { compress: false }); // Anhänge sind meist schon komprimiert
    zip.end();
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE }).format(at); // JJJJ-MM-TT
    const file = `pinak-${zipName(d.project.name, 'projekt').replace(/\s+/g, '-')}-${day}.zip`;
    pipeline(zip.outputStream, counted, e => {
      release();
      req.log.info({ export: { project: id, bytes, ms: Date.now() - t0, files: add.length, missing: missing.length, attachments: withFiles, history, complete: !e } }, e ? 'Projekt-Export abgebrochen' : 'Projekt exportiert');
    });
    reply.raw.on('close', () => { if (!reply.raw.writableFinished) counted.destroy(); release(); });
    return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="pinak-export.zip"; filename*=UTF-8''${encodeURIComponent(file)}`).send(counted);
  } catch (e) { heavyDone?.(); release(); throw e; }
});
