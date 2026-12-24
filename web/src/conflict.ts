// Bearbeitungskonflikte bei Titel und Beschreibung einer Karte: Der Server meldet 409, wenn der gespeicherte Wert nicht mehr dem entspricht, auf dem die Änderung beruht.
// Beschreibung: automatisch nach Absätzen zusammenführen (merge3.ts); nur wenn beide denselben Abschnitt geändert haben, entscheidet der Mensch. Titel: immer fragen.
import { Editor } from '@tiptap/react';
import { RTE_EXTENSIONS } from './richExt';
import { choiceDialog, toast } from './dialogs';
import { merge3 } from './merge3';
import { t } from './texts';

// Gleiche Schreibweise für alle Fassungen (der Editor formatiert beim Laden um), sonst gälte jeder Absatz als geändert
function blocks(html: string): string[] {
  if (!html || html === '<p></p>') return [];
  const e = new Editor({ extensions: RTE_EXTENSIONS, content: html }); const out = e.getHTML(); e.destroy();
  return out === '<p></p>' ? [] : [...new DOMParser().parseFromString(out, 'text/html').body.children].map(c => c.outerHTML);
}

/** Ergebnis, das (mit der Basis `theirs`) gespeichert werden soll; null = nichts zu speichern, der aktuelle Stand gilt */
export async function resolveConflict(field: 'title' | 'description', base: string, mine: string, theirs: string): Promise<string | null> {
  if (mine === theirs) return null;
  if (field === 'title') {
    const pick = await choiceDialog(t('conflict.titleHead'), t('conflict.titleText', { mine, theirs }), [
      { label: t('conflict.titleMine'), value: 'mine', primary: true }, { label: t('conflict.titleTheirs'), value: 'theirs' }]);
    return pick === 'mine' ? mine : null;
  }
  const b = blocks(base), m = blocks(mine), th = blocks(theirs);
  if (m.join('') === th.join('')) return null; // inhaltlich gleich
  const auto = merge3(b, m, th, 'both');
  if (auto.clean) { toast(t('conflict.merged')); return auto.blocks.join(''); }
  const n = auto.conflicts, pick = await choiceDialog(t('conflict.descHead'),
    t('conflict.descText', { n }), [
      { label: t('conflict.both'), value: 'both', primary: true },
      { label: t('conflict.mine', { n }), value: 'mine' },
      { label: t('conflict.theirs', { n }), value: 'theirs' }]);
  return merge3(b, m, th, (pick ?? 'both') as 'both' | 'mine' | 'theirs').blocks.join('');
}
