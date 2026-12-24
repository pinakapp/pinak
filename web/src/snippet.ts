// Ausschnitt um einen Treffer der Suche: ohne DOM, der Server bündelt das Modul mit (routes/cards.ts, /api/search), die Oberfläche nutzt es offline (Search.tsx).
/** Suchwörter wie im Server: klein, ohne Doppelte, höchstens 10 */
export const searchTerms = (q: string) => [...new Set(q.trim().toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 10);
/** Stelle um das erste gefundene Wort, etwa len Zeichen, an Wortgrenzen geschnitten; head/tail: der Text ist selbst schon ein Ausschnitt (vorn/hinten geht es weiter) */
export const snippetOf = (text: string, words: string[], { head = false, tail = false } = {}, len = 160) => {
  text = text.replace(/\s+/g, ' ').trim();
  const low = text.toLowerCase(); let at = -1;
  for (const w of words) { const i = low.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (at < 0) return undefined;
  let s = Math.max(0, at - 50); if (s > 0) { const sp = text.indexOf(' ', s); if (sp >= 0 && sp < at) s = sp + 1; }
  let e = Math.min(text.length, s + len); if (e < text.length) { const sp = text.lastIndexOf(' ', e); if (sp > at) e = sp; }
  return (s > 0 || head ? '… ' : '') + text.slice(s, e) + (e < text.length || tail ? ' …' : '');
};
/** Markdown eines Kommentars grob zu Text: Links zu ihrem Text, Auszeichnungen und Zeilenanfänge (Überschrift, Zitat, Aufzählung) weg */
export const mdText = (s: string) => s.replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1').replace(/\*\*|__|~~|`/g, '').replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '');
