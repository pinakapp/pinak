// Boards, Personen im Board und Listen; GET /api/boards/:id mit ETag (EPOCH.rev.peopleRev.level.uid).
import { sql, eq } from 'drizzle-orm';
import { z } from 'zod';
import { pool, db } from '../db';
import { boards, lists } from '../schema';
import { err } from '../texts';
import { reqLang, tr } from '../lang';
import { app, EPOCH, revs, peopleRev, bump, notify } from '../app';
import { DUE_SOON_HOURS, MAX_BOARDS } from '../config';
import { MINE, ROLE_OF, KEY_MAX, uuid, projectCtx, IMG_MIMES, pid, levelOf, timeOf, can, ok, guard, Q, nm, color, ICON_BG, filesOf, rmFiles, LEAD_ONLY, userRef, role, findUser, AMBIGUOUS, UNKNOWN, canUser, withBoardLock, addBoardMember, likeQ, dropLeftovers, listsLocked, LOCKED, renumber, posNum, isService, SERVICE_MANAGED, heavy } from '../core';
import { logMany } from '../history';
import { sweepArchive } from './trash';

app.get('/api/boards', async req => (await pool.query(
  `SELECT * FROM (SELECT b.id, b.name, b.icon, b.icon_bg "iconBg", b.bg, b.project_id "projectId", p.name "projectName", board_level(b.id, $1) l, b.created_at
     FROM boards b JOIN projects p ON p.id=b.project_id WHERE b.id IN ${MINE('$1')} AND ($2::uuid IS NULL OR b.project_id=$2) OFFSET 0) x
   WHERE l > 0 ORDER BY created_at`, [req.uid, req.key?.projectId ?? null])).rows.map(({ l, created_at: _, ...b }) => ({ ...b, role: ROLE_OF[req.key ? Math.min(l, KEY_MAX) : l] })));

// Boards legt die Projektleitung an (sie steht ohne Eintrag in allen Boards ihres Projekts); höchstens MAX_BOARDS je Projekt
app.post('/api/boards', async (req, reply) => {
  const { name, projectId } = z.object({ name: z.string().trim().min(1).max(100), projectId: uuid }).parse(req.body);
  const ctx = await projectCtx(projectId, req.uid);
  if (!ctx.exists || !ctx.inside) return reply.code(404).send(err('project-not-found'));
  if (!ctx.lead) return reply.code(403).send(err('boards-lead-only'));
  const lang = await reqLang(req); // Namen der ersten Listen in der Sprache der Person, die das Board anlegt
  return db.transaction(async tx => {
    // Grenze unter der Sperre des Projekts zählen (gleichzeitige Anfragen legten sonst mehr als MAX_BOARDS an)
    await tx.execute(sql`SELECT 1 FROM projects WHERE id=${projectId} FOR UPDATE`);
    if (((await tx.execute(sql`SELECT count(*)::int n FROM boards WHERE project_id=${projectId}`)).rows[0] as any).n >= MAX_BOARDS) return reply.code(400).send(err('max-boards', { max: MAX_BOARDS }));
    // Icon-Farbe: die im Projekt am wenigsten genutzte, bei Gleichstand nach ICON_PICK (gut unterscheidbare Folge)
    const used = new Map((await tx.execute(sql`SELECT icon_bg k, count(*)::int n FROM boards WHERE project_id=${projectId} GROUP BY icon_bg`)).rows.map((r: any) => [r.k, r.n as number]));
    const iconBg = ICON_PICK.reduce((a, k) => ((used.get(k) ?? 0) < (used.get(a) ?? 0) ? k : a));
    const [b] = await tx.insert(boards).values({ name, projectId, iconBg }).returning();
    await tx.insert(lists).values(tr(lang).LISTS.map((n, i) => ({ boardId: b.id, name: n, pos: (i + 1) * 1024 }))); // keine Endliste: die legt die Projektleitung selbst fest
    return b;
  });
});
// Karten eines Boards für die Ansicht: Zähler und Listen je Tabelle einmal für das ganze Board gesammelt (GROUP BY) statt 13 Unterabfragen je Karte;
// Auszug der Beschreibung aus der berechneten Spalte cards.excerpt (db.ts). Bei 20.000 Karten 4,8 s → siehe dev/perf.sh
const CARDS_SQL = `WITH cs AS (SELECT c.id, c.list_id, c.title, c.pos, c.due, c.due_done, c.done_from, c.description <> '' has_desc, c.excerpt FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.deleted_at IS NULL AND c.archived_at IS NULL),
  lab AS (SELECT cl.card_id, array_agg(cl.label_id::text ORDER BY lg.pos NULLS LAST, lg.id, lb.pos NULLS LAST, lb.name, lb.id) ids FROM labels lb JOIN card_labels cl ON cl.label_id=lb.id LEFT JOIN label_groups lg ON lg.id=lb.group_id WHERE lb.board_id=$1 GROUP BY cl.card_id),
  chk AS (SELECT k.card_id, count(*)::int total, (count(*) FILTER (WHERE i.done))::int done, json_agg(json_build_object('id',i.id,'text',i.text,'done',i.done) ORDER BY k.pos,i.pos) tasks FROM cs JOIN checklists k ON k.card_id=cs.id JOIN checklist_items i ON i.checklist_id=k.id GROUP BY k.card_id),
  att AS (SELECT a.card_id, count(*)::int n, (count(*) FILTER (WHERE a.mime IN ${IMG_MIMES}))::int nimg, (array_agg(a.id::text ORDER BY a.created_at) FILTER (WHERE a.mime IN ${IMG_MIMES} AND a.on_card))[1:4] images FROM cs JOIN attachments a ON a.card_id=cs.id GROUP BY a.card_id),
  mem AS (SELECT m.card_id, array_agg(m.user_id::text) ids FROM cs JOIN card_members m ON m.card_id=cs.id GROUP BY m.card_id),
  com AS (SELECT cm.card_id, count(*)::int n FROM cs JOIN comments cm ON cm.card_id=cs.id WHERE cm.deleted_at IS NULL GROUP BY cm.card_id),
  rf AS (SELECT r.card_id, count(*)::int n FROM cs JOIN card_refs r ON r.card_id=cs.id GROUP BY r.card_id),
  tim AS (SELECT t.card_id, (COALESCE(sum(extract(epoch from (t.ended_at-t.started_at))) FILTER (WHERE t.ended_at IS NOT NULL), 0))::int sec,
    json_agg(json_build_object('userId',t.user_id,'startedAt',t.started_at)) FILTER (WHERE t.ended_at IS NULL) running FROM cs JOIN time_entries t ON t.card_id=cs.id WHERE ($2::uuid IS NULL OR t.user_id=$2) GROUP BY t.card_id)
  SELECT cs.id, cs.list_id "listId", cs.title, cs.pos, cs.due, cs.due_done "dueDone", cs.done_from "doneFrom", COALESCE(lab.ids, '{}') "labelIds",
    COALESCE(chk.total, 0) "chkTotal", COALESCE(chk.done, 0) "chkDone", COALESCE(att.n, 0) atts, COALESCE(chk.tasks, '[]'::json) tasks, COALESCE(mem.ids, '{}') "memberIds",
    COALESCE(tim.sec, 0) "timeSec", COALESCE(tim.running, '[]'::json) running, COALESCE(att.images, '{}') images, COALESCE(att.nimg, 0) nimg, COALESCE(att.n - att.nimg, 0) files,
    cs.has_desc "hasDesc", cs.excerpt, COALESCE(com.n, 0) comments, EXISTS (SELECT 1 FROM card_repeats r WHERE r.card_id=cs.id) repeat, COALESCE(rf.n, 0) refs
  FROM cs LEFT JOIN com ON com.card_id=cs.id LEFT JOIN rf ON rf.card_id=cs.id LEFT JOIN lab ON lab.card_id=cs.id LEFT JOIN chk ON chk.card_id=cs.id LEFT JOIN att ON att.card_id=cs.id LEFT JOIN mem ON mem.card_id=cs.id LEFT JOIN tim ON tim.card_id=cs.id`;

app.get('/api/boards/:id', async (req, reply) => {
  const id = pid(req), level = await levelOf(id, req);
  if (level < 1) return reply.code(404).send(err('not-found'));
  // Unverändert seit der letzten Antwort an diese Person (gleicher Stand des Boards, der Personendaten und gleiche Stufe): 304 ohne Datenbankabfragen.
  // Der Browser speichert die Antwort privat (no-cache = immer nachfragen) und fragt mit If-None-Match; Stand vor den Abfragen lesen (eine gleichzeitige Änderung führt so zu einem neuen ETag)
  const tag = `"${EPOCH}.${revs.get(id) ?? 0}.${peopleRev}.${level}.${req.uid}"`;
  reply.header('etag', tag).header('cache-control', 'private, no-cache').header('vary', 'cookie, authorization');
  if (req.headers['if-none-match'] === tag) return reply.code(304).send();
  if (!(await heavy(req, reply))) return reply; // nach dem 304 (kostet nichts), vor den Abfragen
  const [board] = await db.select().from(boards).where(eq(boards.id, id));
  const ls = (await pool.query('SELECT id, board_id "boardId", name, pos, done FROM lists WHERE board_id=$1 AND deleted_at IS NULL ORDER BY pos', [id])).rows;
  const cs = (await pool.query(CARDS_SQL, [id, timeOf(level, req)])).rows;
  // Archiv: Karten je Liste (auch gelöschte Listen) für den Eintrag im Filter, das Menü der Liste und die Rückfrage beim Löschen einer Liste
  const arch = new Map<string, number>((await pool.query('SELECT c.list_id, count(*)::int n FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.archived_at IS NOT NULL AND c.deleted_at IS NULL GROUP BY c.list_id', [id])).rows.map(r => [r.list_id, r.n]));
  for (const l of ls) l.archived = arch.get(l.id) ?? 0;
  // Labels nach Gruppe (Labels ohne Gruppe zuletzt), dann nach eigener Reihenfolge
  const labels = (await pool.query('SELECT l.id,l.name,l.color,l.pos,l.group_id "groupId",(SELECT count(*)::int FROM card_labels cl JOIN cards c ON c.id=cl.card_id WHERE cl.label_id=l.id AND c.deleted_at IS NULL) uses,(SELECT count(*)::int FROM card_labels cl JOIN cards c ON c.id=cl.card_id WHERE cl.label_id=l.id AND c.deleted_at IS NULL AND c.archived_at IS NOT NULL) archived FROM labels l LEFT JOIN label_groups g ON g.id=l.group_id WHERE l.board_id=$1 ORDER BY g.pos NULLS LAST, g.id, l.pos NULLS LAST, l.name, l.id', [id])).rows;
  const labelGroups = (await pool.query('SELECT id,name,exclusive,pos FROM label_groups WHERE board_id=$1 ORDER BY pos, id', [id])).rows;
  // Personen im Board: die wirksame Projektleitung (Rolle lead, ohne Eintrag) und alle Einträge des Boards
  // service: Dienstkonto, in der Oberfläche mit Symbol und „Dienst“, nicht zuzuordnen und nicht zu erwähnen
  const mem = (await pool.query(`SELECT u.id "userId",u.name,u.email,x.role,u.color,u.avatar_sha avatar,u.service_project IS NOT NULL service FROM (
      SELECT pm.user_id, 'lead' role FROM project_members pm JOIN users lu ON lu.id=pm.user_id JOIN boards b ON b.project_id=pm.project_id WHERE b.id=$1 AND pm.role='lead' AND lu.can_lead
      UNION ALL SELECT m.user_id, m.role FROM members m WHERE m.board_id=$1 AND board_level($1, m.user_id) < 3) x JOIN users u ON u.id=x.user_id ORDER BY u.name, u.id`, [id])).rows;
  // E-Mail-Adressen nur für die Projektleitung (sie nimmt Personen auf); Betrachter, Bearbeiter und API-Schlüssel (höchstens Stufe 2) sehen nur Namen
  if (level < 3) for (const m of mem) delete m.email;
  const pref = (await pool.query('SELECT list_width, bg, card_bg, scroll, list_style FROM board_prefs WHERE board_id=$1 AND user_id=$2', [id, req.uid])).rows[0];
  const imgs = (await pool.query('SELECT id, user_id FROM backgrounds WHERE board_id=$1 AND (user_id IS NULL OR user_id=$2)', [id, req.uid])).rows;
  const listSort = Object.fromEntries((await pool.query('SELECT p.list_id, p.sort FROM list_prefs p JOIN lists l ON l.id=p.list_id WHERE l.board_id=$1 AND p.user_id=$2', [id, req.uid])).rows.map(r => [r.list_id, r.sort]));
  const project = (await pool.query('SELECT id, name, time_tracking "timeTracking" FROM projects WHERE id=$1', [board.projectId])).rows[0] ?? null;
  const timeTracking = project?.timeTracking ?? true;
  // Zeiterfassung aus: Zeiten bleiben gespeichert, werden aber nicht ausgeliefert (auch nicht an MCP)
  if (!timeTracking) for (const c of cs) { c.timeSec = 0; c.running = []; }
  // dueSoon: wirksame Stunden für „bald fällig“ (eigener Wert des Boards oder DUE_SOON_HOURS) und der Standard für die Auswahl in „Board verwalten“
  return { board: { ...board, bgImage: imgs.find(g => !g.user_id)?.id ?? null }, dueSoon: { hours: board.dueSoonHours ?? DUE_SOON_HOURS, standard: DUE_SOON_HOURS }, role: ROLE_OF[level], project, timeTracking, lead: level === 3, lists: ls, cards: cs, archived: [...arch.values()].reduce((a, n) => a + n, 0), labels, labelGroups, members: mem, prefs: { listWidth: pref?.list_width ?? null, bg: pref?.bg ?? null, cardBg: pref?.card_bg ?? null, scroll: pref?.scroll ?? null, listStyle: pref?.list_style ?? null, bgImage: imgs.find(g => g.user_id)?.id ?? null, listSort } };
});

// persönliche Einstellungen: darf jedes Mitglied setzen, auch mit reinem Leserecht; nur die gesendeten Felder ändern sich.
// Farben: Schlüssel der Voreinstellungen, 'none' = Standard ohne Farbe, null = wie das Board; listStyle: 'solid'/'glass', null = wie das Board (nur mit Bild wirksam); scroll: 'board' = ein Scrollbereich für alle Listen, null/'list' = jede Liste einzeln (Desktop)
const PREF_COLS = { listWidth: 'list_width', bg: 'bg', cardBg: 'card_bg', scroll: 'scroll', listStyle: 'list_style' } as const;
app.put('/api/boards/:id/prefs', async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 1))) return reply.code(404).send(err('not-found'));
  const key = z.string().regex(/^[a-z]{2,20}$/).nullable().optional();
  const p = z.object({ listWidth: z.number().int().min(200).max(520).nullable().optional(), bg: key, cardBg: key, scroll: z.enum(['list', 'board']).nullable().optional(), listStyle: z.enum(['solid', 'glass']).nullable().optional() }).parse(req.body);
  const set = (Object.keys(PREF_COLS) as (keyof typeof PREF_COLS)[]).filter(k => p[k] !== undefined); if (!set.length) return ok(reply);
  const cols = set.map(k => PREF_COLS[k]);
  await pool.query(`INSERT INTO board_prefs(board_id,user_id,${cols.join(',')}) VALUES($1,$2,${cols.map((_, i) => `$${i + 3}`).join(',')})
    ON CONFLICT (board_id,user_id) DO UPDATE SET ${cols.map(c => `${c}=EXCLUDED.${c}`).join(',')}`, [id, req.uid, ...set.map(k => p[k])]);
  bump(id); return ok(reply);
});
// Sortierung einer Liste nur für mich (auch mit reinem Leserecht): nach Fälligkeit auf- oder absteigend, null = eigene Reihenfolge
app.put('/api/lists/:id/prefs', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.list, id, 1); if (!b) return;
  const { sort } = z.object({ sort: z.enum(['due_asc', 'due_desc']).nullable() }).parse(req.body);
  if (sort) await pool.query('INSERT INTO list_prefs(list_id,user_id,sort) VALUES($1,$2,$3) ON CONFLICT (list_id,user_id) DO UPDATE SET sort=EXCLUDED.sort', [id, req.uid, sort]);
  else await pool.query('DELETE FROM list_prefs WHERE list_id=$1 AND user_id=$2', [id, req.uid]);
  bump(b); return ok(reply);
});
const ICON_PICK: (typeof ICON_BG)[number][] = ['blau', 'gruen', 'orange', 'violett', 'tuerkis', 'rot', 'bernstein', 'pink', 'indigo', 'limette', 'cyan', 'braun', 'schiefer'];
// Name, Aussehen und Schloss des Boards, Board löschen: nur die Projektleitung
app.patch('/api/boards/:id', async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 3))) return reply.code(404).send(err('not-found'));
  const p = z.object({ name: nm.shape.name.optional(), bg: z.string().regex(/^[a-z]{2,20}$/).nullable().optional(), icon: z.string().regex(/^[a-z0-9-]{2,30}$/).nullable().optional(), iconBg: z.enum(ICON_BG).optional(), cardBg: z.union([color, z.string().regex(/^[a-z]{2,20}$/)]).nullable().optional(), cardFg: color.nullable().optional(), listsLocked: z.boolean().optional(), listStyle: z.enum(['solid', 'glass']).nullable().optional(),
    archiveDays: z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(90)]).nullable().optional(), // automatisch archivieren
    dueSoonHours: z.number().int().min(0).max(720).nullable().optional() }).parse(req.body); // „bald fällig“ je Board in Stunden, 0 = nie, null = Standard
  if (Object.keys(p).length) await db.update(boards).set(p).where(eq(boards.id, id));
  if (p.archiveDays) void sweepArchive(id); // eingeschaltet: gleich für dieses Board, nicht erst beim nächsten stündlichen Lauf
  notify(id, true); return ok(reply);
});
app.delete('/api/boards/:id', async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 3))) return reply.code(404).send(err('not-found'));
  const files = [...await filesOf('l.board_id', id), ...(await pool.query('SELECT path FROM backgrounds WHERE board_id=$1', [id])).rows.map(r => r.path as string)];
  await db.delete(boards).where(eq(boards.id, id)); await rmFiles(files); notify(id, true); return ok(reply);
});

// ---------- Personen im Board (nur die Projektleitung; jede Person darf ein Board selbst verlassen) ----------
// Rollen im Board: Bearbeiter (alles mit Karten) und Betrachter (nur lesen). Die Projektleitung steht ohne Eintrag in jedem Board ihres Projekts.
app.post('/api/boards/:id/members', async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 3))) return reply.code(403).send(LEAD_ONLY);
  const v = userRef.extend({ role }).refine(x => x.email || x.userId, 'email oder userId').parse(req.body);
  const found = await findUser(v);
  if (found.length > 1) return reply.code(409).send(AMBIGUOUS);
  if (!found[0]) return reply.code(404).send(UNKNOWN);
  if (await canUser(id, found[0].id, 3)) return reply.code(409).send(err('is-lead'));
  await withBoardLock(id, c => addBoardMember(c, id, found[0].id, v.role));
  notify(id, true); return ok(reply);
});
// Vorschläge (Autovervollständigung): alle bekannten Personen, die noch nicht im Board sind (ohne die Projektleitung); wer schon in einem anderen Board des Projekts ist, zuerst (inProject)
app.get('/api/boards/:id/member-suggestions', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 3))) return reply.code(403).send(LEAD_ONLY);
  const q = likeQ(req);
  return (await pool.query(
    `SELECT u.id, u.name, u.email, u.color, u.avatar_sha avatar, EXISTS (SELECT 1 FROM members m JOIN boards x ON x.id=m.board_id JOIN boards b ON b.project_id=x.project_id WHERE b.id=$1 AND m.user_id=u.id) "inProject" FROM users u
     WHERE NOT EXISTS (SELECT 1 FROM members m WHERE m.board_id=$1 AND m.user_id=u.id) AND board_level($1, u.id) < 3 AND u.service_project IS NULL
       AND ($2::text = '' OR u.name ILIKE ('%' || $2::text || '%') ESCAPE '\\' OR u.email ILIKE ('%' || $2::text || '%') ESCAPE '\\')
     ORDER BY "inProject" DESC, (u.name ILIKE ($2::text || '%') ESCAPE '\\') DESC, lower(u.name), u.id LIMIT 8`, [id, q])).rows;
});
app.patch('/api/boards/:id/members/:uid', async (req, reply) => {
  const id = pid(req), uid = uuid.parse((req.params as any).uid);
  if (!(await can(id, req, 3))) return reply.code(403).send(LEAD_ONLY);
  const { role: r } = z.object({ role }).parse(req.body);
  if (await isService(uid)) return reply.code(400).send(SERVICE_MANAGED);
  if (!(await pool.query('UPDATE members SET role=$3 WHERE board_id=$1 AND user_id=$2', [id, uid, r])).rowCount) return reply.code(404).send(err('not-found'));
  notify(id, true); return ok(reply);
});
app.delete('/api/boards/:id/members/:uid', async (req, reply) => {
  const id = pid(req), uid = uuid.parse((req.params as any).uid);
  if (uid !== req.uid && !(await can(id, req, 3))) return reply.code(403).send(LEAD_ONLY);
  if (await isService(uid)) return reply.code(400).send(SERVICE_MANAGED);
  const found = await withBoardLock(id, async c => {
    if (!(await c.query('DELETE FROM members WHERE board_id=$1 AND user_id=$2', [id, uid])).rowCount) return false;
    await dropLeftovers(c, uid, [id]);
    return true;
  });
  if (!found) return reply.code(404).send(err('not-found'));
  notify(id, true); return ok(reply);
});

// Listen (anlegen, umbenennen, sortieren, Endliste, löschen): nur die Projektleitung; das Schloss schützt zusätzlich vor versehentlichen Änderungen
app.post('/api/boards/:id/lists', async (req, reply) => {
  const id = pid(req);
  if (!(await can(id, req, 1))) return reply.code(404).send(err('not-found'));
  if (!(await can(id, req, 3))) return reply.code(403).send(LEAD_ONLY);
  if (await listsLocked(id)) return reply.code(403).send(LOCKED);
  const { name, id: lid } = z.object({ name: z.string().trim().min(1).max(100), id: uuid.optional() }).parse(req.body);
  const last = Number((await pool.query('SELECT COALESCE(max(pos),0) m FROM lists WHERE board_id=$1', [id])).rows[0].m);
  const [l] = await db.insert(lists).values({ id: lid, boardId: id, name, pos: last + 1024 }).onConflictDoNothing().returning();
  if (!l && (await pool.query('SELECT board_id FROM lists WHERE id=$1', [lid])).rows[0]?.board_id !== id) return reply.code(400).send(err('invalid')); // Kennung einer Liste in einem anderen Board
  notify(id); return l ?? { id: lid };
});

// ---------- Listen ----------
app.patch('/api/lists/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.list, id, 1); if (!b) return;
  if (!(await can(b, req, 3))) return reply.code(403).send(LEAD_ONLY);
  if (await listsLocked(b)) return reply.code(403).send(LOCKED);
  const p = z.object({ name: z.string().trim().min(1).max(100).optional(), pos: posNum.optional(), done: z.boolean().optional() }).parse(req.body);
  if (Object.keys(p).length) await db.transaction(async tx => {
    await tx.update(lists).set(p).where(eq(lists.id, id));
    // Einschalten hakt die Karten der Liste ab (Herkunft unbekannt); Ausschalten lässt die Häkchen stehen
    if (p.done) {
      const ids = (await tx.execute(sql`UPDATE cards SET due_done=true, done_at=now() WHERE list_id=${id} AND NOT due_done AND deleted_at IS NULL AND archived_at IS NULL RETURNING id`)).rows.map((r: any) => r.id as string);
      if (ids.length) await logMany(tx, req, ids, 'done', 'endlist', { from: false, to: true, list: ((await tx.execute(sql`SELECT name FROM lists WHERE id=${id}`)).rows[0] as any)?.name ?? '' });
    }
  });
  if (p.pos !== undefined) await renumber('lists', 'board_id', b);
  notify(b); return ok(reply);
});
app.delete('/api/lists/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.list, id, 1); if (!b) return;
  if (!(await can(b, req, 3))) return reply.code(403).send(LEAD_ONLY);
  if (await listsLocked(b)) return reply.code(403).send(LOCKED);
  // Die Karten kommen in den Papierkorb; die Liste bleibt unsichtbar erhalten, bis keine Karte mehr auf sie zeigt (ohne Karten im Papierkorb gleich ganz weg).
  // Archivierte Karten bleiben im Archiv und halten die Liste ebenso
  await db.transaction(async tx => {
    await tx.execute(sql`UPDATE time_entries SET ended_at=now() WHERE ended_at IS NULL AND card_id IN (SELECT id FROM cards WHERE list_id=${id} AND deleted_at IS NULL AND archived_at IS NULL)`);
    const ids = (await tx.execute(sql`UPDATE cards SET deleted_at=now(), deleted_by=${req.uid} WHERE list_id=${id} AND deleted_at IS NULL AND archived_at IS NULL RETURNING id`)).rows.map((r: any) => r.id as string);
    if (ids.length) await logMany(tx, req, ids, 'deleted', 'list', { list: ((await tx.execute(sql`SELECT name FROM lists WHERE id=${id}`)).rows[0] as any)?.name ?? '' });
    await tx.execute(sql`UPDATE lists SET deleted_at=now() WHERE id=${id}`);
    await tx.execute(sql`DELETE FROM lists WHERE id=${id} AND NOT EXISTS (SELECT 1 FROM cards WHERE list_id=${id})`);
  });
  notify(b); return ok(reply);
});
