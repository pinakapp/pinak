// Test von web/src/mdFormat.ts (Formatleiste der Kommentare): Aufruf `node dev/md-format-test.mjs` im Projektordner (bündelt das Modul per esbuild in /tmp)
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
const out = '/tmp/md-format-test.mjs';
await build({ entryPoints: ['web/src/mdFormat.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
const { mdFormat, mdLinkTo } = await import(pathToFileURL(out).href + '?' + Date.now());
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, '\n     war      ', JSON.stringify(a), '\n     erwartet ', JSON.stringify(b)); } };
// Eingabe mit Auswahl als [ … ] bzw. Cursor als |; Ergebnis ebenso
const parse = s => { const a = s.indexOf('['), c = s.indexOf('|'); if (c >= 0) return { s: s.replace('|', ''), a: c, b: c }; const b = s.indexOf(']') - 1; return { s: s.replace('[', '').replace(']', ''), a, b }; };
const run = (kind, input) => {
  const { s, a, b } = parse(input), e = mdFormat(kind, s, a, b), r = s.slice(0, e.from) + e.insert + s.slice(e.to);
  return e.selStart === e.selEnd ? r.slice(0, e.selStart) + '|' + r.slice(e.selStart) : r.slice(0, e.selStart) + '[' + r.slice(e.selStart, e.selEnd) + ']' + r.slice(e.selEnd);
};
const T = (kind, input, want) => eq(`${kind}: ${JSON.stringify(input)}`, run(kind, input), want);
// Klammern im Text selbst kommen in den Fällen nicht vor (außer beim Link, dort mit | geprüft)

// fett, kursiv, durchgestrichen, Code: umschließen, Auswahl bleibt auf dem Wort
T('bold', 'ein [Wort] hier', 'ein **[Wort]** hier');
T('italic', 'ein [Wort] hier', 'ein *[Wort]* hier');
T('strike', 'ein [Wort] hier', 'ein ~~[Wort]~~ hier');
T('code', 'ein [Wort] hier', 'ein `[Wort]` hier');
// Leerraum am Rand der Auswahl bleibt außen (Doppelklick wählt manchmal das Leerzeichen mit)
T('bold', 'ein [Wort ]hier', 'ein **[Wort]** hier');
// ohne Auswahl: Zeichen einsetzen, Cursor in der Mitte; noch einmal: wieder weg
T('bold', 'a |b', 'a **|**b');
T('bold', 'a **|**b', 'a |b');
T('italic', 'a |', 'a *|*');
// zweiter Klick nimmt die Zeichen wieder weg (außen oder in der Auswahl)
T('bold', 'ein **[Wort]** hier', 'ein [Wort] hier');
T('bold', 'ein [**Wort**] hier', 'ein [Wort] hier');
T('strike', '~~[x]~~', '[x]');
T('code', '`[x]`', '[x]');
// kursiv und fett auseinanderhalten
T('italic', '**[x]**', '***[x]***');
T('italic', '***[x]***', '**[x]**');
T('bold', '***[x]***', '*[x]*');
T('bold', '*[x]*', '***[x]***');
T('italic', '[**x**]', '*[**x**]*');
// mehrere Zeilen: jede Zeile für sich, Leerzeilen bleiben
T('bold', '[eins\n\nzwei]', '[**eins**\n\n**zwei**]');

// Listen und Zitat: ganze Zeilen, auch wenn nur ein Teil ausgewählt ist
T('ul', 'Ein|kauf', '- Ein|kauf');
T('ul', '- Ein|kauf', 'Ein|kauf');
T('ul', 'Ei[ns\nZw]ei', '[- Eins\n- Zwei]');
T('ul', '[- Eins\n- Zwei]', '[Eins\nZwei]');
T('ol', '[Eins\nZwei\nDrei]', '[1. Eins\n2. Zwei\n3. Drei]');
T('ol', '[1. Eins\n2. Zwei]', '[Eins\nZwei]');
T('ol', '[- Eins\n- Zwei]', '[1. Eins\n2. Zwei]'); // Aufzählung wird nummeriert
T('ul', '[1. Eins\n* Zwei]', '[- Eins\n- Zwei]');
T('ul', '[Eins\n\nZwei]', '[- Eins\n\n- Zwei]'); // Leerzeile bleibt leer
T('ul', '[Eins\n- Zwei]', '[- Eins\n- Zwei]'); // nicht alle sind Liste: alle werden Liste
T('ul', '  - Ein|ger', '  Ein|ger'); // Einrückung bleibt
T('ul', '|', '- |'); // leere Zeile: Zeichen, Cursor dahinter
T('quote', 'Satz|', '> Satz|');
T('quote', '> Satz|', 'Satz|');
T('quote', '[a\nb]', '[> a\n> b]');
T('ul', 'davor\n[Zeile\n]danach', 'davor\n[- Zeile]\ndanach'); // Auswahl bis zum Zeilenumbruch: nur die Zeile davor
T('ul', 'x\nZei|le\ny', 'x\n- Zei|le\ny');

// Link: Auswahl wird Text, Adresse ausgewählt; Adresse als Auswahl wird Ziel
eq('link: Auswahl wird Text, „https://“ ausgewählt', (() => { const s = 'siehe Angebot hier', e = mdFormat('link', s, 6, 13); return [s.slice(0, e.from) + e.insert + s.slice(e.to), e.insert.slice(e.selStart - e.from, e.selEnd - e.from)]; })(), ['siehe [Angebot](https://) hier', 'https://']);
eq('link: ohne Auswahl, Cursor im Text', (() => { const s = 'a ', e = mdFormat('link', s, 2, 2); return [s.slice(0, e.from) + e.insert, e.selStart, e.selEnd]; })(), ['a [](https://)', 3, 3]);
eq('link: Adresse ausgewählt', (() => { const s = 'x https://example.org/a y', e = mdFormat('link', s, 2, 23); return [s.slice(0, e.from) + e.insert + s.slice(e.to), e.selStart]; })(), ['x [](https://example.org/a) y', 3]);
eq('link: www.… bekommt https://', (() => { const s = 'www.example.org', e = mdFormat('link', s, 0, s.length); return e.insert; })(), '[](https://www.example.org)');
// Link mit festem Ziel (Anhang att:<Id>): Auswahl wird Text, sonst der Name; Cursor dahinter; Klammern im Namen maskiert
const A = 'att:0b1c2d3e-4f50-4617-8899-aabbccddeeff';
eq('linkTo: Auswahl wird Text', (() => { const s = 'siehe Plan hier', e = mdLinkTo(s, 6, 10, A, 'plan.pdf'); return [s.slice(0, e.from) + e.insert + s.slice(e.to), e.selStart === e.from + e.insert.length]; })(), [`siehe [Plan](${A}) hier`, true]);
eq('linkTo: ohne Auswahl der Name', (() => { const s = 'siehe ', e = mdLinkTo(s, 6, 6, A, 'plan.pdf'); return s.slice(0, e.from) + e.insert; })(), `siehe [plan.pdf](${A})`);
eq('linkTo: Leerzeichen am Rand der Auswahl bleiben draußen', (() => { const s = 'a  Plan  b', e = mdLinkTo(s, 1, 8, A, 'x'); return s.slice(0, e.from) + e.insert + s.slice(e.to); })(), `a  [Plan](${A})  b`);
eq('linkTo: Klammern im Namen maskiert', mdLinkTo('', 0, 0, A, 'Bild [1].png').insert, `[Bild \\[1\\].png](${A})`);

console.log(fail ? `\n${fail} Fehler` : '\nalles ok');
process.exit(fail ? 1 : 0);
