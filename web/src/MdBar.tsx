import { KeyboardEvent, RefObject } from 'react';
import { MdEdit, MdKind, mdFormat, mdLinkTo } from './mdFormat';
import { promptDialog, toast } from './dialogs';
import { attId } from './attRef';
import { type Att, safeUrl } from './RichText';
import { Sep, Tb } from './RichText';
import { EDITOR_KEYS, isLetter } from './shortcuts';
import { t } from './texts';

// Formatleiste der Kommentare: setzt Markdown-Zeichen ins Textfeld (Logik in mdFormat.ts), dieselben Knöpfe und Kürzel wie in der Beschreibung.
// Geändert wird über execCommand('insertText'), damit Strg/⌘ + Z danach noch wirkt; das löst auch onChange aus. Ohne execCommand: setRangeText + set().
const KEYS: [MdKind, string][] = [['bold', EDITOR_KEYS.bold], ['italic', EDITOR_KEYS.italic], ['strike', EDITOR_KEYS.strike], ['code', EDITOR_KEYS.code],
  ['ul', EDITOR_KEYS.bulletList], ['ol', EDITOR_KEYS.orderedList], ['quote', EDITOR_KEYS.quote], ['link', EDITOR_KEYS.link]];
const hit = (e: KeyboardEvent, combo: string) => {
  const p = combo.split('+'), k = p[p.length - 1];
  return p.includes('Mod') === (e.ctrlKey || e.metaKey) && p.includes('Shift') === e.shiftKey && p.includes('Alt') === e.altKey
    && (/^\d$/.test(k) ? /^Digit(\d)$/.exec(e.code)?.[1] === k : isLetter(e, k.toLowerCase()));
};

export function applyMd(el: HTMLTextAreaElement, kind: MdKind, set: (v: string) => void, edit?: MdEdit) {
  const e = edit ?? mdFormat(kind, el.value, el.selectionStart, el.selectionEnd);
  el.focus();
  if (e.insert !== el.value.slice(e.from, e.to)) {
    el.setSelectionRange(e.from, e.to);
    let ok = false;
    try { ok = document.execCommand(e.insert ? 'insertText' : 'delete', false, e.insert); } catch { /* nicht unterstützt */ }
    if (!ok || el.value.slice(e.from, e.from + e.insert.length) !== e.insert) { el.setRangeText(e.insert, e.from, e.to); set(el.value); }
  }
  el.setSelectionRange(e.selStart, e.selEnd);
  // nach dem Rendern von React noch einmal, aber nur, solange seitdem nichts getippt wurde (sonst würde es das Getippte überschreiben)
  const after = el.value;
  requestAnimationFrame(() => { if (document.activeElement === el && el.value === after) el.setSelectionRange(e.selStart, e.selEnd); });
}
// Link: hat die Karte Anhänge, fragt ein Dialog nach Adresse oder Anhang; ohne Anhänge oder mit leerer Adresse wie bisher „[…](https://)“
async function mdLink(el: HTMLTextAreaElement, set: (v: string) => void, atts: Att[]) {
  if (!atts.length) { applyMd(el, 'link', set); return; }
  const a = el.selectionStart, b = el.selectionEnd;
  const u = await promptDialog(t('editor.linkPrompt'), '', t('common.apply'), { title: t('editor.linkAttachment'), items: atts.map(x => ({ label: x.name, value: `att:${x.id}` })) });
  el.focus(); el.setSelectionRange(a, b);
  if (u === null) return;
  if (!u.trim()) { applyMd(el, 'link', set); return; }
  const id = attId(u), target = id ? `att:${id}` : safeUrl(u.trim());
  if (!target) { toast(t('editor.badUrl')); return; }
  applyMd(el, 'link', set, mdLinkTo(el.value, a, b, target, atts.find(x => x.id === id)?.name ?? target));
}
/** Tastenkürzel im Textfeld; true, wenn eines gegriffen hat */
export function mdKey(e: KeyboardEvent<HTMLTextAreaElement>, set: (v: string) => void, atts: Att[] = []) {
  const k = KEYS.find(([, c]) => hit(e, c)); if (!k) return false;
  e.preventDefault();
  if (k[0] === 'link') void mdLink(e.currentTarget, set, atts); else applyMd(e.currentTarget, k[0], set);
  return true;
}

// Am Handy erst sichtbar, wenn das Feld den Fokus hat oder Text darin steht (das Elternelement trägt `group/md`); unter dem Feld, damit es beim Erscheinen nicht springt
export function MdBar({ ta, set, show, atts = [] }: { ta: RefObject<HTMLTextAreaElement | null>; set: (v: string) => void; show: boolean; atts?: Att[] }) {
  const go = (k: MdKind) => () => { if (ta.current) applyMd(ta.current, k, set); };
  // Pfeiltasten wandern zwischen den Knöpfen
  const arrows = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const b = Array.from(e.currentTarget.querySelectorAll('button')), i = b.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return; e.preventDefault(); b[(i + (e.key === 'ArrowRight' ? 1 : -1) + b.length) % b.length].focus();
  };
  return (
    <div role="toolbar" aria-label={t('comments.toolbar')} onKeyDown={arrows}
      className={`${show ? 'flex' : 'hidden group-focus-within/md:flex sm:flex'} items-center gap-0.5 overflow-x-auto px-1.5 pt-1 text-zinc-700 dark:text-zinc-200`}>
      <Tb label={t('editor.bold')} icon="bold" keys={EDITOR_KEYS.bold} on={go('bold')} />
      <Tb label={t('editor.italic')} icon="italic" keys={EDITOR_KEYS.italic} on={go('italic')} />
      <Tb label={t('editor.strike')} icon="strike" keys={EDITOR_KEYS.strike} on={go('strike')} />
      <Tb label={t('editor.code')} icon="code" keys={EDITOR_KEYS.code} on={go('code')} />
      <Sep />
      <Tb label={t('editor.bulletList')} icon="ul" keys={EDITOR_KEYS.bulletList} on={go('ul')} />
      <Tb label={t('editor.orderedList')} icon="ol" keys={EDITOR_KEYS.orderedList} on={go('ol')} />
      <Tb label={t('editor.quote')} icon="quote" keys={EDITOR_KEYS.quote} on={go('quote')} />
      <Sep />
      <Tb label={t('editor.link')} icon="link" keys={EDITOR_KEYS.link} on={() => { if (ta.current) void mdLink(ta.current, set, atts); }} />
    </div>
  );
}
