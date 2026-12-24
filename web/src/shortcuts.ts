// Tastenkürzel: eine Quelle für die Übersicht (ShortcutsDialog.tsx, Taste ?) und die Hinweise der Editor-Knöpfe (RichText.tsx).
// Ein Kürzel ist 'Mod+Shift+Z': Mod = Strg bzw. ⌘, Shift = Umschalt bzw. ⇧, Alt = Alt bzw. ⌥, Space = Leertaste, click = Klick; sonst die Taste selbst.
// Neue Kürzel hier eintragen (und in docs/benutzen/08-tastatur.md), sonst fehlen sie in der Übersicht.
import { create } from 'zustand';
import { t, type PlainKey } from './texts';

export const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Kürzel des Editors (Tiptap); die Werte müssen zu den Kürzeln der Erweiterungen passen */
export const EDITOR_KEYS = {
  undo: 'Mod+Z', redo: 'Mod+Shift+Z', bold: 'Mod+B', italic: 'Mod+I', strike: 'Mod+Shift+S', code: 'Mod+E',
  bulletList: 'Mod+Shift+8', orderedList: 'Mod+Shift+7', indent: 'Tab', outdent: 'Shift+Tab', quote: 'Mod+Shift+B', codeBlock: 'Mod+Alt+C', link: 'Mod+K',
} as const;

/** Anzeige einer Taste: sichtbares Zeichen und, wo das Zeichen nicht vorgelesen wird, Text für Screenreader */
export function keyLabel(k: string): { text: string; sr?: string } {
  switch (k) {
    case 'Mod': return MAC ? { text: '⌘', sr: t('keys.cmdSr') } : { text: t('keys.ctrl') };
    case 'Shift': return MAC ? { text: '⇧', sr: t('keys.shiftSr') } : { text: t('keys.shift') };
    case 'Alt': return MAC ? { text: '⌥', sr: t('keys.optSr') } : { text: t('keys.alt') };
    case 'Space': return { text: t('keys.space') };
    case 'click': return { text: t('keys.click') };
    case '↑': return { text: k, sr: t('keys.up') };
    case '↓': return { text: k, sr: t('keys.down') };
    case '←': return { text: k, sr: t('keys.left') };
    case '→': return { text: k, sr: t('keys.right') };
    default: return { text: k };
  }
}
/** Kürzel als Text, zum Beispiel für einen Hinweis: „Strg + B“ bzw. „⌘ + B“ */
export const comboText = (combo: string) => combo.split('+').map(k => keyLabel(k).text).join(' + ');

/** Eine Zeile der Übersicht: Alternativen mit „oder“, bei `pair` nebeneinander (↑ ↓) */
export type Shortcut = { what: PlainKey; keys: string[]; pair?: true };
const ed = (k: keyof typeof EDITOR_KEYS, what: PlainKey = `editor.${k}`): Shortcut => ({ what, keys: [EDITOR_KEYS[k]] });
export const SHORTCUTS: { title: PlainKey; rows: Shortcut[] }[] = [
  { title: 'shortcuts.general', rows: [
    { what: 'shortcuts.show', keys: ['?'] }, { what: 'shortcuts.search', keys: ['S'] }, { what: 'shortcuts.close', keys: ['Esc'] }, { what: 'shortcuts.focus', keys: ['Tab', 'Shift+Tab'] }] },
  { title: 'shortcuts.board', rows: [
    { what: 'shortcuts.filter', keys: ['/'] }, { what: 'shortcuts.compact', keys: ['K'] }, { what: 'shortcuts.openCard', keys: ['Enter', 'Space'] }, { what: 'shortcuts.select', keys: ['X', 'Mod+click'] }, { what: 'shortcuts.listMenu', keys: ['↑', '↓'], pair: true }] },
  { title: 'shortcuts.add', rows: [
    { what: 'shortcuts.create', keys: ['Enter'] }, { what: 'shortcuts.closeInput', keys: ['Esc'] }] },
  { title: 'shortcuts.card', rows: [
    { what: 'shortcuts.tabs', keys: ['←', '→'], pair: true }, { what: 'shortcuts.send', keys: ['Mod+Enter'] }, { what: 'shortcuts.mention', keys: ['@'] }, { what: 'shortcuts.pick', keys: ['Enter', 'Tab'] }] },
  { title: 'shortcuts.labels', rows: [
    { what: 'shortcuts.lift', keys: ['Space'] }, { what: 'shortcuts.move', keys: ['↑', '↓'], pair: true }, { what: 'shortcuts.cancel', keys: ['Esc'] }] },
  // Kommentarfeld (MdBar.tsx): dieselben Kürzel für Fett bis Zitat und Link (Ausnahmen in docs/benutzen/08-tastatur.md)
  { title: 'shortcuts.editor', rows: [
    ed('bold'), ed('italic'), ed('strike'), ed('code'), ed('link', 'shortcuts.link'), { what: 'shortcuts.linkOpen', keys: ['Mod+click'] },
    ed('bulletList'), ed('orderedList'), ed('indent'), ed('outdent'), ed('quote'), ed('codeBlock'), ed('undo'), ed('redo')] },
  { title: 'shortcuts.date', rows: [
    { what: 'shortcuts.time', keys: ['↑', '↓'], pair: true }, { what: 'shortcuts.apply', keys: ['Enter'] }, { what: 'shortcuts.cancel', keys: ['Esc'] }] },
];

/** Buchstabentaste unabhängig von der Tastaturbelegung: der Buchstabe selbst, bei nicht lateinischer Belegung (zum Beispiel Griechisch: „κ“) dieselbe Taste wie auf einer lateinischen */
export const isLetter = (e: { key: string; code: string }, letter: string) => e.key.toLowerCase() === letter || (!/^[a-z]$/i.test(e.key) && e.code === `Key${letter.toUpperCase()}`);
/** Übersicht offen (Taste ? oder Hauptmenü) */
export const useShortcuts = create<{ open: boolean }>(() => ({ open: false }));
/** Taste ? öffnet die Übersicht: nicht in Feldern, nicht über einem Dialog, nicht mit Strg/⌘/Alt (wie K und /) */
export function onHelpKey(e: KeyboardEvent) {
  if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || e.repeat || document.querySelector('[role="dialog"]') || (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"]')) return;
  e.preventDefault(); useShortcuts.setState({ open: true });
}
