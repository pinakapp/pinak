// Befehl im Container: Projekt aus Export wiederherstellen, ohne Grenze für die Dateigröße und ohne Browser (für Administratoren, Anleitung docs/betreiben/04-updates-und-sicherung.md).
//   docker exec -i <Container> node dist/import.js - --lead <E-Mail> [--name "<Projektname>"] [--yes]  < pinak-Projekt.zip
//   docker exec <Container> node dist/import.js /pfad/im/container.zip --lead <E-Mail> …
// Ohne --yes nur die Vorschau (nichts wird geändert). Die Person unter --lead muss sich schon angemeldet haben und in der Gruppe der Projektleiter sein; sie leitet das neue Projekt.
// Gleiche Prüfungen und Grenzen wie im Browser (../import.ts), nur ohne IMPORT_MAX_GB. Ausgaben sind Protokoll und bleiben im Code (keine Oberflächentexte).
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { pool } from './db';
import { API, say } from './texts';
import { UPLOADS } from './config';
import { ImportError, dropFile, inspect, restore, type Preview } from './import';

const args = process.argv.slice(2), opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const file = args[0], lead = opt('--lead'), yes = args.includes('--yes');
const out = (s = '') => process.stdout.write(s + '\n');
let path = file, temp = false;
const stop = async (msg: string, code = 1) => { if (msg) (code ? process.stderr : process.stdout).write(msg + '\n'); if (temp) await dropFile(path); await pool.end().catch(() => {}); process.exit(code); };
const problem = (e: ImportError) => say(API[e.code], e.vars);

if (!file || file.startsWith('--') || !lead) await stop('Aufruf: node dist/import.js <Datei.zip | -> --lead <E-Mail> [--name "<Projektname>"] [--yes]\n  - liest die Datei von der Standardeingabe (docker exec -i … < export.zip)\n  ohne --yes: nur Vorschau, nichts wird geändert');
const who = (await pool.query('SELECT id, name, can_lead FROM users WHERE lower(email)=lower($1) LIMIT 2', [lead])).rows;
if (who.length !== 1) await stop(who.length ? `Mehrere Konten mit der E-Mail ${lead}.` : `Unter ${lead} hat sich noch niemand angemeldet. Die Person muss Pinak zuerst einmal öffnen.`);
if (!who[0].can_lead) await stop(`${who[0].name} ist nicht in der Gruppe der Projektleiter (OIDC_LEAD_GROUP) und kann das Projekt nicht leiten.`);

if (file === '-') { path = `${UPLOADS}/import-${randomUUID()}.zip`; temp = true; await pipeline(process.stdin, createWriteStream(path)); }
const ROLE: Record<string, string> = { lead: 'Projektleitung', editor: 'Bearbeiter', viewer: 'Betrachter' };
const show = (p: Preview) => {
  out(`Projekt „${p.name}“, exportiert am ${new Date(p.exportedAt).toLocaleString('de-AT')} (Pinak ${p.app || '?'}, Format ${p.version})`);
  out(`  ${p.boards} Boards, ${p.lists} Listen, ${p.cards} Karten (davon ${p.archived} archiviert), ${p.comments} Kommentare`);
  out(`  ${p.attachments} Anhänge (${(p.bytes / 1024 ** 2).toFixed(1)} MB), ${p.times} Zeiteinträge, ${p.history} Einträge im Verlauf${p.historyOff ? ' (Verlauf hier abgeschaltet)' : ''}`);
  out('Personen, die aufgenommen werden:');
  for (const x of p.people) out(`  ${x.name} <${x.email ?? '–'}>: ${ROLE[x.role]}${x.role === 'lead' ? '' : ` in ${x.boards} Board(s)`}`);
  if (p.unknown.length) { out('Hier unbekannt (Zuordnungen fallen weg, Kommentare als „Ehemalige Person“, ihre Zeiten entfallen):'); for (const x of p.unknown) out(`  ${x.name} <${x.email ?? '–'}>`); }
  const sk = p.skipped;
  if (sk.files || sk.times || sk.running) out(`Ausgelassen: ${sk.files} Anhänge ohne Datei im Export, ${sk.times} Zeiteinträge unbekannter Personen, ${sk.running} laufende Timer`);
  for (const x of p.problems) out(`PROBLEM: ${x.error}`);
};
try {
  if (!yes) {
    const p = await inspect(path, who[0].id); show(p);
    await stop(p.problems.length ? '\nSo lässt sich das Projekt nicht wiederherstellen.' : `\nZum Wiederherstellen denselben Befehl mit --yes aufrufen${file === '-' ? ' (die Datei erneut über die Standardeingabe)' : ''}.`, p.problems.length ? 1 : 0);
  }
  const r = await restore(path, who[0].id, opt('--name'));
  show(r);
  await stop(`\nWiederhergestellt als neues Projekt ${r.projectId} in ${(r.ms / 1000).toFixed(1)} s; Leitung: ${who[0].name}.`, 0);
} catch (e) {
  await stop(e instanceof ImportError ? `Abgelehnt: ${problem(e)}` : `Fehler: ${(e as Error).message}`);
}
