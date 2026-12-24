import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { version as APP_VERSION } from '../package.json';
import { markdownToHtml } from '../web/src/pasteMarkdown';
import { LINK_MINUTES, LINK_TRIES } from './upload-links'; // dieselbe Umwandlung wie beim Einfügen in den Editor (rein, ohne DOM)

// MCP-Endpunkt (Streamable HTTP, zustandslos, nur POST mit JSON). Jedes Tool ruft intern die REST-API mit demselben API-Schlüssel auf (app.inject):
// Schlüsselprüfung, Gruppenprüfung, Allowlist (KEY_ROUTES), Projekt-Scope und Rechte gelten damit genau wie für die API, es gibt keinen zweiten Rechte-Pfad.
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = 'Pinak ist ein Kanban-Board. Boards enthalten Listen, Listen enthalten Karten. Beginne mit list_boards und get_board. Beschreibungen sind HTML (Absätze <p>, Überschriften <h3>–<h5>, Listen <ul>/<ol>, Tabellen <table> mit <thead>/<tbody>, <strong>, <em>, <code>, <pre>, <blockquote>, <a>); Markdown wird nur mit format: "markdown" umgewandelt, sonst steht es als Text in der Karte. Auf einen Anhang der Karte verweisen: Adresse att:<Id des Anhangs>, in HTML <a href="att:<Id>">Name</a>, in Markdown (auch in Kommentaren) [Name](att:<Id>); in der Oberfläche öffnet ein Klick den Anhang.';

class ToolError extends Error {}
class NotFound extends ToolError {} // 404 der API: nicht vorhanden oder ohne ausreichende Rechte (die API unterscheidet das bewusst nicht)
// Bildtypen, die auf der Karte stehen können (wie IMG_MIMES in core.ts)
const IMAGE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']), MAX_ON_CARD = 4;
class AuthError extends Error {}
type Raw = { payload: Buffer; type: string }; // Rohdaten statt JSON (Datei-Upload als multipart)
type Api = (method: string, url: string, body?: unknown, raw?: Raw) => Promise<any>;
type Tool = { name: string; description: string; schema: z.ZodObject<any>; run: (a: any, api: Api) => Promise<unknown> };

const id = z.string().refine(v => z.uuid().safeParse(v).success, 'keine gültige Id'); // einfaches JSON-Schema statt langem Muster
const text = (html: string) => html.replace(/<\/(p|li|h2|h3|h4|h5|tr|blockquote|pre)>|<br\s*\/?>/g, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();

// Karten eines Boards in lesbarer, knapper Form (Listen mit Karten, Labels als Namen)
const shapeBoard = (b: any) => {
  const label = new Map<string, any>(b.labels.map((l: any) => [l.id, l]));
  const who = new Map<string, string>(b.members.map((m: any) => [m.userId, m.name]));
  const group = new Map<string, any>((b.labelGroups ?? []).map((g: any) => [g.id, g]));
  return {
    id: b.board.id, name: b.board.name, project: b.project?.name ?? null, role: b.role,
    lists: b.lists.map((l: any) => ({
      id: l.id, name: l.name, ...(l.done ? { done: true } : {}), ...(l.archived ? { archived: l.archived } : {}),
      cards: b.cards.filter((c: any) => c.listId === l.id).sort((x: any, y: any) => x.pos - y.pos).map((c: any) => ({
        id: c.id, title: c.title, ...(c.due ? { due: c.due } : {}), ...(c.dueDone ? { done: true } : {}),
        ...(c.labelIds.length ? { labels: c.labelIds.map((x: string) => label.get(x)?.name ?? x) } : {}),
        ...(c.memberIds.length ? { members: c.memberIds.map((x: string) => who.get(x) ?? x) } : {}),
        ...(c.chkTotal ? { checklist: `${c.chkDone}/${c.chkTotal}` } : {}),
        ...(c.excerpt ? { excerpt: c.excerpt } : {}),
      })),
    })),
    labels: b.labels.map((l: any) => { const g = group.get(l.groupId); return { id: l.id, name: l.name, color: l.color, ...(g ? { group: g.name, ...(g.exclusive ? { exclusive: true } : {}) } : {}) }; }),
    members: b.members.map((m: any) => ({ id: m.userId, name: m.name, role: m.role })),
  };
};

// Beschreibung als HTML (Standard) oder Markdown; base bleibt HTML (gespeicherter Stand aus get_card)
const format = z.enum(['html', 'markdown']).optional().describe('Format von description: "html" (Standard) oder "markdown" (GFM mit Tabellen, Überschriften, Listen, Aufgaben, Code; wird in HTML umgewandelt)');
const descHtml = (d: string, f?: 'html' | 'markdown') => f === 'markdown' ? markdownToHtml(d) : d;

// Dateien als Anhang (add_attachment): höchstens 25 MB je Datei über MCP (die Datei kommt base64 im JSON und liegt mehrfach im Speicher),
// darunter gilt UPLOAD_MAX_FILE_MB der Upload-Route; Anzahl je Karte, Kontingent, freier Platz und Rechte prüft allein die Route
const MCP_FILE_MAX = 25 * 1024 ** 2;
const MIME: Record<string, string> = { md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', log: 'text/plain', csv: 'text/csv', json: 'application/json', html: 'text/html', xml: 'application/xml',
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet' };
const mimeFor = (name: string) => MIME[/\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? ''] ?? 'application/octet-stream';
const sha256 = z.string().regex(/^[0-9a-fA-F]{64}$/, '64 Hex-Zeichen');
// Datei kam anders an als angegeben (Größe oder Prüfsumme): nichts gespeichert, Werte zum Vergleich
const mismatch = (want: { size?: number; sha256?: string }, size: number, sum: string) =>
  `Die Datei kam anders an als angegeben und wurde nicht gespeichert (erwartet${want.size !== undefined ? ` ${want.size} Bytes` : ''}${want.sha256 ? ` sha256 ${want.sha256.toLowerCase()}` : ''}, angekommen ${size} Bytes sha256 ${sum}). Den Inhalt erneut übertragen.`;
const mb = (n: number) => `${Math.round(n / 1024 ** 2 * 10) / 10} MB`;
// multipart/form-data mit einer Datei, wie sie der Browser schickt; Name als RFC 5987 (Umlaute, Anführungszeichen)
const multipart = (name: string, mime: string, data: Buffer): Raw => {
  const boundary = `----pinak-mcp-${randomUUID()}`;
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}\r\nContent-Type: ${mime}\r\n\r\n`;
  return { payload: Buffer.concat([Buffer.from(head), data, Buffer.from(`\r\n--${boundary}--\r\n`)]), type: `multipart/form-data; boundary=${boundary}` };
};

const comment = (c: any) => ({ person: c.name, at: c.createdAt, text: c.body, ...(c.editedAt ? { editedAt: c.editedAt } : {}) });

const TOOLS: Tool[] = [
  { name: 'list_boards', description: 'Listet die Boards auf, auf die dieser Schlüssel zugreifen darf (Id, Name, Projekt, Rolle).', schema: z.object({}),
    run: async (_a, api) => (await api('GET', '/api/boards')).map((b: any) => ({ id: b.id, name: b.name, project: b.projectName, role: b.role })) },
  { name: 'get_board', description: 'Zeigt ein Board mit allen Listen und Karten (Titel, Fälligkeit, erledigt, Labels, Mitglieder, Fortschritt der Checklisten, kurzer Auszug der Beschreibung) sowie den Labels und Mitgliedern des Boards. Listen mit done: true sind Endlisten: Karten dort gelten als erledigt. Archivierte Karten fehlen; archived an einer Liste = so viele Karten dieser Liste liegen im Archiv (finden mit search_cards, archived: only). Labels mit group gehören zu einer Gruppe; aus einer Gruppe mit exclusive: true trägt eine Karte höchstens ein Label.',
    schema: z.object({ boardId: id.describe('Id des Boards (aus list_boards)') }),
    run: async (a, api) => shapeBoard(await api('GET', `/api/boards/${a.boardId}`)) },
  { name: 'get_card', description: 'Zeigt eine Karte vollständig: Titel, Beschreibung (HTML), Fälligkeit, Labels, Checklisten mit Punkten, Anhänge (Id, Name, Typ, Größe; image = Bild, onCard = steht als Bild auf der Karte im Board, ändern mit set_card_images), die eigenen Zeiteinträge (die anderer Personen sind nicht sichtbar) und die neuesten 50 Kommentare (neueste zuerst, Klartext mit Person und Zeitpunkt; gibt es mehr, steht commentsTotal dabei, weitere mit get_comments). archivedAt = die Karte ist archiviert: lesbar, aber erst nach unarchive_card änderbar.',
    schema: z.object({ cardId: id.describe('Id der Karte') }),
    run: async (a, api) => {
      const r = await api('GET', `/api/cards/${a.cardId}`), { card } = r;
      return { id: card.id, listId: card.listId, title: card.title, description: card.description, due: card.due, dueDone: card.dueDone, doneAt: card.doneAt, ...(card.archivedAt ? { archivedAt: card.archivedAt, archivedBy: card.archivedBy ?? null } : {}), labelIds: r.labelIds, memberIds: r.memberIds,
        checklists: r.checklists.map((k: any) => ({ id: k.id, title: k.title, items: k.items.map((i: any) => ({ id: i.id, text: i.text, done: i.done })) })),
        attachments: r.attachments.map((x: any) => ({ id: x.id, name: x.name, mime: x.mime, size: x.size, image: IMAGE.has(x.mime), onCard: !!x.onCard })),
        timeEntries: r.timeEntries.map((t: any) => ({ person: t.name, startedAt: t.startedAt, endedAt: t.endedAt })),
        comments: (r.comments ?? []).slice(0, 50).map(comment),
        ...((r.comments?.length ?? 0) > 50 ? { commentsTotal: r.comments.length } : {}) };
    } },
  { name: 'search_cards', description: 'Sucht Karten nach Wörtern in Titel, Beschreibung und Kommentaren (alle Wörter müssen vorkommen, Groß-/Kleinschreibung egal; inComment: true = mindestens ein Wort steht nur in einem Kommentar; snippet = Ausschnitt um den Treffer, bei inComment aus dem Kommentar von commentBy; project = Projekt des Boards). Ohne boardId in allen erreichbaren Boards. Archivierte Karten kommen nach den übrigen und tragen archived: true; archived: exclude lässt sie weg, only sucht nur im Archiv. Je Aufruf höchstens 25 Treffer; gibt es weitere, steht nextOffset in der Antwort (mit offset erneut aufrufen, höchstens bis Treffer 500, sonst die Suche genauer fassen).',
    schema: z.object({ query: z.string().trim().min(1).max(200).describe('Suchwörter'), boardId: id.optional().describe('Nur in diesem Board suchen'), offset: z.number().int().min(0).max(475).optional().describe('Treffer überspringen (aus nextOffset)'), archived: z.enum(['include', 'exclude', 'only']).optional().describe('Archivierte Karten: include (Standard) = mit, exclude = ohne, only = nur archivierte') }),
    run: async (a, api) => { // die Suche läuft in der Datenbank; 26 anfragen, um zu wissen, ob es weitergeht
      const offset = a.offset ?? 0, r: any[] = await api('GET', `/api/search?${new URLSearchParams({ q: a.query, offset: String(offset), limit: '26', ...(a.boardId ? { boardId: a.boardId } : {}), ...(a.archived ? { archived: a.archived } : {}) })}`);
      return { hits: r.slice(0, 25), ...(r.length > 25 && offset + 25 <= 475 ? { nextOffset: offset + 25 } : {}) };
    } },
  { name: 'get_comments', description: 'Zeigt die Kommentare einer Karte seitenweise (neueste zuerst, je Aufruf höchstens 50), etwa wenn get_card commentsTotal meldet. offset = wie viele der neuesten übersprungen werden (get_card zeigt die ersten 50, also mit offset 50 weiterlesen).',
    schema: z.object({ cardId: id, offset: z.number().int().min(0).max(1000).optional() }),
    run: async (a, api) => {
      const all: any[] = (await api('GET', `/api/cards/${a.cardId}`)).comments ?? [], offset = a.offset ?? 0, page = all.slice(offset, offset + 50);
      return { total: all.length, comments: page.map(comment), ...(offset + 50 < all.length ? { nextOffset: offset + 50 } : {}) };
    } },
  // ---------- Schreiben, nur Karten (der Schlüssel darf höchstens Bearbeiter sein; Listen, Labels und Boards gestaltet die Projektleitung; Löschen nur mit Freigabe am Schlüssel) ----------
  { name: 'create_card', description: 'Legt am Ende einer Liste eine neue Karte an. Die Beschreibung ist optional, HTML oder mit format: "markdown" Markdown. Gibt die Id der Karte zurück.',
    schema: z.object({ listId: id, title: z.string().trim().min(1).max(500), description: z.string().max(100000).optional().describe('HTML, z. B. <p>Text</p><ul><li>Punkt</li></ul>, oder Markdown mit format: "markdown"'), format }),
    run: async (a, api) => {
      const c = await api('POST', `/api/lists/${a.listId}/cards`, { title: a.title });
      if (a.description) await api('PATCH', `/api/cards/${c.id}`, { description: descHtml(a.description, a.format) });
      return { id: c.id };
    } },
  { name: 'update_card', description: 'Ändert Titel, Beschreibung (HTML, mit format: "markdown" Markdown) und/oder Fälligkeit einer Karte; nur die angegebenen Felder werden geändert. Damit keine fremde Änderung überschrieben wird, gib in base den Titel bzw. die Beschreibung an, auf denen deine Änderung beruht (aus get_card); wurde inzwischen etwas geändert, kommt ein Konflikt mit dem aktuellen Stand zurück. base.description ist immer das HTML aus get_card, auch mit format: "markdown".',
    schema: z.object({ cardId: id, title: z.string().trim().min(1).max(500).optional(), description: z.string().max(100000).optional(), format,
      due: z.string().datetime({ offset: true }).nullable().optional().describe('ISO-Zeitpunkt, z. B. 2026-11-30T12:00:00Z; null entfernt die Fälligkeit'), dueDone: z.boolean().optional().describe('Karte als erledigt markieren (true) oder wieder öffnen (false). Hat das Board eine Endliste, wandert die Karte dabei oben in diese Liste bzw. zurück in die Liste, aus der sie kam'),
      base: z.object({ title: z.string().max(500).optional(), description: z.string().max(100000).optional() }).optional() }),
    run: async (a, api) => {
      const { cardId, format: f, ...body } = a; if (body.description !== undefined) body.description = descHtml(body.description, f);
      await api('PATCH', `/api/cards/${cardId}`, body); return { ok: true };
    } },
  { name: 'append_to_card', description: 'Hängt Text ans Ende der Beschreibung einer Karte an, ohne die Beschreibung vorher zu lesen: in einem Schritt, ohne base und ohne Konflikt, auch wenn gleichzeitig jemand anderes etwas anhängt. Gedacht für Notizen, Protokolle und Ergebnisse. Klartext (Standard) wird zu Absätzen (Leerzeile), Zeilenumbrüchen und klickbaren Links; mit format: "markdown" wie bei create_card (GFM). Höchstens 20.000 Zeichen je Aufruf, die Beschreibung insgesamt höchstens 100.000. Um Bestehendes zu ändern, update_card verwenden.',
    schema: z.object({ cardId: id, text: z.string().trim().min(1).max(20000), format: z.enum(['text', 'markdown']).optional().describe('"text" (Standard, Klartext) oder "markdown"') }),
    run: async (a, api) => { await api('POST', `/api/cards/${a.cardId}/text`, { text: a.text, ...(a.format ? { format: a.format } : {}) }); return { ok: true }; } },
  { name: 'move_card', description: 'Verschiebt eine Karte in eine Liste desselben Boards (oder innerhalb ihrer Liste), standardmäßig ans Ende: position "top" für den Anfang, oder after bzw. before mit der Id einer Karte der Zielliste (aus get_board), um sie direkt dahinter bzw. davor einzusortieren. In eine Endliste (done: true in get_board) verschoben gilt die Karte als erledigt, heraus verschoben als offen.',
    schema: z.object({ cardId: id, listId: id, position: z.enum(['top', 'bottom']).optional(), after: id.optional().describe('Direkt hinter diese Karte'), before: id.optional().describe('Direkt vor diese Karte') }),
    run: async (a, api) => {
      const n = [a.position, a.after, a.before].filter(x => x !== undefined).length;
      if (n > 1) throw new ToolError('Bitte nur eines von position, after und before angeben.');
      // Positionen sind Kommazahlen; ein wachsender bzw. fallender Zeitwert reiht die Karte hinter bzw. vor alle bisherigen ein, der Server ordnet bei Bedarf neu
      let pos = (a.position === 'top' ? -1 : 1) * (1e9 + Date.now() / 1000);
      const anchor = a.after ?? a.before;
      if (anchor) {
        if (anchor === a.cardId) throw new ToolError('after/before muss eine andere Karte sein.');
        const b = await api('GET', `/api/boards/${(await api('GET', `/api/cards/${a.cardId}`)).card.boardId}`);
        const list = b.cards.filter((c: any) => c.listId === a.listId && c.id !== a.cardId).sort((x: any, y: any) => x.pos - y.pos || (x.id < y.id ? -1 : 1));
        const i = list.findIndex((c: any) => c.id === anchor);
        if (i < 0) throw new ToolError('Die Karte aus after/before liegt nicht in der Zielliste.');
        const [lo, hi] = a.after ? [list[i], list[i + 1]] : [list[i - 1], list[i]];
        pos = lo && hi ? (lo.pos + hi.pos) / 2 : lo ? lo.pos + 1024 : hi.pos - 1024; // Mittelwert der Nachbarn, wie beim Ziehen in der Oberfläche
      }
      await api('PATCH', `/api/cards/${a.cardId}`, { listId: a.listId, pos }); return { ok: true };
    } },
  { name: 'add_comment', description: 'Schreibt einen Kommentar an eine Karte (Klartext mit Markdown, das in der Oberfläche formatiert erscheint, etwa **fett**, Listen, `Code`; Zeilenumbrüche bleiben, Links werden klickbar; kein HTML; höchstens 10.000 Zeichen). Er erscheint mit dem Namen der Person des Schlüssels und dem aktuellen Zeitpunkt in der Zeitleiste der Karte, z. B. als Notiz zu einem Telefonat. Mit mentions (Ids der Personen aus get_board) bekommen diese eine Benachrichtigung „hat dich erwähnt“; schreibe dann auch „@Name“ in den Text. Nur Personen des Boards.',
    schema: z.object({ cardId: id, text: z.string().trim().min(1).max(10000), mentions: z.array(id).max(20).optional() }),
    run: async (a, api) => { await api('POST', `/api/cards/${a.cardId}/comments`, { body: a.text, ...(a.mentions?.length ? { mentions: a.mentions } : {}) }); return { ok: true }; } },
  { name: 'add_checklist', description: 'Legt an einer Karte eine Checkliste an, optional gleich mit Punkten. Gibt die Id der Checkliste zurück.',
    schema: z.object({ cardId: id, title: z.string().trim().min(1).max(200), items: z.array(z.string().trim().min(1).max(500)).max(50).optional() }),
    run: async (a, api) => {
      await api('POST', `/api/cards/${a.cardId}/checklists`, { title: a.title });
      const k = (await api('GET', `/api/cards/${a.cardId}`)).checklists.filter((x: any) => x.title === a.title).at(-1); // die Antwort der API enthält keine Id: die jüngste mit diesem Titel
      for (const text of a.items ?? []) await api('POST', `/api/checklists/${k.id}/items`, { text });
      return { id: k.id };
    } },
  { name: 'add_checklist_item', description: 'Fügt einer Checkliste einen Punkt hinzu (Id der Checkliste aus get_card oder add_checklist).',
    schema: z.object({ checklistId: id, text: z.string().trim().min(1).max(500) }),
    run: async (a, api) => { await api('POST', `/api/checklists/${a.checklistId}/items`, { text: a.text }); return { ok: true }; } },
  { name: 'update_checklist_item', description: 'Hakt einen Checklistenpunkt ab (done) oder ändert seinen Text (Id des Punkts aus get_card).',
    schema: z.object({ itemId: id, done: z.boolean().optional(), text: z.string().trim().min(1).max(500).optional() }),
    run: async (a, api) => { const { itemId, ...body } = a; await api('PATCH', `/api/items/${itemId}`, body); return { ok: true }; } },
  { name: 'delete_checklist', description: 'Löscht eine Checkliste samt allen Punkten (Id aus get_card). Endgültig, nicht über den Papierkorb.',
    schema: z.object({ checklistId: id }),
    run: async (a, api) => { await api('DELETE', `/api/checklists/${a.checklistId}`); return { ok: true }; } },
  { name: 'delete_checklist_item', description: 'Löscht einen Checklistenpunkt (Id aus get_card). Endgültig, nicht über den Papierkorb.',
    schema: z.object({ itemId: id }),
    run: async (a, api) => { await api('DELETE', `/api/items/${a.itemId}`); return { ok: true }; } },
  { name: 'set_card_labels', description: 'Setzt die Labels einer Karte auf genau die angegebenen (Ids der Labels aus get_board). Eine leere Liste entfernt alle. Aus einer Gruppe mit exclusive: true ist höchstens ein Label erlaubt.',
    schema: z.object({ cardId: id, labelIds: z.array(id).max(50) }),
    run: async (a, api) => {
      const r = await api('GET', `/api/cards/${a.cardId}`), have: string[] = r.labelIds;
      // exklusive Gruppen vorab prüfen, damit nichts halb gesetzt wird (die API würde stillschweigend das zuletzt gesetzte behalten)
      const b = await api('GET', `/api/boards/${r.card.boardId}`), groups = new Map<string, any>(b.labelGroups.map((g: any) => [g.id, g]));
      for (const g of groups.values()) if (g.exclusive && b.labels.filter((l: any) => l.groupId === g.id && a.labelIds.includes(l.id)).length > 1) throw new ToolError(`Aus der Gruppe „${g.name}“ ist nur ein Label erlaubt.`);
      for (const l of a.labelIds.filter((x: string) => !have.includes(x))) await api('PUT', `/api/cards/${a.cardId}/labels/${l}`);
      for (const l of have.filter(x => !a.labelIds.includes(x))) await api('DELETE', `/api/cards/${a.cardId}/labels/${l}`);
      return { ok: true };
    } },
  { name: 'set_card_images', description: `Setzt, welche Bildanhänge auf der Karte im Board zu sehen sind („Auf der Karte“): genau die angegebenen (Ids der Anhänge aus get_card, nur Bilder, höchstens ${MAX_ON_CARD}). Eine leere Liste nimmt alle Bilder von der Karte; die Anhänge selbst bleiben.`,
    schema: z.object({ cardId: id, attachmentIds: z.array(id).max(MAX_ON_CARD) }),
    run: async (a, api) => {
      // vorab prüfen, damit nichts halb gesetzt wird; erst abwählen, dann wählen (sonst stieße die Grenze von 4 beim Tauschen an)
      const atts: any[] = (await api('GET', `/api/cards/${a.cardId}`)).attachments, want = [...new Set<string>(a.attachmentIds)];
      for (const x of want) { const f = atts.find(t => t.id === x); if (!f) throw new ToolError(`Anhang ${x} gehört nicht zu dieser Karte.`); if (!IMAGE.has(f.mime)) throw new ToolError(`„${f.name}“ ist kein Bild und kann nicht auf der Karte stehen.`); }
      for (const f of atts.filter(t => t.onCard && !want.includes(t.id))) await api('PATCH', `/api/attachments/${f.id}`, { onCard: false });
      for (const f of atts.filter(t => !t.onCard && want.includes(t.id))) await api('PATCH', `/api/attachments/${f.id}`, { onCard: true });
      return { ok: true };
    } },
  { name: 'set_card_members', description: 'Setzt die der Karte zugewiesenen Personen auf genau die angegebenen (Ids aus get_board; nur Mitglieder des Boards). Eine leere Liste entfernt alle.',
    schema: z.object({ cardId: id, userIds: z.array(id).max(50) }),
    run: async (a, api) => {
      const have: string[] = (await api('GET', `/api/cards/${a.cardId}`)).memberIds;
      for (const u of a.userIds.filter((x: string) => !have.includes(x))) await api('PUT', `/api/cards/${a.cardId}/members/${u}`);
      for (const u of have.filter(x => !a.userIds.includes(x))) await api('DELETE', `/api/cards/${a.cardId}/members/${u}`);
      return { ok: true };
    } },
  { name: 'add_attachment', description: `Hängt eine Datei als Anhang an eine Karte, etwa einen Bericht als Markdown oder PDF. Sie erscheint im Kartendialog unter Anhänge und in get_card mit dem angegebenen Namen und lässt sich dort unverändert herunterladen. Inhalt entweder als text (Textdateien wie .md, .txt, .csv, .json; wird als UTF-8 gespeichert) oder als base64 (alle Dateien, etwa PDF oder Bilder), genau eines von beiden. Der Typ ergibt sich aus der Endung des Namens, sonst mime angeben. Höchstens ${mb(MCP_FILE_MAX)} je Datei; es gelten zusätzlich die Grenzen des Servers (Dateigröße, Anhänge je Karte, Speicher des Projekts). Bilder stehen danach nicht von selbst auf der Karte (dafür set_card_images). Liegt die Datei in deiner Umgebung, size (Bytes) und sha256 mitgeben (etwa aus stat und sha256sum): Kommt sie anders an, etwa weil base64 beim Übertragen verfälscht wurde, wird nichts gespeichert. Binärdateien über etwa 50 KB besser mit create_upload_link übertragen, wenn deine Umgebung eine Shell mit Netzzugang hat. Gibt Id, Größe und sha256 des Anhangs zurück; mit der Id verweisen Beschreibung oder Kommentar auf den Anhang ([Name](att:<Id>) mit format: "markdown").`,
    schema: z.object({ cardId: id, name: z.string().trim().min(1).max(255).describe('Dateiname mit Endung, z. B. protokoll.md'),
      text: z.string().optional().describe('Inhalt einer Textdatei (UTF-8)'), base64: z.string().optional().describe('Inhalt base64-kodiert (Standard-Alphabet, Zeilenumbrüche erlaubt)'),
      mime: z.string().max(255).optional().describe('Typ, z. B. application/pdf; ohne Angabe nach der Endung'),
      size: z.number().int().min(0).optional().describe('Erwartete Größe in Bytes (zur Prüfung)'), sha256: sha256.optional().describe('Erwartete SHA-256-Prüfsumme der Datei, 64 Hex-Zeichen (zur Prüfung)') }),
    run: async (a, api) => {
      if ((a.text === undefined) === (a.base64 === undefined)) throw new ToolError('Bitte genau eines von text und base64 angeben.');
      if (/[\/\\\0]/.test(a.name)) throw new ToolError('Der Name darf keine Schrägstriche enthalten, nur den Dateinamen.');
      let data: Buffer;
      if (a.text !== undefined) data = Buffer.from(a.text, 'utf8');
      else {
        const b = a.base64.replace(/\s+/g, '');
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b) || b.length % 4 === 1) throw new ToolError('base64 ist ungültig (erlaubt: A–Z, a–z, 0–9, +, / und = am Ende).');
        data = Buffer.from(b, 'base64');
      }
      if (!data.length) throw new ToolError('Die Datei ist leer.');
      if (data.length > MCP_FILE_MAX) throw new ToolError(`Die Datei ist zu groß (${mb(data.length)}); über MCP höchstens ${mb(MCP_FILE_MAX)} je Datei. Größere Dateien in Pinak selbst hochladen.`);
      const sum = createHash('sha256').update(data).digest('hex');
      if ((a.size !== undefined && a.size !== data.length) || (a.sha256 !== undefined && a.sha256.toLowerCase() !== sum)) throw new ToolError(mismatch(a, data.length, sum));
      if (a.mime !== undefined && !/^[a-z0-9][\w!#$&^.+-]*\/[a-z0-9][\w!#$&^.+-]*$/i.test(a.mime)) throw new ToolError('mime ist kein gültiger Typ (etwa application/pdf).');
      const r = await api('POST', `/api/cards/${a.cardId}/attachments`, undefined, multipart(a.name, a.mime ?? mimeFor(a.name), data)).catch(async e => {
        // lesbar, aber nicht änderbar: die Person des Schlüssels ist im Board nur Betrachter
        if (e instanceof NotFound && await api('GET', `/api/cards/${a.cardId}`).then(() => true, () => false)) throw new ToolError('An dieser Karte lassen sich mit diesem Schlüssel keine Anhänge hinzufügen: Die Person ist im Board nur Betrachter.');
        throw e;
      });
      return { id: r.id, name: a.name, size: data.length, sha256: sum };
    } },
  // Upload-Link: große Dateien direkt übertragen statt base64 im Werkzeugaufruf
  { name: 'create_upload_link', description: `Legt einen Upload-Link für genau eine Datei an eine Karte an, für Dateien, die in deiner Umgebung liegen (Fotos, PDFs, große Dateien). Statt den Inhalt in den Werkzeugaufruf zu schreiben, überträgt deine Shell die Datei direkt: zuerst Größe und sha256 bestimmen (stat -c %s DATEI, sha256sum DATEI), dann dieses Werkzeug aufrufen, dann den zurückgegebenen command ausführen (curl -T), DATEI darin durch den Pfad ersetzen. Die Antwort von curl nennt id, size und sha256 des Anhangs; bei einer Ablehnung endet curl mit einem Fehlercode und gibt die Meldung aus. Geht die Antwort verloren (Abbruch, Zeitüberschreitung), zuerst mit get_card nachsehen, ob der Anhang schon da ist, bevor ein neuer Link angelegt wird. Der Link gilt ${LINK_MINUTES} Minuten, nur für diese Datei (Größe und sha256 müssen genau passen) und höchstens ${LINK_TRIES} Versuche; danach einen neuen anlegen. Deine Umgebung muss Pinak über das Netz erreichen. Es gelten dieselben Grenzen wie beim Hochladen in Pinak (Dateigröße, Anhänge je Karte, Speicher des Projekts), aber nicht die ${mb(MCP_FILE_MAX)} von add_attachment. Bilder stehen danach nicht von selbst auf der Karte (dafür set_card_images).`,
    schema: z.object({ cardId: id, name: z.string().trim().min(1).max(255).describe('Dateiname mit Endung, z. B. panorama.jpg'),
      size: z.number().int().min(1).describe('Größe der Datei in Bytes (stat -c %s)'), sha256: sha256.describe('SHA-256-Prüfsumme der Datei, 64 Hex-Zeichen (sha256sum)'),
      mime: z.string().max(255).optional().describe('Typ, z. B. image/jpeg; ohne Angabe nach der Endung') }),
    run: async (a, api) => {
      if (/[\/\\\0]/.test(a.name)) throw new ToolError('Der Name darf keine Schrägstriche enthalten, nur den Dateinamen.');
      if (a.mime !== undefined && !/^[a-z0-9][\w!#$&^.+-]*\/[a-z0-9][\w!#$&^.+-]*$/i.test(a.mime)) throw new ToolError('mime ist kein gültiger Typ (etwa image/jpeg).');
      const r = await api('POST', `/api/cards/${a.cardId}/upload-links`, { name: a.name, mime: a.mime ?? mimeFor(a.name), size: a.size, sha256: a.sha256 }).catch(async e => {
        if (e instanceof NotFound && await api('GET', `/api/cards/${a.cardId}`).then(() => true, () => false)) throw new ToolError('An dieser Karte lassen sich mit diesem Schlüssel keine Anhänge hinzufügen: Die Person ist im Board nur Betrachter.');
        throw e;
      });
      return { url: r.url, command: `curl -sS --fail-with-body -T DATEI '${r.url}'`, expiresAt: r.expiresAt, tries: r.tries, size: a.size, sha256: a.sha256.toLowerCase() };
    } },
  { name: 'delete_card', description: 'Löscht eine Karte: Sie kommt in den Papierkorb des Boards und lässt sich eine Zeit lang wiederherstellen (list_trash, restore_card). Funktioniert nur, wenn der Besitzer dem Schlüssel das Löschen erlaubt hat; sonst Fehler.',
    schema: z.object({ cardId: id }),
    run: async (a, api) => { await api('DELETE', `/api/cards/${a.cardId}`); return { ok: true }; } },
  // Papierkorb: ansehen und wiederherstellen wie Bearbeiter in der Oberfläche; endgültig löschen und leeren bleiben der Projektleitung in Pinak vorbehalten
  { name: 'list_trash', description: 'Zeigt den Papierkorb eines Boards: gelöschte Karten (neueste zuerst, höchstens 500) mit Liste, Zeitpunkt des Löschens, Person und Zeitpunkt, an dem die Karte endgültig gelöscht wird. listGone: true = die Liste wurde mitgelöscht, die Karte kommt beim Wiederherstellen in die erste Liste des Boards. fromArchive: true = die Karte wurde aus dem Archiv gelöscht und kommt beim Wiederherstellen zurück ins Archiv.',
    schema: z.object({ boardId: id.describe('Id des Boards (aus list_boards)') }),
    run: async (a, api) => {
      const r = await api('GET', `/api/boards/${a.boardId}/trash`);
      return { days: r.days, total: r.total, cards: r.cards.map((c: any) => ({ id: c.id, title: c.title, list: c.list, ...(c.listGone ? { listGone: true } : {}), ...(c.fromArchive ? { fromArchive: true } : {}), deletedAt: c.deletedAt, deletedBy: c.deletedBy, purgeAt: c.purgeAt })) };
    } },
  { name: 'restore_card', description: 'Holt eine Karte aus dem Papierkorb zurück (Id aus list_trash): Sie kommt oben in ihre alte Liste, wurde die Liste mitgelöscht, in die erste Liste des Boards. Labels, Checklisten, Anhänge und Kommentare bleiben erhalten. Gibt die Zielliste zurück.',
    schema: z.object({ cardId: id }),
    run: async (a, api) => { const r = await api('POST', `/api/cards/${a.cardId}/restore`); return { ok: true, listId: r.listId, list: r.list, moved: r.moved, ...(r.archived ? { archived: true } : {}) }; } },
  // Archiv: archivieren und zurückholen wie Bearbeiter in der Oberfläche, ohne Löschfreigabe; ganze Listen archivieren nur die Projektleitung in Pinak
  { name: 'archive_card', description: 'Archiviert eine Karte: Sie verschwindet aus dem Board, bleibt aber vollständig erhalten und lesbar (get_card, search_cards) und lässt sich mit unarchive_card zurückholen. Archivierte Karten lassen sich nicht ändern. Ein laufender Timer auf der Karte endet. Gut für erledigte Karten, die nicht mehr im Board stehen sollen.',
    schema: z.object({ cardId: id }),
    run: async (a, api) => { await api('POST', `/api/cards/${a.cardId}/archive`); return { ok: true }; } },
  { name: 'unarchive_card', description: 'Holt eine archivierte Karte zurück ins Board (Id aus search_cards mit archived: true): Sie kommt oben in ihre alte Liste, gibt es die Liste nicht mehr, in die erste Liste des Boards. Gibt die Zielliste zurück.',
    schema: z.object({ cardId: id }),
    run: async (a, api) => { const r = await api('POST', `/api/cards/${a.cardId}/unarchive`); return { ok: true, listId: r.listId, list: r.list, moved: r.moved }; } },
];

type Limits = { limit: number; internal: string; keyUser: (key: string) => Promise<string | undefined> };

export function registerMcp(app: FastifyInstance, base: string, { limit, internal, keyUser }: Limits) {
  const reject = (reply: any, code: number, msg: string) => reply.code(code).send({ error: msg });
  // Grenze je Person (nicht je Schlüssel, sonst vervielfachen weitere Schlüssel sie): Werkzeugaufrufe in festen Minutenfenstern, im Arbeitsspeicher wie das Limit je IP.
  // Ein Werkzeug zählt einmal, egal wie viele interne API-Aufrufe es braucht; initialize, ping und tools/list zählen nicht.
  const calls = new Map<string, { start: number; n: number }>();
  setInterval(() => { const t = Date.now(); for (const [k, w] of calls) if (t - w.start >= 60_000) calls.delete(k); }, 60_000).unref();
  const slot = (uid: string) => { const t = Date.now(); let w = calls.get(uid); if (!w || t - w.start >= 60_000) calls.set(uid, w = { start: t, n: 0 }); return w; };
  // Werkzeuge einer Person laufen nacheinander (auch über mehrere gleichzeitige POSTs): ein Werkzeug kann viele interne API-Aufrufe brauchen
  // (set_card_labels bis zu 100), parallel würde eine Person sonst den Datenbank-Pool für alle belegen. Die Grenze oben hält die Warteschlange kurz.
  const queue = new Map<string, Promise<unknown>>();
  const serial = <T>(uid: string, fn: () => Promise<T>): Promise<T> => {
    const p = (queue.get(uid) ?? Promise.resolve()).then(fn), tail = p.catch(() => {});
    queue.set(uid, tail); void tail.then(() => { if (queue.get(uid) === tail) queue.delete(uid); });
    return p;
  };
  const waitOf = (w: { start: number }) => Math.max(1, Math.ceil((w.start + 60_000 - Date.now()) / 1000));
  const busy = (s: number) => `Zu viele Werkzeugaufrufe (höchstens ${limit} pro Minute), bitte in ${s} s erneut versuchen.`;
  const toolList = TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: (({ $schema, ...s }) => s)(z.toJSONSchema(t.schema) as any) }));

  // interner Aufruf der REST-API mit demselben Schlüssel; Fehler der API werden zu verständlichen Tool-Fehlern
  const apiFor = (req: FastifyRequest): Api => async (method, url, body, raw) => {
    const type = raw ? { 'content-type': raw.type } : body === undefined ? {} : { 'content-type': 'application/json' };
    const res = await app.inject({ method: method as any, url, headers: { authorization: req.headers.authorization!, 'x-pinak-internal': internal, ...type }, payload: raw ? raw.payload : body === undefined ? undefined : JSON.stringify(body), remoteAddress: req.ip });
    const json = res.body ? (() => { try { return JSON.parse(res.body); } catch { return undefined; } })() : undefined;
    if (res.statusCode < 300) return json;
    if (res.statusCode === 401) throw new AuthError('Der API-Schlüssel ist ungültig, abgelaufen oder gesperrt.');
    if (res.statusCode === 403) throw new ToolError(json?.error === 'forbidden' ? 'Dieser Schlüssel darf das nicht (z. B. Löschen ohne Freigabe).' : String(json?.error ?? 'Nicht erlaubt.'));
    if (res.statusCode === 404) throw new NotFound('Nicht gefunden, oder dieser Schlüssel hat darauf keinen Zugriff.');
    if (res.statusCode === 409 && json?.code === 'archived') throw new ToolError('Die Karte ist archiviert und lässt sich nicht ändern; erst mit unarchive_card zurückholen.');
    if (res.statusCode === 409 && json?.code && json.code !== 'conflict' && json.error) throw new ToolError(String(json.error)); // etwa Speicher des Projekts voll
    if (res.statusCode === 409) throw new ToolError(`Konflikt: ${JSON.stringify(json ?? {})}`);
    if (res.statusCode === 507) throw new ToolError(String(json?.error ?? 'Der Speicher des Servers ist fast voll.'));
    if (res.statusCode === 429) throw new ToolError('Zu viele Anfragen, bitte kurz warten.');
    if (res.statusCode < 500) throw new ToolError(`Anfrage abgelehnt: ${json?.error ?? res.statusCode}`);
    throw new Error(`interner Aufruf ${method} ${url}: ${res.statusCode}`);
  };

  const handle = async (m: any, req: FastifyRequest, uid: string): Promise<object | null> => {
    const rpc = (result: unknown) => ({ jsonrpc: '2.0', id: m.id, result });
    const err = (code: number, message: string) => ({ jsonrpc: '2.0', id: m.id ?? null, error: { code, message } });
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return err(-32600, 'Ungültige Anfrage');
    if (m.id === undefined) return null; // Benachrichtigung (z. B. notifications/initialized): keine Antwort
    const api = apiFor(req);
    switch (m.method) {
      case 'initialize': {
        await api('GET', '/api/me'); // Schlüssel schon hier prüfen
        const v = m.params?.protocolVersion;
        return rpc({ protocolVersion: PROTOCOLS.includes(v) ? v : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: 'pinak', version: APP_VERSION }, instructions: INSTRUCTIONS });
      }
      case 'ping': return rpc({});
      case 'tools/list': await api('GET', '/api/me'); return rpc({ tools: toolList });
      case 'tools/call': {
        const t = TOOLS.find(x => x.name === m.params?.name);
        if (!t) return err(-32602, `Unbekanntes Werkzeug: ${String(m.params?.name).slice(0, 100)}`);
        const args = t.schema.safeParse(m.params?.arguments ?? {});
        if (!args.success) return rpc({ isError: true, content: [{ type: 'text', text: `Ungültige Eingabe: ${args.error.issues.map(i => `${i.path.join('.') || 'Eingabe'}: ${i.message}`).join('; ')}` }] });
        const w = slot(uid); // vor dem ersten await: Aufrufe eines Stapels zählen der Reihe nach
        if (w.n >= limit) return rpc({ isError: true, content: [{ type: 'text', text: busy(waitOf(w)) }] });
        w.n++;
        try { return rpc({ content: [{ type: 'text', text: JSON.stringify(await serial(uid, () => t.run(args.data, api))) }] }); }
        catch (e) {
          if (e instanceof AuthError) throw e;
          if (e instanceof ToolError) return rpc({ isError: true, content: [{ type: 'text', text: e.message }] });
          req.log.error(e); return rpc({ isError: true, content: [{ type: 'text', text: 'Interner Fehler' }] });
        }
      }
      default: return err(-32601, 'Methode nicht unterstützt');
    }
  };

  // Platz für eine Datei aus add_attachment (base64); sonst genügte 1 MB
  // Origin und Schlüssel prüft onRequest, also bevor der Rumpf (bis etwa 34 MB) gelesen und als JSON geparst wird: ohne gültigen Schlüssel kostet eine Anfrage keinen Speicher
  const authorize = async (req: FastifyRequest, reply: FastifyReply) => {
    // Nur Schlüssel, nie Cookies. Ein Browser-Aufruf von fremder Seite (Origin) wird abgewiesen (Schutz vor DNS-Rebinding).
    if (req.headers.origin && req.headers.origin !== base) return reject(reply, 403, 'forbidden');
    if (!/^Bearer pk_[\w-]{43}$/.test(req.headers.authorization ?? '')) return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'unauthenticated' });
    // unbekannter, widerrufener oder abgelaufener Schlüssel: gleich hier ablehnen (zählt nicht als Person); die Gruppenprüfung folgt beim internen Aufruf
    const uid = await keyUser(req.headers.authorization!.slice(7));
    if (!uid) return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'unauthenticated' });
    req.uid = uid;
  };
  app.post('/mcp', { bodyLimit: Math.ceil(MCP_FILE_MAX * 4 / 3) + 1024 ** 2, onRequest: authorize }, async (req, reply) => {
    const uid = req.uid;
    const batch = Array.isArray(req.body), msgs: any[] = batch ? (req.body as any[]) : [req.body];
    if (!msgs.length || msgs.length > 20) return reply.code(400).send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Ungültige Anfrage' } });
    // Grenze schon ausgeschöpft und Werkzeuge erbeten: die ganze Anfrage mit 429 ablehnen (im Stapel erst später erreicht: Werkzeugfehler je Aufruf)
    const w = slot(uid);
    if (w.n >= limit && msgs.some(m => m?.method === 'tools/call')) {
      const s = waitOf(w);
      return reply.code(429).header('retry-after', s).send({ jsonrpc: '2.0', id: batch ? null : msgs[0]?.id ?? null, error: { code: -32000, message: busy(s) } });
    }
    try {
      const out: object[] = []; for (const m of msgs) { const r = await handle(m, req, uid); if (r) out.push(r); } // Stapel der Reihe nach, nicht parallel
      if (!out.length) return reply.code(202).send();
      return batch ? out : out[0];
    } catch (e: any) {
      // ungültiger, abgelaufener oder gesperrter Schlüssel (auch mitten im Tool-Aufruf)
      if (e instanceof AuthError) return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'unauthenticated' });
      throw e;
    }
  });
  // zustandslos: kein Ereignisstrom und keine Sitzungen
  app.route({ method: ['GET', 'DELETE'], url: '/mcp', handler: async (_req, reply) => reply.code(405).header('allow', 'POST').send({ error: 'method not allowed' }) });
}
