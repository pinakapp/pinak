// Reine Hilfen für Protokoll und Fehlerbehandlung (ohne Abhängigkeiten, Test: node dev/logsafe-test.mjs).

// Fehler fürs Protokoll: Drizzle schreibt die Parameter der Abfrage in die Meldung („Failed query: … params: <Titel>,<Beschreibung>,…“), Postgres nennt in `detail`
// Werte („Key (email)=(…) already exists“). Beides sind Inhalte der Personen und gehört nicht ins Protokoll; übrig bleiben Art, Meldung, Stelle und Kennwerte
const PARAMS = /\nparams: [\s\S]*?(?=\n {4}at |$)/;
const clip = (v: unknown) => typeof v === 'string' ? v.replace(PARAMS, '\nparams: …') : String(v ?? '');
export function safeErr(e: any): { type: string; message: string; stack: string; [k: string]: unknown } {
  if (!e || typeof e !== 'object') return { type: typeof e, message: String(e), stack: '' };
  const out: { type: string; message: string; stack: string; [k: string]: unknown } = { type: e.constructor?.name ?? 'Error', message: clip(e.message), stack: clip(e.stack) };
  for (const k of ['code', 'statusCode', 'table', 'constraint', 'routine']) if (e[k] !== undefined) out[k] = e[k];
  if (e.cause && typeof e.cause === 'object' && e.cause !== e) out.cause = { type: e.cause.constructor?.name, message: clip(e.cause.message), ...(e.cause.code ? { code: e.cause.code } : {}) };
  return out;
}

// Datenbank gerade nicht erreichbar (Neustart, Verbindung abgebrochen, Pool wartet zu lange): 503 statt 500, die Oberfläche wiederholt dann
const DB_DOWN_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', '57P01', '57P02', '57P03', '08000', '08001', '08003', '08006']);
const DB_DOWN_TEXT = /timeout exceeded when trying to connect|Connection terminated|the database system is (starting up|shutting down)/i;
export const dbDown = (e: any): boolean => !!e && typeof e === 'object' && (DB_DOWN_CODES.has(e.code) || DB_DOWN_TEXT.test(String(e.message ?? '')) || (e.cause !== e && dbDown(e.cause)));

// NUL-Zeichen: Postgres speichert \u0000 in keinem Text, die Anfrage endete sonst mit 500. Prüft Werte rekursiv (Tiefe begrenzt)
export const hasNul = (v: unknown, depth = 0): boolean => typeof v === 'string' ? v.includes('\u0000')
  : depth < 64 && v !== null && typeof v === 'object' && !Buffer.isBuffer(v) && Object.values(v as object).some(x => hasNul(x, depth + 1));
