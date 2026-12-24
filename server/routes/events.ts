// Echtzeit per Server-Sent Events je Board (/api/boards/:id/events).
import type { ServerResponse } from 'node:http';
import { pool } from '../db';
import { err } from '../texts';
import { app, bus } from '../app';
import { MAX_SSE_PER_USER, SSE_PING_MS } from '../config';
import { pid, can } from '../core';

// ---------- Realtime via SSE ----------
export const sseCount = new Map<string, number>(), sseOpen = new Set<ServerResponse>();
// Offene Verbindungen mit Sitzung, Person und Board: ein gemeinsamer Takt sendet allen den Ping und prüft alle in EINER Abfrage, ob Sitzung und Zugriff aufs Board
// noch gelten (Abmelden, Ablauf, Sperre, Entfernen aus dem Board); sonst schließt er die Verbindung. Früher lief je Verbindung ein eigener Takt mit zwei Abfragen.
// Ping mit dem Takt in ms: bleibt er länger als zweimal aus, prüft die Oberfläche die Verbindung (Zug-WLAN im Tunnel: kein Fehler, nur Stille)
const PING = `event: ping\ndata: ${SSE_PING_MS}\n\n`;
const conns = new Map<ServerResponse, { sid: string; uid: string; board: string }>();
let checking = false;
setInterval(async () => {
  if (!conns.size) return;
  const list = [...conns];
  for (const [res] of list) res.write(PING); // echtes Ereignis statt Kommentar: die Oberfläche sieht es und erkennt daran eine hängende Verbindung
  if (checking) return; // die vorige Prüfung läuft noch (Datenbank langsam): nicht stapeln
  checking = true;
  try {
    const ok = new Set((await pool.query(`SELECT x.i FROM unnest($1::text[], $2::uuid[], $3::uuid[]) WITH ORDINALITY x(sid, uid, board, i)
      WHERE EXISTS (SELECT 1 FROM sessions s WHERE s.id=x.sid AND s.expires_at>now()) AND board_level(x.board, x.uid) >= 1`,
      [list.map(([, c]) => c.sid), list.map(([, c]) => c.uid), list.map(([, c]) => c.board)])).rows.map(r => Number(r.i)));
    list.forEach(([res], i) => { if (!ok.has(i + 1)) res.end(); });
  } catch { /* DB kurz nicht erreichbar: Verbindungen bleiben */ } finally { checking = false; }
}, SSE_PING_MS).unref();
export const sseStats = () => conns.size;

app.get('/api/boards/:id/events', async (req, reply) => {
  const id = pid(req);
  if (!(await can(id, req, 1))) return reply.code(404).send(err('not-found'));
  if ((sseCount.get(req.uid) ?? 0) >= MAX_SSE_PER_USER) return reply.code(429).send(err('too-many-connections'));
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  reply.raw.write(PING); // Header sofort senden, sonst gilt die Verbindung erst nach dem ersten Ping als offen; nennt der Oberfläche auch den Takt
  const push = (meta: boolean) => reply.raw.write(meta ? 'data: board\n\n' : 'data: 1\n\n');
  const inbox = () => reply.raw.write('data: inbox\n\n'); // neue oder verschwundene Benachrichtigung für diese Person
  const uid = req.uid;
  conns.set(reply.raw, { sid: req.sid, uid, board: id });
  bus.on(id, push); bus.on('u:' + uid, inbox);
  sseCount.set(uid, (sseCount.get(uid) ?? 0) + 1); sseOpen.add(reply.raw);
  req.raw.on('close', () => {
    conns.delete(reply.raw); bus.off(id, push); bus.off('u:' + uid, inbox); sseOpen.delete(reply.raw);
    const n = (sseCount.get(uid) ?? 1) - 1; if (n > 0) sseCount.set(uid, n); else sseCount.delete(uid);
  });
});
