// Markdown beim Einfügen in die Beschreibung, bei MCP und in der Anzeige der Kommentare. Rein, ohne DOM: Test `node dev/markdown-paste-test.mjs`
import { Marked, type Tokens } from 'marked';

const HEADING = /^ {0,3}#{1,6}[ \t]+\S/, ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])[ \t]+\S/, QUOTE = /^ {0,3}>[ \t]?\S/, FENCE = /^ {0,3}(?:```|~~~)/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/, LINK = /\[[^\]\n]+\]\((?:https?:|mailto:)[^)\s]+\)/i;

// Lieber einmal zu wenig umwandeln als falsch: einzelne Zeilen ohne Blockzeichen erledigen die Inline-Regeln des Editors ohnehin
export function looksLikeMarkdown(text: string): boolean {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let items = 0, fences = 0;
  for (const l of lines) {
    if (HEADING.test(l) || QUOTE.test(l) || TABLE_SEP.test(l)) return true;
    if (ITEM.test(l)) items++;
    if (FENCE.test(l)) fences++;
  }
  return items >= 2 || fences >= 2 || LINK.test(text);
}

// Zwischenablage aus VS Code (und Cursor, VSCodium) oder einer IDE: HTML ist nur eingefärbter Quelltext, gemeint ist der Klartext
const STRUCT = /<(?:h[1-6]|ul|ol|li|table|a|img|blockquote|p)\b/i;
export function isCodeClipboard(html: string, types: readonly string[]): boolean {
  if (types.includes('vscode-editor-data')) return true;
  if (!html || STRUCT.test(html)) return false;
  return /<pre\b/i.test(html) || /font-family:[^;"]*monospace/i.test(html);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const md = new Marked({ gfm: true, breaks: true });
md.use({ renderer: {
  // Die Abschnitte des Kartendialogs sind selbst h3: alles zwei Stufen tiefer, ab ### h5
  heading({ tokens, depth }: Tokens.Heading) { const n = Math.min(depth + 2, 5); return `<h${n}>${this.parser.parseInline(tokens)}</h${n}>`; },
  // Aufgaben bleiben normale Listenpunkte mit Zeichen im Text
  checkbox({ checked }: Tokens.Checkbox) { return checked ? '☑ ' : '☐ '; },
  // Durchgestrichen wie im Editor als <s> (die Bereinigung kennt kein <del>)
  del({ tokens }: Tokens.Del) { return `<s>${this.parser.parseInline(tokens)}</s>`; },
  // Sprache fällt weg (keine Hervorhebung, clean() entfernt die Klasse ohnehin)
  code({ text }: Tokens.Code) { return `<pre><code>${esc(text.replace(/\n$/, ''))}</code></pre>`; },
  // Bilder im Text sind nicht vorgesehen: Link mit dem Alt-Text
  image({ href, text }: Tokens.Image) { return `<a href="${esc(href)}">${esc(text || href)}</a>`; },
  // rohes HTML im Markdown erscheint als Text
  html(t: Tokens.HTML | Tokens.Tag) { return 'block' in t && t.block ? `<p>${esc(t.text.trim()).replace(/\n/g, '<br>')}</p>` : esc(t.text); },
  // Startnummer und Ausrichtung kennt die Bereinigung nicht: weglassen, damit Editor und gespeicherter Stand gleich bleiben
  list(token: Tokens.List) { const t = token.ordered ? 'ol' : 'ul'; return `<${t}>${token.items.map(i => this.listitem(i)).join('')}</${t}>`; },
  table(token: Tokens.Table) {
    const cell = (c: Tokens.TableCell, tag: string) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`;
    return `<table><thead><tr>${token.header.map(c => cell(c, 'th')).join('')}</tr></thead><tbody>${token.rows.map(r => `<tr>${r.map(c => cell(c, 'td')).join('')}</tr>`).join('')}</tbody></table>`;
  },
} });

export function markdownToHtml(text: string): string {
  return (md.parse(text.replace(/\r\n?/g, '\n'), { async: false }) as string).replace(/>\n+</g, '><').trim();
}
