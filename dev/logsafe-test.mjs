// Test von server/logsafe.ts (Fehler fürs Protokoll ohne Inhalte, Datenbank weg, NUL-Zeichen): Aufruf `node dev/logsafe-test.mjs` im Projektordner (bündelt das Modul per esbuild in /tmp)
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
const out = '/tmp/logsafe-test.mjs';
await build({ entryPoints: ['server/logsafe.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
const T = await import(pathToFileURL(out).href + '?' + Date.now());
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, '\n     war     ', JSON.stringify(a), '\n     erwartet', JSON.stringify(b)); } };

// Drizzle: „Failed query: …\nparams: …“ in Meldung und Stack, Ursache von Postgres mit detail
class DrizzleQueryError extends Error {}
const cause = Object.assign(new Error('duplicate key value violates unique constraint "users_email"'), { code: '23505', detail: 'Key (email)=(anna@example.com) already exists.', constraint: 'users_email' });
const e = new DrizzleQueryError('Failed query: insert into "cards" ("title") values ($1)\nparams: Geheimer Titel,<p>Geheime\nBeschreibung</p>', { cause });
e.stack = `DrizzleQueryError: ${e.message}\n    at NodePgPreparedQuery.queryWithCache (file:///app/x.js:1:1)\n    at async y (file:///app/y.js:2:2)`;
const s = T.safeErr(e);
eq('Meldung ohne Parameter', s.message, 'Failed query: insert into "cards" ("title") values ($1)\nparams: …');
eq('Stack ohne Parameter, Stelle bleibt', s.stack, 'DrizzleQueryError: Failed query: insert into "cards" ("title") values ($1)\nparams: …\n    at NodePgPreparedQuery.queryWithCache (file:///app/x.js:1:1)\n    at async y (file:///app/y.js:2:2)');
eq('nirgends ein Inhalt', JSON.stringify(s).includes('Geheim') || JSON.stringify(s).includes('anna@'), false);
eq('Ursache mit Meldung und Code, ohne detail', s.cause, { type: 'Error', message: 'duplicate key value violates unique constraint "users_email"', code: '23505' });
eq('Art', s.type, 'DrizzleQueryError');
const pg = Object.assign(new Error('invalid input syntax for type uuid: "x"'), { code: '22P02', detail: 'geheim', table: 'cards', routine: 'string_to_uuid' });
eq('Postgres direkt: Code, Tabelle, Routine, ohne detail', (({ code, table, routine, detail }) => ({ code, table, routine, detail }))(T.safeErr(pg)), { code: '22P02', table: 'cards', routine: 'string_to_uuid', detail: undefined });
eq('kein Objekt', T.safeErr('kaputt'), { type: 'string', message: 'kaputt', stack: '' });
eq('gewöhnlicher Fehler bleibt', T.safeErr(new Error('x')).message, 'x');

// Datenbank nicht erreichbar
eq('ECONNREFUSED', T.dbDown(Object.assign(new Error('connect ECONNREFUSED 172.18.0.3:5432'), { code: 'ECONNREFUSED' })), true);
eq('Postgres startet (57P03)', T.dbDown(Object.assign(new Error('the database system is starting up'), { code: '57P03' })), true);
eq('Verbindung beendet (57P01) als Ursache von Drizzle', T.dbDown(new DrizzleQueryError('Failed query', { cause: Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }) })), true);
eq('Pool wartet zu lange', T.dbDown(new Error('timeout exceeded when trying to connect')), true);
eq('Verbindung abgebrochen', T.dbDown(new Error('Connection terminated unexpectedly')), true);
eq('Syntaxfehler ist kein Ausfall', T.dbDown(pg), false);
eq('undefined', T.dbDown(undefined), false);

// NUL-Zeichen
eq('Text mit NUL', T.hasNul('a\u0000b'), true);
eq('verschachtelt', T.hasNul({ a: [{ b: 'x' }, { c: ['y', 'z\u0000'] }] }), true);
eq('Schlüssel ohne NUL', T.hasNul({ a: 'ok', b: 1, c: null, d: true, e: [] }), false);
eq('undefined und Zahl', [T.hasNul(undefined), T.hasNul(5)], [false, false]);
eq('Buffer wird nicht durchsucht', T.hasNul(Buffer.from([0, 1, 2])), false);
let deep = 'x\u0000'; for (let i = 0; i < 100; i++) deep = [deep];
eq('Tiefe begrenzt (kein Stapelüberlauf)', T.hasNul(deep), false);

console.log(fail ? `${fail} fehlgeschlagen` : 'alle ok'); process.exit(fail ? 1 : 0);
