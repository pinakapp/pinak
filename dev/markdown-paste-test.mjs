// Test von web/src/pasteMarkdown.ts (Markdown beim Einfügen): Aufruf `node dev/markdown-paste-test.mjs` im Projektordner (bündelt das Modul per esbuild in /tmp)
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
const out = '/tmp/markdown-paste-test.mjs';
await build({ entryPoints: ['web/src/pasteMarkdown.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
const { looksLikeMarkdown: L, markdownToHtml: H, isCodeClipboard: C } = await import(pathToFileURL(out).href + '?' + Date.now());
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, '\n     war      ', JSON.stringify(a), '\n     erwartet ', JSON.stringify(b)); } };

// Erkennung: ja
for (const [n, t] of [['Überschrift', '# Titel'], ['Überschrift ##', 'Text\n## Abschnitt\nmehr'], ['zwei Listenpunkte', '- eins\n- zwei'], ['nummeriert', '1. eins\n2. zwei'], ['Aufgaben', '- [ ] a\n- [x] b'],
  ['Zitat', '> zitiert'], ['Codezaun', '```js\nlet a\n```'], ['Tabelle', '| a | b |\n|---|---|\n| 1 | 2 |'], ['Tabelle ohne Randstriche', 'a | b\n--- | ---\n1 | 2'], ['Link', 'siehe [Doku](https://example.org)'], ['CRLF', '- a\r\n- b']])
  eq(`erkannt: ${n}`, L(t), true);
// Erkennung: nein
for (const [n, t] of [['Satz', 'Ein ganz normaler Satz.'], ['Mehrzeiliger Text', 'Hallo,\nwie geht es?\nLG'], ['ein Bindestrich-Satz', '- nur einer'], ['Hashtag', '#pinak ist toll'], ['Adresse', 'https://example.org/a'],
  ['nur fett', 'das ist **fett**'], ['einzelner Codezaun', '```'], ['Trennstrich ohne Spalten', 'a\n---\nb'], ['Gedankenstrich', 'Datum – Ort']])
  eq(`nicht erkannt: ${n}`, L(t), false);

// Abbildung
eq('Überschriften zwei Stufen tiefer', H('# a\n## b\n### c\n#### d'), '<h3>a</h3><h4>b</h4><h5>c</h5><h5>d</h5>');
eq('Liste', H('- a\n- **b**'), '<ul><li>a</li><li><strong>b</strong></li></ul>');
eq('verschachtelt', H('- a\n  - b'), '<ul><li>a<ul><li>b</li></ul></li></ul>');
eq('nummeriert ohne Startnummer', H('3. a\n4. b'), '<ol><li>a</li><li>b</li></ol>');
eq('Aufgaben als Zeichen', H('- [ ] offen\n- [x] fertig'), '<ul><li>☐ offen</li><li>☑ fertig</li></ul>');
eq('Zeilenumbruch bleibt', H('Zeile 1\nZeile 2'), '<p>Zeile 1<br>Zeile 2</p>');
eq('Zitat', H('> z'), '<blockquote><p>z</p></blockquote>');
eq('Codeblock ohne Sprache, maskiert', H('```js\nif (a < b) x()\n```'), '<pre><code>if (a &lt; b) x()</code></pre>');
eq('Tabelle', H('| a | b |\n|:--|--:|\n| 1 | 2 |'), '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>');
eq('Trennlinie', H('a\n\n---\n\nb'), '<p>a</p><hr><p>b</p>');
eq('Link', H('[x](https://e.org)'), '<p><a href="https://e.org">x</a></p>');
eq('Bild wird Link', H('![Bild](https://e.org/a.png)'), '<p><a href="https://e.org/a.png">Bild</a></p>');
eq('rohes HTML bleibt Text', H('<script>alert(1)</script>\n\nund <b>fett</b>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><p>und &lt;b&gt;fett&lt;/b&gt;</p>');
eq('Inline-Formate', H('**f** *k* ~~d~~ `c`'), '<p><strong>f</strong> <em>k</em> <s>d</s> <code>c</code></p>');

// Zwischenablage aus Editoren
eq('VS Code am Typ', C('<div><span>x</span></div>', ['text/plain', 'text/html', 'vscode-editor-data']), true);
eq('IDE: pre', C('<pre style="color:#000">- a</pre>', ['text/plain', 'text/html']), true);
eq('IDE: monospace', C('<div style="font-family: Menlo, monospace;"><span>- a</span></div>', ['text/html']), true);
eq('Browser-HTML mit Liste', C('<ul><li>a</li></ul><pre>x</pre>', ['text/html']), false);
eq('Word/Docs ohne Festbreite', C('<span style="font-family:Calibri">a</span>', ['text/html']), false);

console.log(fail ? `\n${fail} Fehler` : '\nalles ok'); process.exit(fail ? 1 : 0);
