// Formatleiste der Kommentare: setzt Markdown-Zeichen in ein Textfeld (ohne DOM, Test `node dev/md-format-test.mjs`).
// Eingabe: Text und Auswahl, Ausgabe: zu ersetzender Bereich, neuer Inhalt und die Auswahl danach. Ein zweiter Aufruf nimmt die Zeichen wieder weg.
export type MdKind = 'bold' | 'italic' | 'strike' | 'code' | 'ul' | 'ol' | 'quote' | 'link';
export type MdEdit = { from: number; to: number; insert: string; selStart: number; selEnd: number };

const MARK: Record<'bold' | 'italic' | 'strike' | 'code', string> = { bold: '**', italic: '*', strike: '~~', code: '`' };
// Länge der Folge des Zeichens c vor bzw. ab Stelle i
const runBefore = (s: string, i: number, c: string) => { let n = 0; while (i - n - 1 >= 0 && s[i - n - 1] === c) n++; return n; };
const runAfter = (s: string, i: number, c: string) => { let n = 0; while (i + n < s.length && s[i + n] === c) n++; return n; };
// passt eine Folge zur Marke? Kursiv (*) nur bei ungerader Zahl (** ist fett, *** fett und kursiv)
const fits = (m: string, n: number) => (m === '*' ? n % 2 === 1 : n >= m.length);

function inline(m: string, s: string, a: number, b: number): MdEdit {
  while (a < b && /\s/.test(s[a])) a++; // Leerraum am Rand bleibt außen (**Wort ** wäre kein Fett)
  while (b > a && /\s/.test(s[b - 1])) b--;
  const sel = s.slice(a, b), c = m[0], L = m.length;
  // schon umschlossen (auch leere Auswahl zwischen den Zeichen): wegnehmen
  if (fits(m, runBefore(s, a, c)) && fits(m, runAfter(s, b, c)) && !sel.includes('\n'))
    return { from: a - L, to: b + L, insert: sel, selStart: a - L, selEnd: b - L };
  // Zeichen in der Auswahl: wegnehmen
  if (sel.length >= 2 * L && !sel.includes('\n') && fits(m, runAfter(sel, 0, c)) && fits(m, runBefore(sel, sel.length, c))) {
    const inner = sel.slice(L, -L); return { from: a, to: b, insert: inner, selStart: a, selEnd: a + inner.length };
  }
  // mehrere Zeilen: jede Zeile für sich (Markdown formatiert nicht über Zeilen hinweg)
  if (sel.includes('\n')) {
    const insert = sel.split('\n').map(l => { const x = /^(\s*)(.*?)(\s*)$/.exec(l)!; return x[2] ? `${x[1]}${m}${x[2]}${m}${x[3]}` : l; }).join('\n');
    return { from: a, to: b, insert, selStart: a, selEnd: a + insert.length };
  }
  return { from: a, to: b, insert: m + sel + m, selStart: a + L, selEnd: a + L + sel.length };
}

const LIST = /^(\s*)(?:[-*+]|\d+[.)])\s+/, IS: Record<'ul' | 'ol' | 'quote', RegExp> = { ul: /^\s*[-*+]\s+/, ol: /^\s*\d+[.)]\s+/, quote: /^>\s?/ };
function block(kind: 'ul' | 'ol' | 'quote', s: string, a: number, b: number): MdEdit {
  const from = s.lastIndexOf('\n', a - 1) + 1;
  let to = s.indexOf('\n', b > a && s[b - 1] === '\n' ? b - 1 : b); if (to < 0) to = s.length;
  const lines = s.slice(from, to).split('\n'), used = lines.filter(l => l.trim());
  const off = used.length > 0 && used.every(l => IS[kind].test(l));
  let n = 0;
  const out = lines.map(l => {
    if (off) return l.replace(IS[kind], (x: string) => (kind === 'quote' ? '' : /^\s*/.exec(x)![0]));
    if (!l.trim() && lines.length > 1) return l; // Leerzeilen zwischen Absätzen bleiben leer
    if (kind === 'quote') return `> ${l}`;
    const p = kind === 'ul' ? '- ' : `${++n}. `, x = LIST.exec(l);
    return x ? x[1] + p + l.slice(x[0].length) : p + l;
  });
  const insert = out.join('\n');
  // nur ein Cursor: er bleibt an seiner Stelle im Text der Zeile, sonst ist der ganze Bereich ausgewählt
  if (a === b) { const c = Math.max(from, a + out[0].length - lines[0].length); return { from, to, insert, selStart: c, selEnd: c }; }
  return { from, to, insert, selStart: from, selEnd: from + insert.length };
}

function link(s: string, a: number, b: number): MdEdit {
  while (a < b && /\s/.test(s[a])) a++;
  while (b > a && /\s/.test(s[b - 1])) b--;
  const sel = s.slice(a, b);
  // Auswahl ist eine Adresse: sie wird das Ziel, der Cursor steht im Linktext
  if (/^(https?:\/\/|www\.)\S+$/i.test(sel)) return { from: a, to: b, insert: `[](${/^www\./i.test(sel) ? 'https://' + sel : sel})`, selStart: a + 1, selEnd: a + 1 };
  if (!sel) return { from: a, to: b, insert: '[](https://)', selStart: a + 1, selEnd: a + 1 };
  const at = a + sel.length + 3; // Adresse ausgewählt, Tippen ersetzt sie
  return { from: a, to: b, insert: `[${sel}](https://)`, selStart: at, selEnd: at + 8 };
}

// Link mit festem Ziel (Anhang der Karte als att:<Id> oder eingetippte Adresse): die Auswahl wird der Linktext, ohne Auswahl der Name; Cursor dahinter
export function mdLinkTo(s: string, start: number, end: number, target: string, name: string): MdEdit {
  let a = Math.min(start, end), b = Math.max(start, end);
  while (a < b && /\s/.test(s[a])) a++;
  while (b > a && /\s/.test(s[b - 1])) b--;
  const text = (s.slice(a, b) || name).replace(/([[\]\\])/g, '\\$1'), insert = `[${text}](${target})`;
  return { from: a, to: b, insert, selStart: a + insert.length, selEnd: a + insert.length };
}

export function mdFormat(kind: MdKind, s: string, start: number, end: number): MdEdit {
  const a = Math.min(start, end), b = Math.max(start, end);
  return kind === 'link' ? link(s, a, b) : kind === 'ul' || kind === 'ol' || kind === 'quote' ? block(kind, s, a, b) : inline(MARK[kind], s, a, b);
}
