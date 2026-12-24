// Schnittstelle für andere Systeme (/api/v1,, Doku docs/entwickeln/02-schnittstelle-v1.md, ausführlich dev/architektur/07-schnittstelle-v1.md).
// Versprechen: innerhalb von v1 kommen nur Felder und Routen dazu, Brüche erst mit v2. Nur mit API-Schlüssel (Hook in auth.ts), Schalter API_V1 (Standard aus).
// Lesen mit eigenen Abfragen über dieselben Rechte (can, levelOf → board_level); Schreiben über die bestehenden Routen per app.inject mit demselben Schlüssel (wie mcp.ts):
// Verlauf, Benachrichtigungen, Endlisten, Label-Gruppen, Sperren und Echtzeit gelten unverändert, es gibt keinen zweiten Rechte-Pfad.
// Routen und OpenAPI-Beschreibung (GET /api/v1/openapi.json) entstehen aus derselben Tabelle ROUTES: die Spezifikation kann keine Route vergessen. Texte der Spezifikation englisch.
import { createHash, randomUUID } from 'node:crypto';
import sanitizeHtml from 'sanitize-html';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { version as APP_VERSION } from '../../package.json';
import { markdownToHtml } from '../../web/src/pasteMarkdown';
import { pool } from '../db';
import { err, say, type Code } from '../texts';
import { tr } from '../lang';
import { app, notify } from '../app';
import { API_V1, API_V1_LIMIT, BASE, INTERNAL, TIMEZONE } from '../config';
import { Q, can, levelOf, boardOfList, canUser, ROLE_OF, COMMENT_MAX, isService } from '../core';
import { textHtml } from './cards';

// ---------- Schemas (Anfragen und Antworten; dieselben Objekte prüfen die Eingaben und beschreiben die Spezifikation) ----------
const OUT = z.registry<{ id: string; description: string }>(), IN = z.registry<{ id: string; description: string }>();
const out = <T extends z.ZodType>(id: string, description: string, s: T) => { OUT.add(s, { id, description }); return s; };
const inp = <T extends z.ZodType>(id: string, description: string, s: T) => { IN.add(s, { id, description }); return s; };
const Id = z.uuid(), Time = z.iso.datetime(), TimeIn = z.iso.datetime({ offset: true });
const Ref = z.object({ id: Id, name: z.string() });

const ErrorBody = out('Error', 'Error response. `code` is stable and meant for programs; `error` is a German text for humans and may change. Values for placeholders are added as extra fields (for example `max`).',
  z.object({ code: z.string(), error: z.string(), issues: z.array(z.object({ path: z.string(), message: z.string() })).optional().describe('Only for `invalid`: which input was rejected and why') }).catchall(z.unknown()));
const Me = out('Me', 'The API key in use, its person and its project.', z.object({
  key: z.object({ id: Id, name: z.string(), expiresAt: Time.nullable().describe('null = no expiry'), canDelete: z.boolean() }),
  user: Ref.extend({ service: z.boolean().describe('true = the key belongs to a service account (managed by the project lead in Pinak) instead of a person') }), project: Ref, requestsPerMinute: z.number().int().describe('Limit per key'), pinakVersion: z.string() }));
const BoardSummary = out('BoardSummary', 'A board the key can access.', z.object({ id: Id, name: z.string(), projectId: Id, projectName: z.string(), role: z.enum(['viewer', 'editor']).describe('Access of the key: viewer = read only, editor = may change cards') }));
const List = out('List', 'A list of a board. Cards in a list with `done: true` count as done.', z.object({ id: Id, name: z.string(), position: z.number(), done: z.boolean() }));
const Label = out('Label', 'A label of a board.', z.object({ id: Id, name: z.string(), color: z.string(), groupId: Id.nullable() }));
const LabelGroup = out('LabelGroup', 'A group of labels. From an exclusive group a card carries at most one label.', z.object({ id: Id, name: z.string(), exclusive: z.boolean() }));
const Member = out('Member', 'A person or service account with access to the board. Service accounts cannot be assigned to cards.', z.object({ id: Id, name: z.string(), role: z.enum(['viewer', 'editor', 'lead']), service: z.boolean() }));
const Board = out('Board', 'A board with its lists, labels and people (without cards: see /boards/{id}/cards).', z.object({
  id: Id, name: z.string(), projectId: Id, role: z.enum(['viewer', 'editor']), url: z.string(), lists: z.array(List), labels: z.array(Label), labelGroups: z.array(LabelGroup), members: z.array(Member) }));
const ChecklistItem = z.object({ id: Id, text: z.string(), done: z.boolean() });
const Checklist = out('Checklist', 'A checklist on a card.', z.object({ id: Id, title: z.string(), items: z.array(ChecklistItem) }));
const Attachment = out('Attachment', 'An attachment of a card (metadata only).', z.object({ id: Id, name: z.string(), mimeType: z.string(), size: z.number().int(), onCard: z.boolean().describe('Image shown on the card in the board'), createdAt: Time }));
const Card = out('Card', 'A card.', z.object({
  id: Id, boardId: Id, listId: Id, title: z.string(), description: z.string().describe('HTML (sanitized): p, br, strong, em, s, code, pre, blockquote, ul, ol, li, h3–h5, a, hr, table'),
  position: z.number().describe('Order within the list (ascending)'), due: Time.nullable(), done: z.boolean(), doneAt: Time.nullable(), archived: z.boolean().describe('Archived cards are read only until unarchived'), archivedAt: Time.nullable(),
  labels: z.array(Id).describe('Label ids (see Board.labels)'), members: z.array(Id).describe('Assigned people (see Board.members)'), checklists: z.array(Checklist), attachments: z.array(Attachment), commentCount: z.number().int(),
  createdAt: Time, updatedAt: Time.describe('Last change of the card, its labels, people, checklists or attachments'), version: z.string().describe('Changes whenever title or description change; send as If-Match to detect conflicting edits'),
  url: z.string().describe('Link to the card in Pinak'),
  externalId: z.string().nullable().describe('Id given by another system when the card was created (see createCard and reportEvent); null = none') }));
const Comment = out('Comment', 'A comment on a card (plain text, shown with Markdown formatting in Pinak).', z.object({ id: Id, cardId: Id, author: Ref.nullable().describe('null = account deleted'), text: z.string(), createdAt: Time, editedAt: Time.nullable() }));
const SearchHit = out('SearchHit', 'A card found by the search.', z.object({ id: Id, title: z.string(), boardId: Id, boardName: z.string(), listName: z.string(), excerpt: z.string().nullable(), archived: z.boolean(), inComment: z.boolean().describe('At least one word only appears in a comment') }));
const page = <T extends z.ZodType>(id: string, what: string, item: T) => out(id, `A page of ${what}. Pass \`next\` as \`cursor\` to get the following page; null = last page.`, z.object({ items: z.array(item), next: z.string().nullable() }));
const BoardPage = page('BoardPage', 'boards', BoardSummary), CardPage = page('CardPage', 'cards', Card), CommentPage = page('CommentPage', 'comments', Comment), SearchPage = page('SearchPage', 'search hits', SearchHit);

const Format = z.enum(['html', 'markdown', 'text']).describe('Format of `description`: html (default, sanitized), markdown (GitHub flavoured) or text (paragraphs, line breaks, links)');
const Ids = z.array(Id).max(50);
const CardCreate = inp('CardCreate', 'A new card.', z.object({
  listId: Id, title: z.string().trim().min(1).max(500), description: z.string().max(100000).optional(), descriptionFormat: Format.optional(), due: TimeIn.nullable().optional(),
  labels: Ids.optional().describe('Label ids of the board'), members: Ids.optional().describe('People of the board to assign'), position: z.enum(['top', 'bottom']).optional().describe('Default bottom'),
  externalId: z.string().trim().min(1).max(200).optional().describe('Your own id for the card (shown in Pinak, filter with listCards); cannot be changed later') }));
const CardUpdate = inp('CardUpdate', 'Changes to a card; only the given fields change. `labels` and `members` replace the whole set. Moving into a list with `done: true` marks the card done, moving out marks it open; `done` alone moves it to or from that list if the board has one.', z.object({
  title: z.string().trim().min(1).max(500).optional(), description: z.string().max(100000).optional(), descriptionFormat: Format.optional(), due: TimeIn.nullable().optional(), done: z.boolean().optional(),
  listId: Id.optional().describe('Move to this list of the same board'), position: z.enum(['top', 'bottom']).optional().describe('Place at the top or bottom of the (new) list; default when moving: bottom'),
  labels: Ids.optional(), members: Ids.optional() }));
const CommentCreate = inp('CommentCreate', 'A new comment.', z.object({ text: z.string().trim().min(1).max(COMMENT_MAX) }));
const EventReport = inp('EventReport', 'An incident reported by another system (for example a monitoring tool). Reports with the same `key` belong to the same open card of the board.', z.object({
  key: z.string().trim().min(1).max(200).describe('Your id of the incident, for example the name of the monitor; becomes the externalId of the card'),
  status: z.enum(['open', 'resolved']).describe('open = incident (again), resolved = incident is over'),
  title: z.string().trim().min(1).max(500).optional().describe('Title of a new card (default: key); ignored for existing cards'),
  text: z.string().max(100000).optional().describe('open: description of a new card; resolved: added to the comment on the card'), textFormat: Format.optional().describe('Format of `text` (see descriptionFormat)'),
  listId: Id.optional().describe('List for a new card (default: the first list that is not a done list)'),
  labels: Ids.optional().describe('Labels of a new card'), members: Ids.optional().describe('People to assign to a new card'),
  onResolve: z.enum(['comment', 'done', 'archive']).optional().describe('What resolved does besides the comment: comment (default, nothing else), done (mark done, moves into the done list if the board has one) or archive') }));
const EventResult = out('EventResult', 'What the report did.', z.object({
  action: z.enum(['created', 'updated', 'resolved', 'ignored']).describe('created = new card; updated = card was already open, the repeat is counted in a comment (at most one comment per 30 minutes); resolved = comment and onResolve done; ignored = resolved without an open card'),
  card: Card.nullable().describe('The card (null for ignored)') }));
const Cursor = z.string().max(300).optional().describe('`next` of the previous page');
const Archived = (def: 'exclude' | 'include') => z.enum(['exclude', 'include', 'only']).default(def).describe(`Archived cards: exclude, include or only (default ${def})`);
const CardQuery = z.object({
  list: Id.optional().describe('Only cards in this list'), externalId: z.string().max(200).optional().describe('Only cards with this externalId'), label: Id.optional().describe('Only cards with this label'), member: Id.optional().describe('Only cards assigned to this person'),
  done: z.enum(['true', 'false']).optional(), dueBefore: TimeIn.optional(), dueAfter: TimeIn.optional(), updatedSince: TimeIn.optional().describe('Only cards changed at or after this time (for syncing)'),
  archived: Archived('exclude'), limit: z.coerce.number().int().min(1).max(200).default(50), cursor: Cursor });
const SearchQuery = z.object({ q: z.string().trim().min(1).max(200).describe('Words; all must appear in title, description or a comment'), boardId: Id.optional(), archived: Archived('include'), limit: z.coerce.number().int().min(1).max(25).default(25), cursor: Cursor });
const PageQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), cursor: Cursor });

// ---------- Hilfen ----------
class Fail extends Error { constructor(public status: number, public body: object, public retry?: string) { super(); } }
function fail(status: number, code: Code, vars?: Record<string, string | number>): never { throw new Fail(status, err(code, vars)); }
const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
const version = (title: string, description: string) => createHash('sha256').update(title + '\u0000' + description).digest('hex').slice(0, 16);
// Idempotency-Key: dieselbe Kennung desselben Schlüssels ergibt immer dieselbe Kennung der Karte bzw. des Kommentars (kein Speicher nötig; Version 8 nach RFC 9562)
const idemId = (keyId: string, kind: string, idem: string) => { const h = createHash('sha256').update(`pinak-v1:${kind}:${keyId}:${idem}`).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const idemOf = (req: FastifyRequest) => { const v = req.headers['idempotency-key']; if (v === undefined) return undefined; if (typeof v !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(v)) throw new Fail(400, { ...err('invalid'), issues: [{ path: 'header.Idempotency-Key', message: '1–200 visible ASCII characters' }] }); return v; };
const descOf = (d: string, f?: 'html' | 'markdown' | 'text') => f === 'markdown' ? markdownToHtml(d) : f === 'text' ? (d.trim() ? textHtml(d.replace(/\r\n?/g, '\n').trim()) : '') : d;
const encCursor = (v: unknown[]) => Buffer.from(JSON.stringify(v)).toString('base64url');
const decCursor = (c: string | undefined, check: (v: any) => boolean) => {
  if (c === undefined) return null;
  try { const v = JSON.parse(Buffer.from(c, 'base64url').toString()); if (Array.isArray(v) && check(v)) return v; } catch { /* unten */ }
  throw new Fail(400, { ...err('invalid'), issues: [{ path: 'query.cursor', message: 'Invalid cursor' }] });
};
const cursorOk = (v: any[]) => v.length === 2 && typeof v[0] === 'string' && !Number.isNaN(Date.parse(v[0])) && Id.safeParse(v[1]).success;

// interner Aufruf einer bestehenden Route mit demselben Schlüssel; Ablehnungen (4xx) gehen unverändert weiter, 5xx wird ein Fehler (Protokoll, 500 ohne Details)
const call = async (req: FastifyRequest, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) => (await callR(req, method, url, body)).json;
// wie call, mit den Kopfzeilen der Antwort
const callR = async (req: FastifyRequest, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) => {
  const r = await app.inject({ method, url, headers: { authorization: req.headers.authorization!, 'x-pinak-internal': INTERNAL, 'x-pinak-via': 'v1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, payload: body === undefined ? undefined : JSON.stringify(body), remoteAddress: req.ip });
  const json = r.body ? (() => { try { return JSON.parse(r.body); } catch { return undefined; } })() : undefined;
  if (r.statusCode >= 500) throw new Error(`interner Aufruf ${method} ${url}: ${r.statusCode}`);
  if (r.statusCode >= 400) throw new Fail(r.statusCode, json ?? err('invalid'), r.headers['retry-after'] as string | undefined);
  return { json, headers: r.headers };
};
// Karte (nicht im Papierkorb) mit Board; min = Mindeststufe, write = archivierte Karten abweisen
const cardRef = async (req: FastifyRequest, id: string, min: number, write = false) => {
  const r = (await pool.query(Q.card, [id])).rows[0];
  if (!r || !(await can(r.b, req, min))) fail(404, 'not-found');
  if (write && r.arch) fail(409, 'archived');
  return r.b as string;
};
// Labels und Personen vorab prüfen, damit nichts halb geschrieben wird
const checkRefs = async (board: string, labels?: string[], members?: string[]) => {
  if (labels?.length) {
    const rows = (await pool.query('SELECT l.id, l.group_id g, lg.name gname, lg.exclusive ex FROM labels l LEFT JOIN label_groups lg ON lg.id=l.group_id WHERE l.board_id=$1 AND l.id = ANY($2::uuid[])', [board, labels])).rows;
    if (rows.length !== labels.length) fail(400, 'label-other-board');
    const seen = new Map<string, number>(); for (const r of rows) if (r.ex) seen.set(r.g, (seen.get(r.g) ?? 0) + 1);
    for (const r of rows) if (r.ex && seen.get(r.g)! > 1) fail(400, 'label-group', { group: r.gname });
  }
  for (const u of members ?? []) { if (!(await canUser(board, u, 1))) fail(400, 'not-member'); if (await isService(u)) fail(400, 'service-not-assignable'); }
};
const uniq = (a?: string[]) => (a ? [...new Set(a)] : undefined);

const CARD_SQL = `SELECT c.id, l.board_id, c.list_id, c.title, c.description, c.pos, c.due, c.due_done, c.done_at, c.archived_at, c.created_at, c.updated_at, c.external_id,
    COALESCE((SELECT array_agg(x.label_id::text ORDER BY x.label_id) FROM card_labels x WHERE x.card_id=c.id), '{}') labels,
    COALESCE((SELECT array_agg(x.user_id::text ORDER BY x.user_id) FROM card_members x WHERE x.card_id=c.id), '{}') members,
    (SELECT count(*)::int FROM comments x WHERE x.card_id=c.id AND x.deleted_at IS NULL) comments
  FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id = ANY($1::uuid[]) AND c.deleted_at IS NULL`;
// Karten in der Reihenfolge der Kennungen (fehlende fallen weg), mit Checklisten und Anhängen in je einer Abfrage
const cardsById = async (ids: string[]): Promise<z.infer<typeof Card>[]> => {
  if (!ids.length) return [];
  const rows = new Map((await pool.query(CARD_SQL, [ids])).rows.map(r => [r.id, r]));
  const chk = (await pool.query(`SELECT k.card_id, k.id, k.title, COALESCE(json_agg(json_build_object('id', i.id, 'text', i.text, 'done', i.done) ORDER BY i.pos, i.id) FILTER (WHERE i.id IS NOT NULL), '[]') items
    FROM checklists k LEFT JOIN checklist_items i ON i.checklist_id=k.id WHERE k.card_id = ANY($1::uuid[]) GROUP BY k.id ORDER BY k.pos, k.id`, [ids])).rows;
  const att = (await pool.query('SELECT card_id, id, name, mime, size, on_card, created_at FROM attachments WHERE card_id = ANY($1::uuid[]) ORDER BY created_at, id', [ids])).rows;
  return ids.filter(id => rows.has(id)).map(id => {
    const c = rows.get(id);
    return { id, boardId: c.board_id, listId: c.list_id, title: c.title, description: c.description, position: c.pos, due: iso(c.due), done: c.due_done, doneAt: iso(c.done_at), archived: !!c.archived_at, archivedAt: iso(c.archived_at),
      labels: c.labels, members: c.members, checklists: chk.filter(k => k.card_id === id).map(k => ({ id: k.id, title: k.title, items: k.items })),
      attachments: att.filter(a => a.card_id === id).map(a => ({ id: a.id, name: a.name, mimeType: a.mime, size: a.size, onCard: a.on_card, createdAt: iso(a.created_at)! })),
      commentCount: c.comments, createdAt: iso(c.created_at)!, updatedAt: iso(c.updated_at)!, version: version(c.title, c.description), url: `${BASE}/b/${c.board_id}?karte=${id}`, externalId: c.external_id };
  });
};
const oneCard = async (id: string) => (await cardsById([id]))[0] ?? fail(404, 'not-found');
const COMMENT_SQL = `SELECT cm.id, cm.card_id, cm.user_id, u.name, cm.body, cm.created_at, cm.edited_at, cm.created_at::text cur FROM comments cm LEFT JOIN users u ON u.id=cm.user_id`;
const commentOut = (r: any): z.infer<typeof Comment> => ({ id: r.id, cardId: r.card_id, author: r.user_id ? { id: r.user_id, name: r.name } : null, text: r.body, createdAt: iso(r.created_at)!, editedAt: iso(r.edited_at) });

// Karte anlegen über die bestehenden Routen (Labels und Personen vorher mit checkRefs prüfen)
type NewCard = { listId: string; title: string; description?: string; descriptionFormat?: 'html' | 'markdown' | 'text'; due?: string | null; labels?: string[]; members?: string[]; position?: 'top' | 'bottom'; externalId?: string };
// existed: die Kennung war schon vergeben (zweite von parallelen Anfragen mit demselben Idempotency-Key); dann nichts weiter setzen, die erste Anfrage tut das
const newCard = async (req: FastifyRequest, p: NewCard, cid?: string): Promise<{ id: string; existed: boolean }> => {
  const { id, existed } = await call(req, 'POST', `/api/lists/${p.listId}/cards`, { title: p.title, ...(cid ? { id: cid } : {}), ...(p.position === 'top' ? { top: true } : {}), ...(p.externalId ? { externalId: p.externalId } : {}) });
  if (existed) return { id, existed: true };
  const desc = p.description !== undefined ? descOf(p.description, p.descriptionFormat) : '';
  if (desc || p.due) await call(req, 'PATCH', `/api/cards/${id}`, { ...(desc ? { description: desc } : {}), ...(p.due ? { due: p.due } : {}) });
  for (const l of p.labels ?? []) await call(req, 'PUT', `/api/cards/${id}/labels/${l}`);
  for (const u of p.members ?? []) await call(req, 'PUT', `/api/cards/${id}/members/${u}`);
  return { id, existed: false };
};

// Vorfälle: Meldungen je Board und Kennung nacheinander (ein Prozess; zwei gleichzeitige „open“ ergeben so nur eine Karte)
const locks = new Map<string, Promise<unknown>>();
const serial = async <T>(k: string, f: () => Promise<T>): Promise<T> => {
  const run = (locks.get(k) ?? Promise.resolve()).then(f, f), tail = run.catch(() => undefined); locks.set(k, tail);
  try { return await run; } finally { if (locks.get(k) === tail) locks.delete(k); }
};
const hhmm = (d: Date) => new Intl.DateTimeFormat('de-AT', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit' }).format(d);
// Text für einen Kommentar: Markdown und Text bleiben (Kommentare zeigen Markdown), HTML ohne Tags
const plainOf = (t: string, f?: 'html' | 'markdown' | 'text') => (f === 'markdown' || f === 'text' ? t : sanitizeHtml(t.replace(/<\/(p|h\d|li|pre|blockquote|tr)>|<br\s*\/?>/gi, '$&\n'), { allowedTags: [], allowedAttributes: {} })
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')).replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
// erneut gemeldet: höchstens ein Kommentar je 30 Minuten, weitere Meldungen erhöhen den Zähler darin (ohne „bearbeitet“, Echtzeit über notify)
const repeated = async (req: FastifyRequest, board: string, card: string) => {
  const r = (await pool.query(`SELECT e.comment_id, e.n, e.first_at FROM event_repeats e JOIN comments cm ON cm.id=e.comment_id AND cm.deleted_at IS NULL
    WHERE e.card_id=$1 AND cm.created_at > now() - interval '30 minutes'`, [card])).rows[0];
  if (r) {
    const n = r.n + 1;
    await pool.query('UPDATE comments SET body=$2 WHERE id=$1', [r.comment_id, say(tr().EVENT.repeatedN, { n, from: hhmm(r.first_at), to: hhmm(new Date()) })]);
    await pool.query('UPDATE event_repeats SET n=$2 WHERE card_id=$1', [card, n]); notify(board); return;
  }
  const cid = randomUUID();
  await call(req, 'POST', `/api/cards/${card}/comments`, { id: cid, body: say(tr().EVENT.repeated1, { time: hhmm(new Date()) }) });
  await pool.query('INSERT INTO event_repeats(card_id, comment_id, n) VALUES($1,$2,1) ON CONFLICT (card_id) DO UPDATE SET comment_id=EXCLUDED.comment_id, n=1, first_at=now()', [card, cid]);
};

// ---------- Routen ----------
type Input = { params: Record<string, string>; query: any; body: any };
type Result = [status: number, body?: unknown];
type Route = { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; op: string; tag: string; summary: string; description?: string; query?: z.ZodObject<any>; body?: z.ZodObject<any>; headers?: ('idempotency' | 'ifMatch')[];
  ok: { status: number; schema?: z.ZodType; description: string }; errors: number[]; run: (req: FastifyRequest, reply: FastifyReply, i: Input) => Promise<Result> };

const ROUTES: Route[] = [
  { method: 'GET', path: '/me', op: 'getMe', tag: 'Key', summary: 'The API key in use', description: 'Also suited as a heartbeat: fails with 401 once the key is revoked, expired or blocked.', ok: { status: 200, schema: Me, description: 'Key, person and project' }, errors: [],
    run: async req => {
      const r = (await pool.query('SELECT k.id, k.name, k.expires_at, k.can_delete, u.id uid, u.name uname, u.service_project IS NOT NULL svc, p.id pid, p.name pname FROM api_keys k JOIN users u ON u.id=k.user_id JOIN projects p ON p.id=k.project_id WHERE k.id=$1', [req.key!.id])).rows[0];
      return [200, { key: { id: r.id, name: r.name, expiresAt: iso(r.expires_at), canDelete: r.can_delete }, user: { id: r.uid, name: r.uname, service: r.svc }, project: { id: r.pid, name: r.pname }, requestsPerMinute: API_V1_LIMIT, pinakVersion: APP_VERSION }];
    } },
  { method: 'GET', path: '/boards', op: 'listBoards', tag: 'Boards', summary: 'Boards of the key’s project', ok: { status: 200, schema: BoardPage, description: 'All boards the key can access (one page)' }, errors: [],
    run: async req => [200, { items: (await call(req, 'GET', '/api/boards')).map((b: any) => ({ id: b.id, name: b.name, projectId: b.projectId, projectName: b.projectName, role: b.role })), next: null }] },
  { method: 'GET', path: '/boards/{id}', op: 'getBoard', tag: 'Boards', summary: 'A board with lists, labels and people', ok: { status: 200, schema: Board, description: 'The board' }, errors: [404],
    run: async (req, _r, { params }) => {
      const id = params.id, level = await levelOf(id, req); if (level < 1) fail(404, 'not-found');
      const b = (await pool.query('SELECT id, name, project_id FROM boards WHERE id=$1', [id])).rows[0];
      const lists = (await pool.query('SELECT id, name, pos, done FROM lists WHERE board_id=$1 AND deleted_at IS NULL ORDER BY pos, id', [id])).rows;
      const labels = (await pool.query('SELECT l.id, l.name, l.color, l.group_id FROM labels l LEFT JOIN label_groups g ON g.id=l.group_id WHERE l.board_id=$1 ORDER BY g.pos NULLS LAST, g.id, l.pos NULLS LAST, l.name, l.id', [id])).rows;
      const groups = (await pool.query('SELECT id, name, exclusive FROM label_groups WHERE board_id=$1 ORDER BY pos, id', [id])).rows;
      // wie GET /api/boards/:id: wirksame Projektleitung und die Einträge des Boards, ohne E-Mail (Schlüssel haben höchstens Stufe 2)
      const members = (await pool.query(`SELECT u.id, u.name, x.role, u.service_project IS NOT NULL service FROM (
          SELECT pm.user_id, 'lead' role FROM project_members pm JOIN users lu ON lu.id=pm.user_id JOIN boards b ON b.project_id=pm.project_id WHERE b.id=$1 AND pm.role='lead' AND lu.can_lead
          UNION ALL SELECT m.user_id, m.role FROM members m WHERE m.board_id=$1 AND board_level($1, m.user_id) < 3) x JOIN users u ON u.id=x.user_id ORDER BY u.name, u.id`, [id])).rows;
      return [200, { id, name: b.name, projectId: b.project_id, role: ROLE_OF[level], url: `${BASE}/b/${id}`, lists: lists.map(l => ({ id: l.id, name: l.name, position: l.pos, done: l.done })),
        labels: labels.map(l => ({ id: l.id, name: l.name, color: l.color, groupId: l.group_id })), labelGroups: groups, members }];
    } },
  { method: 'GET', path: '/boards/{id}/cards', op: 'listCards', tag: 'Cards', summary: 'Cards of a board', description: 'Sorted by `updatedAt` (oldest change first), so `updatedSince` plus paging fetches every change once. Cards in the trash are never included.', query: CardQuery,
    ok: { status: 200, schema: CardPage, description: 'A page of cards' }, errors: [400, 404],
    run: async (req, _r, { params, query: q }) => {
      const id = params.id; if (!(await can(id, req, 1))) fail(404, 'not-found');
      const at = decCursor(q.cursor, cursorOk);
      const args: unknown[] = [id], w: string[] = [], add = (v: unknown) => { args.push(v); return `$${args.length}`; };
      w.push({ exclude: 'c.archived_at IS NULL', include: 'true', only: 'c.archived_at IS NOT NULL' }[q.archived as 'exclude']);
      if (q.list) w.push(`c.list_id = ${add(q.list)}`);
      if (q.externalId !== undefined) w.push(`c.external_id = ${add(q.externalId)}`);
      if (q.label) w.push(`EXISTS (SELECT 1 FROM card_labels x WHERE x.card_id=c.id AND x.label_id=${add(q.label)})`);
      if (q.member) w.push(`EXISTS (SELECT 1 FROM card_members x WHERE x.card_id=c.id AND x.user_id=${add(q.member)})`);
      if (q.done) w.push(q.done === 'true' ? 'c.due_done' : 'NOT c.due_done');
      if (q.dueBefore) w.push(`c.due < ${add(q.dueBefore)}::timestamptz`);
      if (q.dueAfter) w.push(`c.due >= ${add(q.dueAfter)}::timestamptz`);
      if (q.updatedSince) w.push(`c.updated_at >= ${add(q.updatedSince)}::timestamptz`);
      if (at) w.push(`(c.updated_at, c.id) > (${add(at[0])}::timestamptz, ${add(at[1])}::uuid)`);
      const rows = (await pool.query(`SELECT c.id, c.updated_at::text cur FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.deleted_at IS NULL AND ${w.join(' AND ')} ORDER BY c.updated_at, c.id LIMIT ${q.limit + 1}`, args)).rows;
      const more = rows.length > q.limit, page = rows.slice(0, q.limit), last = page.at(-1);
      return [200, { items: await cardsById(page.map(r => r.id)), next: more && last ? encCursor([last.cur, last.id]) : null }];
    } },
  { method: 'GET', path: '/cards/{id}', op: 'getCard', tag: 'Cards', summary: 'A card', description: 'The ETag header carries the version (see If-Match on update).', ok: { status: 200, schema: Card, description: 'The card' }, errors: [404],
    run: async (req, reply, { params }) => { await cardRef(req, params.id, 1); const c = await oneCard(params.id); reply.header('etag', `"${c.version}"`); return [200, c]; } },
  { method: 'POST', path: '/cards', op: 'createCard', tag: 'Cards', summary: 'Create a card', description: 'With an Idempotency-Key the same request (same key, same Idempotency-Key) never creates a second card: it returns the existing card with status 200 and the header `Idempotent-Replayed: true`.',
    body: CardCreate, headers: ['idempotency'], ok: { status: 201, schema: Card, description: 'The new card (Location header: its address)' }, errors: [400, 403, 404, 409],
    run: async (req, reply, { body: p }) => {
      const b = await boardOfList(p.listId); if (!b || !(await can(b, req, 2))) fail(404, 'not-found');
      const labels = uniq(p.labels), members = uniq(p.members); await checkRefs(b!, labels, members);
      const idem = idemOf(req), cid = idem ? idemId(req.key!.id, 'card', idem) : undefined;
      if (cid) {
        const ex = (await pool.query('SELECT l.board_id b, c.deleted_at FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id=$1', [cid])).rows[0];
        if (ex) { if (ex.b !== b || ex.deleted_at) fail(409, 'idempotency-used'); reply.header('idempotent-replayed', 'true'); return [200, await oneCard(cid)]; }
      }
      const { id, existed } = await newCard(req, { ...p, labels, members }, cid);
      if (existed) { reply.header('idempotent-replayed', 'true'); return [200, await oneCard(id)]; } // parallel: nur eine Anfrage legt an (atomar über die Kennung), die anderen gelten als Wiederholung
      reply.header('location', `/api/v1/cards/${id}`); return [201, await oneCard(id)];
    } },
  { method: 'PATCH', path: '/cards/{id}', op: 'updateCard', tag: 'Cards', summary: 'Change a card', description: 'With If-Match (the `version` of the card) the change is rejected with 412 if title or description were changed in the meantime; checked atomically when title or description are part of the change. Other fields: last write wins.',
    body: CardUpdate, headers: ['ifMatch'], ok: { status: 200, schema: Card, description: 'The changed card' }, errors: [400, 404, 409, 412],
    run: async (req, _r, { params, body: p }) => {
      const id = params.id, b = await cardRef(req, id, 2, true);
      const cur = (await pool.query('SELECT title, description, list_id FROM cards WHERE id=$1', [id])).rows[0];
      if (p.listId && (await boardOfList(p.listId)) !== b) fail(400, 'list-other-board');
      const labels = uniq(p.labels), members = uniq(p.members); await checkRefs(b, labels, members);
      const tag = req.headers['if-match'], want = typeof tag === 'string' ? tag.replace(/^W\//, '').replace(/^"|"$/g, '') : undefined;
      if (want !== undefined && want !== version(cur.title, cur.description)) fail(412, 'version-mismatch', { version: version(cur.title, cur.description) });
      const body: Record<string, unknown> = {};
      if (p.title !== undefined) body.title = p.title;
      if (p.description !== undefined) body.description = descOf(p.description, p.descriptionFormat);
      if (p.due !== undefined) body.due = p.due;
      if (p.done !== undefined) body.dueDone = p.done;
      const to = p.listId ?? cur.list_id;
      if (p.listId !== undefined) body.listId = p.listId;
      if (p.position !== undefined || (p.listId !== undefined && p.listId !== cur.list_id)) {
        const top = p.position === 'top';
        body.pos = Number((await pool.query(`SELECT COALESCE(${top ? 'min(pos)' : 'max(pos)'}, 0) ${top ? '-' : '+'} 1024 m FROM cards WHERE list_id=$1 AND id<>$2 AND deleted_at IS NULL`, [to, id])).rows[0].m);
        body.listId = to;
      }
      // If-Match: die Version umfasst beide Felder, die Route vergleicht aber nur geänderte; darum das andere mit dem gelesenen Wert mitschicken (ändert nichts, wird aber atomar mitgeprüft)
      if (want !== undefined && (body.title !== undefined || body.description !== undefined)) { body.title ??= cur.title; body.description ??= cur.description; body.base = { title: cur.title, description: cur.description }; }
      if (Object.keys(body).length) {
        try { await call(req, 'PATCH', `/api/cards/${id}`, body); } catch (e) {
          if (e instanceof Fail && e.status === 409 && (e.body as any).code === 'conflict') { const n = (await pool.query('SELECT title, description FROM cards WHERE id=$1', [id])).rows[0]; fail(412, 'version-mismatch', { version: version(n.title, n.description) }); }
          throw e;
        }
      }
      if (labels || members) {
        const have = (await cardsById([id]))[0];
        // erst entfernen, dann setzen (eine exklusive Gruppe tauscht sonst über pruneGroup in der falschen Reihenfolge)
        for (const l of labels ? have.labels.filter(x => !labels.includes(x)) : []) await call(req, 'DELETE', `/api/cards/${id}/labels/${l}`);
        for (const l of labels ? labels.filter(x => !have.labels.includes(x)) : []) await call(req, 'PUT', `/api/cards/${id}/labels/${l}`);
        for (const u of members ? have.members.filter(x => !members.includes(x)) : []) await call(req, 'DELETE', `/api/cards/${id}/members/${u}`);
        for (const u of members ? members.filter(x => !have.members.includes(x)) : []) await call(req, 'PUT', `/api/cards/${id}/members/${u}`);
      }
      return [200, await oneCard(id)];
    } },
  { method: 'DELETE', path: '/cards/{id}', op: 'deleteCard', tag: 'Cards', summary: 'Move a card to the trash', description: 'Only with a key that allows deleting. The card can be restored in Pinak for some time.', ok: { status: 204, description: 'Moved to the trash' }, errors: [403, 404],
    run: async (req, _r, { params }) => { await cardRef(req, params.id, 2); await call(req, 'DELETE', `/api/cards/${params.id}`); return [204]; } },
  { method: 'POST', path: '/cards/{id}/archive', op: 'archiveCard', tag: 'Cards', summary: 'Archive a card', description: 'The card leaves the board but stays readable; archived cards cannot be changed until unarchived.', ok: { status: 200, schema: Card, description: 'The archived card' }, errors: [404, 409],
    run: async (req, _r, { params }) => { await cardRef(req, params.id, 2); await call(req, 'POST', `/api/cards/${params.id}/archive`); return [200, await oneCard(params.id)]; } },
  { method: 'POST', path: '/cards/{id}/unarchive', op: 'unarchiveCard', tag: 'Cards', summary: 'Bring an archived card back', description: 'It returns to the top of its former list (or the first list if that is gone).', ok: { status: 200, schema: Card, description: 'The card' }, errors: [404, 409],
    run: async (req, _r, { params }) => { await cardRef(req, params.id, 2); await call(req, 'POST', `/api/cards/${params.id}/unarchive`); return [200, await oneCard(params.id)]; } },
  { method: 'GET', path: '/cards/{id}/comments', op: 'listComments', tag: 'Comments', summary: 'Comments of a card', description: 'Newest first.', query: PageQuery, ok: { status: 200, schema: CommentPage, description: 'A page of comments' }, errors: [400, 404],
    run: async (req, _r, { params, query: q }) => {
      await cardRef(req, params.id, 1);
      const at = decCursor(q.cursor, cursorOk);
      const rows = (await pool.query(`${COMMENT_SQL} WHERE cm.card_id=$1 AND cm.deleted_at IS NULL AND ($2::timestamptz IS NULL OR (cm.created_at, cm.id) < ($2::timestamptz, $3::uuid)) ORDER BY cm.created_at DESC, cm.id DESC LIMIT ${q.limit + 1}`, [params.id, at?.[0] ?? null, at?.[1] ?? null])).rows;
      const more = rows.length > q.limit, page = rows.slice(0, q.limit), last = page.at(-1);
      return [200, { items: page.map(commentOut), next: more && last ? encCursor([last.cur, last.id]) : null }];
    } },
  { method: 'POST', path: '/cards/{id}/comments', op: 'createComment', tag: 'Comments', summary: 'Write a comment', description: 'Plain text; Markdown is shown formatted in Pinak. Written in the name of the key’s person. Idempotency-Key works as for cards.', body: CommentCreate, headers: ['idempotency'],
    ok: { status: 201, schema: Comment, description: 'The new comment' }, errors: [400, 404, 409],
    run: async (req, reply, { params, body: p }) => {
      await cardRef(req, params.id, 2, true);
      const idem = idemOf(req), cid = idem ? idemId(req.key!.id, 'comment', idem) : randomUUID();
      if (idem) {
        const ex = (await pool.query('SELECT card_id, deleted_at FROM comments WHERE id=$1', [cid])).rows[0];
        if (ex) { if (ex.card_id !== params.id || ex.deleted_at) fail(409, 'idempotency-used'); reply.header('idempotent-replayed', 'true'); return [200, commentOut((await pool.query(`${COMMENT_SQL} WHERE cm.id=$1`, [cid])).rows[0])]; }
      }
      const r = await callR(req, 'POST', `/api/cards/${params.id}/comments`, { id: cid, body: p.text });
      if (r.headers['x-pinak-existed']) { reply.header('idempotent-replayed', 'true'); return [200, commentOut((await pool.query(`${COMMENT_SQL} WHERE cm.id=$1`, [cid])).rows[0])]; }
      return [201, commentOut((await pool.query(`${COMMENT_SQL} WHERE cm.id=$1`, [cid])).rows[0])];
    } },
  { method: 'POST', path: '/boards/{id}/events', op: 'reportEvent', tag: 'Events', summary: 'Report an incident (open or resolved)',
    description: 'For monitoring and similar sources that send the same event repeatedly. An open card is a card with `externalId` = `key` in this board that is not done, archived or in the trash and has not been resolved. ' +
      'open without an open card: new card (201). open with an open card: no second card; the repeat is counted in a comment (200, `updated`). resolved with an open card: comment, then `onResolve` (200, `resolved`). resolved without one: nothing (200, `ignored`). ' +
      'After resolving (with any `onResolve`, also `comment`), the next open creates a new card. Reports with the same key are handled one after another.',
    body: EventReport, ok: { status: 201, schema: EventResult, description: 'A new card was created (`created`)' }, errors: [400, 404, 409],
    run: async (req, reply, { params, body: p }) => {
      const b = params.id; if (!(await can(b, req, 2))) fail(404, 'not-found');
      if (p.listId) {
        const l = (await pool.query('SELECT board_id, done FROM lists WHERE id=$1 AND deleted_at IS NULL', [p.listId])).rows[0];
        if (!l || l.board_id !== b) fail(400, 'list-other-board');
        if (l.done) fail(400, 'event-done-list');
      }
      const labels = uniq(p.labels), members = uniq(p.members);
      return serial(`${b}\u0000${p.key}`, async (): Promise<Result> => {
        const open: string | undefined = (await pool.query(`SELECT c.id FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.external_id=$2 AND l.board_id=$1
          AND c.deleted_at IS NULL AND c.archived_at IS NULL AND NOT c.due_done AND c.event_resolved_at IS NULL ORDER BY c.created_at DESC, c.id LIMIT 1`, [b, p.key])).rows[0]?.id;
        if (p.status === 'open') {
          if (open) { await repeated(req, b, open); return [200, { action: 'updated', card: await oneCard(open) }]; }
          await checkRefs(b, labels, members);
          const list = p.listId ?? (await pool.query('SELECT id FROM lists WHERE board_id=$1 AND deleted_at IS NULL AND NOT done ORDER BY pos, id LIMIT 1', [b])).rows[0]?.id;
          if (!list) fail(409, 'event-no-list');
          const { id } = await newCard(req, { listId: list, title: p.title ?? p.key.slice(0, 500), description: p.text, descriptionFormat: p.textFormat, labels, members, externalId: p.key });
          reply.header('location', `/api/v1/cards/${id}`); return [201, { action: 'created', card: await oneCard(id) }];
        }
        if (!open) return [200, { action: 'ignored', card: null }];
        const text = p.text ? plainOf(p.text, p.textFormat).slice(0, COMMENT_MAX - 200) : '';
        await call(req, 'POST', `/api/cards/${open}/comments`, { body: text ? say(tr().EVENT.resolvedText, { text }) : tr().EVENT.resolved });
        // ab hier kein offener Vorfall mehr, auch wenn die Karte offen bleibt (comment) oder später wieder geöffnet wird: das nächste open legt eine neue Karte an
        await pool.query('UPDATE cards SET event_resolved_at=now() WHERE id=$1', [open]); await pool.query('DELETE FROM event_repeats WHERE card_id=$1', [open]);
        if (p.onResolve === 'done') await call(req, 'PATCH', `/api/cards/${open}`, { dueDone: true });
        if (p.onResolve === 'archive') await call(req, 'POST', `/api/cards/${open}/archive`);
        return [200, { action: 'resolved', card: await oneCard(open) }];
      });
    } },
  { method: 'GET', path: '/search', op: 'search', tag: 'Search', summary: 'Search cards', description: 'All words must appear in title, description or a comment (case-insensitive). At most 500 hits in total; narrow the search for more.', query: SearchQuery,
    ok: { status: 200, schema: SearchPage, description: 'A page of hits' }, errors: [400, 404],
    run: async (req, _r, { query: q }) => {
      const offset = q.cursor === undefined ? 0 : Number(decCursor(q.cursor, v => v.length === 1 && Number.isInteger(v[0]) && v[0] >= 0 && v[0] <= 475)![0]);
      const lim = Math.min(q.limit, 500 - offset), qs = new URLSearchParams({ q: q.q, offset: String(offset), limit: String(Math.min(lim + 1, 26)), archived: q.archived, ...(q.boardId ? { boardId: q.boardId } : {}) });
      const r: any[] = await call(req, 'GET', `/api/search?${qs}`), more = r.length > lim && offset + lim <= 475;
      return [200, { items: r.slice(0, lim).map(h => ({ id: h.id, title: h.title, boardId: h.boardId, boardName: h.board, listName: h.list, excerpt: h.excerpt ?? null, archived: !!h.archived, inComment: !!h.inComment })), next: more ? encCursor([offset + lim]) : null }];
    } },
];

// ---------- Spezifikation (OpenAPI 3.1) ----------
const tidy = (s: any): any => {
  if (Array.isArray(s)) return s.map(tidy);
  if (!s || typeof s !== 'object') return s;
  const o: any = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === '$schema' || k === '$id') continue;
    if (k === 'pattern' && (s.format === 'uuid' || s.format === 'date-time')) continue; // die langen Muster von zod machen die Beschreibung unlesbar, format sagt dasselbe
    if (k === 'additionalProperties' && v === false) continue; // v1 darf Felder ergänzen: Antworten nie als abgeschlossen beschreiben
    if ((k === 'minimum' && v === Number.MIN_SAFE_INTEGER) || (k === 'maximum' && v === Number.MAX_SAFE_INTEGER)) continue;
    o[k] = tidy(v);
  }
  return o;
};
const STATUS: Record<number, string> = { 400: 'Invalid input (`invalid` with `issues`) or a reference to another board', 401: 'Missing, invalid, expired, revoked or blocked API key', 403: 'Not allowed with this key (for example deleting without permission)',
  404: 'Not found, or no access with this key', 409: 'Conflict: the card is archived, the Idempotency-Key belongs to another card, or the board has no list for a new card (`event-no-list`)', 412: 'If-Match does not match the current version (`version-mismatch`, current version in `version`)', 429: 'Too many requests (see Retry-After)' };
let SPEC: object | null = null;
const spec = () => SPEC ??= (() => {
  const ref = (s: z.ZodType, reg: typeof OUT) => ({ $ref: `#/components/schemas/${reg.get(s)!.id}` });
  const errRes = (d: string) => ({ description: d, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });
  const paths: Record<string, any> = {};
  for (const r of ROUTES) {
    const params: any[] = [...r.path.matchAll(/\{(\w+)\}/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }));
    if (r.query) for (const [name, s] of Object.entries(r.query.shape as Record<string, z.ZodType>)) {
      const js = tidy(z.toJSONSchema(s, { io: 'input' })), { description, ...schema } = js;
      params.push({ name, in: 'query', required: !(s.safeParse(undefined).success), ...(description ? { description } : {}), schema });
    }
    if (r.headers?.includes('idempotency')) params.push({ name: 'Idempotency-Key', in: 'header', required: false, description: 'Any unique value (1–200 visible ASCII characters) to make retries safe', schema: { type: 'string', maxLength: 200 } });
    if (r.headers?.includes('ifMatch')) params.push({ name: 'If-Match', in: 'header', required: false, description: 'The `version` of the card the change is based on (as from ETag or Card.version)', schema: { type: 'string' } });
    const responses: Record<string, any> = { [r.ok.status]: { description: r.ok.description, ...(r.ok.schema ? { content: { 'application/json': { schema: ref(r.ok.schema, OUT) } } } : {}) } };
    if (r.ok.status === 201) responses[200] = { description: r.headers?.includes('idempotency') ? 'Repeated request with the same Idempotency-Key: the existing object' : 'The card was already open (`updated`), was resolved (`resolved`) or nothing was to do (`ignored`)', content: { 'application/json': { schema: ref(r.ok.schema!, OUT) } } };
    for (const s of [...new Set([401, 429, ...r.errors])].sort()) responses[s] = errRes(STATUS[s]);
    (paths['/api/v1' + r.path] ??= {})[r.method.toLowerCase()] = { operationId: r.op, tags: [r.tag], summary: r.summary, ...(r.description ? { description: r.description } : {}), ...(params.length ? { parameters: params } : {}),
      ...(r.body ? { requestBody: { required: true, content: { 'application/json': { schema: ref(r.body, IN) } } } } : {}), responses };
  }
  const schemas = { ...tidy(z.toJSONSchema(OUT, { io: 'output', uri: id => `#/components/schemas/${id}` })).schemas, ...tidy(z.toJSONSchema(IN, { io: 'input', uri: id => `#/components/schemas/${id}` })).schemas };
  return { openapi: '3.1.0',
    info: { title: 'Pinak API', version: `1 (Pinak ${APP_VERSION})`, description: 'Interface for other systems. Stable within v1: fields and routes may be added, nothing is removed or changed in meaning. Authentication with an API key of Pinak (Bearer). A key belongs to one project and has at most editor rights. Errors: see the Error schema. Times are ISO 8601; responses use UTC.' },
    servers: [{ url: BASE }], security: [{ apiKey: [] }], tags: ['Key', 'Boards', 'Cards', 'Comments', 'Events', 'Search'].map(name => ({ name })),
    paths: { '/api/v1/openapi.json': { get: { operationId: 'getOpenApi', tags: ['Key'], summary: 'This description', responses: { 200: { description: 'OpenAPI 3.1 document', content: { 'application/json': { schema: { type: 'object' } } } }, 401: errRes(STATUS[401]) } } }, ...paths },
    components: { securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'pk_…', description: 'API key from Pinak (Mein Konto → API-Schlüssel)' } }, schemas } };
})();

// ---------- Registrieren ----------
// Grenze je Schlüssel (feste Minutenfenster im Arbeitsspeicher wie das Limit je IP); die internen Aufrufe zählen nicht (x-pinak-internal)
const win = new Map<string, { start: number; n: number }>();
if (API_V1) setInterval(() => { const t = Date.now(); for (const [k, w] of win) if (t - w.start >= 60_000) win.delete(k); }, 60_000).unref();
const issues = (e: z.ZodError, where: string) => e.issues.map(i => ({ path: [where, ...i.path].join('.'), message: i.message }));
if (API_V1) {
  app.get('/api/v1/openapi.json', async () => spec());
  for (const r of ROUTES) app.route({ method: r.method, url: '/api/v1' + r.path.replace(/\{(\w+)\}/g, ':$1'), ...(r.body ? { bodyLimit: 1024 * 1024 } : {}), handler: async (req, reply) => {
    const t = Date.now(), k = req.key!.id; let w = win.get(k); if (!w || t - w.start >= 60_000) win.set(k, w = { start: t, n: 0 });
    if (++w.n > API_V1_LIMIT) return reply.code(429).header('retry-after', Math.max(1, Math.ceil((w.start + 60_000 - t) / 1000))).send(err('rate-limit'));
    try {
      const pr = z.object(Object.fromEntries([...r.path.matchAll(/\{(\w+)\}/g)].map(m => [m[1], Id]))).safeParse(req.params ?? {});
      if (!pr.success) throw new Fail(400, { ...err('invalid'), issues: issues(pr.error, 'path') });
      const qr = r.query ? r.query.safeParse(req.query ?? {}) : { success: true as const, data: {} };
      if (!qr.success) throw new Fail(400, { ...err('invalid'), issues: issues(qr.error, 'query') });
      const br = r.body ? r.body.safeParse(req.body ?? {}) : { success: true as const, data: undefined };
      if (!br.success) throw new Fail(400, { ...err('invalid'), issues: issues(br.error, 'body') });
      const [status, body] = await r.run(req, reply, { params: pr.data as Record<string, string>, query: qr.data, body: br.data });
      return body === undefined ? reply.code(status).send() : reply.code(status).send(body);
    } catch (e) {
      if (!(e instanceof Fail)) throw e;
      if (e.retry) reply.header('retry-after', e.retry);
      return reply.code(e.status).send(e.body);
    }
  } });
}
