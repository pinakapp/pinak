import { t } from './texts';
import { promptDialog, toast } from './dialogs';
import { ReactNode, useEffect, useRef } from 'react';
import { Editor, EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { closeHistory } from '@tiptap/pm/history';
import { Selection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { RTE_EXTENSIONS } from './richExt';
import { isCodeClipboard, looksLikeMarkdown, markdownToHtml } from './pasteMarkdown';
import { EDITOR_KEYS, comboText, isLetter } from './shortcuts';
import { attId } from './attRef';

const OK_PROTO = /^(https?:|mailto:)/i;
export const safeUrl = (u: string) => { try { const x = new URL(OK_PROTO.test(u) ? u : 'https://' + u); return OK_PROTO.test(x.protocol) ? x.href : null; } catch { return null; } };

const P: Record<string, string> = {
  bold: 'M6 4h8a4 4 0 0 1 0 8H6z M6 12h9a4 4 0 0 1 0 8H6z',
  italic: 'M19 4h-9 M14 20H5 M15 4 9 20',
  strike: 'M16 4H9a3 3 0 0 0-2.83 4 M14 12a4 4 0 0 1 0 8H6 M4 12h16',
  code: 'm16 18 6-6-6-6 M8 6l-6 6 6 6',
  // Überschriften: Knöpfe zeigen 1 bis 3, gespeichert werden h3 bis h5 (die Karte selbst gliedert die Stufen darüber)
  h1: 'M4 12h8 M4 18V6 M12 18V6 M17 12l3-2v8',
  h2: 'M4 12h8 M4 18V6 M12 18V6 M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1',
  h3: 'M4 12h8 M4 18V6 M12 18V6 M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2 M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2',
  ul: 'M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01',
  ol: 'M10 6h11 M10 12h11 M10 18h11 M4 6h1v4 M4 10h2 M6 18H4c0-1 2-2 2-3s-1-1.5-2-1',
  quote: 'M4 4v16 M9 8h11 M9 12h11 M9 16h7',
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  table: 'M12 3v18 M3 9h18 M3 15h18 M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
  rowPlus: 'M3 4h18v6H3z M12 14v6 M9 17h6',
  colPlus: 'M4 3v18h6V3z M14 12h6 M17 9v6',
  rowMinus: 'M3 4h18v6H3z M9 17h6',
  colMinus: 'M4 3v18h6V3z M14 12h6',
  header: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M3 9h18',
  trash: 'M3 6h18 M8 6V4h8v2 M6 6l1 14h10l1-14',
  undo: 'M3 7v6h6 M3 13a9 9 0 1 0 3-7.7L3 8',
  redo: 'M21 7v6h-6 M21 13a9 9 0 1 1-3-7.7L21 8',
  codeBlock: 'M10 9l-3 3 3 3 M14 15l3-3-3-3 M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
  hr: 'M3 12h18 M8 6h8 M8 18h8',
  indent: 'M3 6h18 M11 12h10 M3 18h18 M3 9l3 3-3 3',
  outdent: 'M3 6h18 M11 12h10 M3 18h18 M6 9l-3 3 3 3',
};
const Ic = ({ n }: { n: string }) => <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={P[n]} /></svg>;

export function Tb({ on, active, label, icon, danger, keys, off }: { on: () => void; active?: boolean; label: string; icon: string; danger?: boolean; keys?: string; off?: boolean }): ReactNode {
  return <button type="button" title={keys ? `${label} (${comboText(keys)})` : label} aria-label={label} aria-pressed={active === undefined ? undefined : active} disabled={off} onMouseDown={e => e.preventDefault()} onClick={on}
    className={`grid h-11 w-11 shrink-0 place-items-center rounded-md transition disabled:opacity-40 sm:h-7 sm:w-7 ${active ? 'bg-brand-600 text-white' : danger ? 'text-red-500 hover:bg-red-500/10' : 'hover:bg-black/10 dark:hover:bg-white/10'}`}><Ic n={icon} /></button>;
}
export const Sep = () => <span className="mx-1 h-4 w-px shrink-0 bg-black/10 dark:bg-white/10" />;

const tableRect = (ed: Editor) => {
  const { node } = ed.view.domAtPos(ed.state.selection.from);
  const el = (node.nodeType === 1 ? node : node.parentElement) as HTMLElement | null;
  return (el?.closest('table') ?? el ?? ed.view.dom).getBoundingClientRect();
};

type Saved = { description?: string } | null | void;
// Beschreibung: speichert nach 1 s Pause bzw. beim Verlassen. `base` ist der Stand, auf dem die Eingabe beruht – hat inzwischen jemand anderes gespeichert, klärt der Server-Abgleich (409) den Konflikt (siehe conflict.ts).
// Fremde Änderungen erscheinen live im Editor, solange man selbst nichts Ungespeichertes getippt hat.
// atts/onAtt: Anhänge der Karte zur Auswahl im Link-Dialog, Klick auf einen Verweis (att:<Id>) öffnet ihn
export type Att = { id: string; name: string };
export function RichText({ value, editable, onSave, atts = [], onAtt }: { value: string; editable: boolean; onSave: (html: string, base: string) => Promise<Saved>; atts?: Att[]; onAtt?: (id: string, text: string) => void }) {
  const base = useRef(value), html = useRef(value), latest = useRef(value), dirty = useRef(false), saving = useRef(false), again = useRef(false), timer = useRef<number | undefined>(undefined), save = useRef(onSave);
  save.current = onSave; latest.current = value;
  const edRef = useRef<Editor | null>(null);
  const shift = useRef(false), raw = useRef(false);
  // Markdown aus der Zwischenablage formatiert einfügen (nur Klartext bzw. Quelltext aus VS Code/IDE, nicht mit Strg/⌘+Umschalt+V, nicht in Code); Toast bietet den Rohtext an
  const paste = (view: EditorView, e: ClipboardEvent) => {
    const ed = edRef.current, cd = e.clipboardData;
    if (!ed || raw.current || shift.current || !cd || cd.files.length || ed.isActive('codeBlock') || ed.isActive('code')) return false;
    const text = cd.getData('text/plain'), html = cd.getData('text/html');
    if (!text || (html && !isCodeClipboard(html, Array.from(cd.types))) || !looksLikeMarkdown(text)) return false;
    const before = view.state.doc, sel = view.state.selection.toJSON();
    view.dispatch(closeHistory(view.state.tr)); // eigener Schritt für Rückgängig
    if (!ed.chain().focus().insertContent(markdownToHtml(text)).run()) return false;
    view.dispatch(closeHistory(view.state.tr));
    const after = view.state.doc;
    // Als Text einfügen: Stand vor dem Einfügen wiederherstellen (nur, wenn seitdem nichts geändert wurde) und den Klartext wie Strg+Umschalt+V einfügen
    toast(t('editor.pastedMd'), { label: t('editor.pasteAsText'), run: () => {
      if (ed.isDestroyed || !ed.state.doc.eq(after)) { toast(t('editor.pasteChanged')); return; }
      const v = ed.view, tr = v.state.tr.replaceWith(0, v.state.doc.content.size, before.content);
      v.dispatch(tr.setSelection(Selection.fromJSON(tr.doc, sel)));
      raw.current = true;
      try { v.pasteText(text); } finally { raw.current = false; }
      ed.commands.focus();
    } });
    return true;
  };
  // Inhalt von außen setzen (fremde Änderung, Zusammenführung); Auswahl bleibt erhalten
  const setContent = (v: string) => {
    const ed = edRef.current; if (!ed || ed.isDestroyed) return;
    const { from, to } = ed.state.selection;
    ed.commands.setContent(v, { emitUpdate: false }); html.current = ed.getHTML();
    if (ed.isFocused) { const max = ed.state.doc.content.size; ed.commands.setTextSelection({ from: Math.min(from, max), to: Math.min(to, max) }); }
  };
  const flush = async () => {
    clearTimeout(timer.current);
    if (!dirty.current) return;
    if (saving.current) { again.current = true; return; }
    dirty.current = false;
    const h = html.current === '<p></p>' ? '' : html.current;
    if (h === base.current) return;
    saving.current = true;
    try {
      const r = await save.current(h, base.current);
      if (r !== null) {
        const stored = r?.description ?? h; base.current = stored;
        if (stored !== h && !dirty.current) setContent(stored); // zusammengeführt: Ergebnis zeigen
      }
    } catch { dirty.current = true; again.current = false; /* Fehler ist gemeldet; Eingabe bleibt stehen und wird beim nächsten Speichern erneut gesendet */ }
    finally {
      saving.current = false;
      if (again.current) { again.current = false; timer.current = window.setTimeout(flush, 0); }
      else if (!dirty.current && latest.current !== base.current) { setContent(latest.current); base.current = latest.current; } // währenddessen eingetroffene fremde Änderung
    }
  };
  const editor = useEditor({
    extensions: RTE_EXTENSIONS,
    content: value, editable,
    editorProps: {
      attributes: { class: 'rte', 'aria-label': t('card.description') },
      // Chrome und Firefox liefern bei Strg+Umschalt+V ebenfalls nur Klartext: die Umschalttaste selbst merken
      handleDOMEvents: { keydown: (_, e) => { shift.current = e.shiftKey; return false; }, keyup: (_, e) => { if (e.key === 'Shift') shift.current = false; return false; }, blur: () => { shift.current = false; return false; } },
      handlePaste: (view, e) => paste(view, e),
    },
    onUpdate: ({ editor }) => { html.current = editor.getHTML(); dirty.current = true; clearTimeout(timer.current); timer.current = window.setTimeout(flush, 1000); },
    onBlur: flush,
  });
  edRef.current = editor;
  // fremde Änderung am Server: übernehmen, wenn ich nichts Ungespeichertes habe (sonst klärt der Abgleich beim Speichern)
  useEffect(() => {
    if (!editor || dirty.current || saving.current || value === base.current) return;
    setContent(value); base.current = value;
  }, [value, editor]);
  // Tiptap 3 rendert nicht mehr bei jeder Transaktion neu: aktive Formate gezielt abonnieren
  const on = useEditorState({ editor, selector: ({ editor: e }) => ({
    bold: !!e?.isActive('bold'), italic: !!e?.isActive('italic'), strike: !!e?.isActive('strike'), code: !!e?.isActive('code'),
    h3: !!e?.isActive('heading', { level: 3 }), h4: !!e?.isActive('heading', { level: 4 }), h5: !!e?.isActive('heading', { level: 5 }),
    codeBlock: !!e?.isActive('codeBlock'), canUndo: !!e?.can().undo(), canRedo: !!e?.can().redo(),
    ul: !!e?.isActive('bulletList'), ol: !!e?.isActive('orderedList'), quote: !!e?.isActive('blockquote'), link: !!e?.isActive('link'),
  }) });
  useEffect(() => { editor?.setEditable(editable); }, [editable, editor]);
  useEffect(() => () => { void flush(); }, []); // beim Schließen des Dialogs noch speichern
  if (!editor) return null;

  const c = () => editor.chain().focus();
  const link = async () => {
    const u = await promptDialog(t('editor.linkPrompt'), editor.getAttributes('link').href ?? '', t('common.apply'), { title: t('editor.linkAttachment'), items: atts.map(a => ({ label: a.name, value: `att:${a.id}` })) });
    if (u === null) return;
    if (!u.trim()) { c().extendMarkRange('link').unsetLink().run(); return; }
    // Anhang ohne markierten Text und außerhalb eines Links: sein Name wird der Linktext
    const att = attId(u), a = att && atts.find(x => x.id === att);
    if (a && editor.state.selection.empty && !editor.isActive('link')) { c().insertContent([{ type: 'text', text: a.name, marks: [{ type: 'link', attrs: { href: `att:${a.id}` } }] }, { type: 'text', text: ' ' }]).run(); return; }
    const h = att ? `att:${att}` : safeUrl(u.trim());
    if (!h) { toast(t('editor.badUrl')); return; }
    c().extendMarkRange('link').setLink({ href: h }).run();
  };
  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a'), att = attId(a?.getAttribute('href'));
    if (a && att && (!editable || e.ctrlKey || e.metaKey)) { e.preventDefault(); onAtt?.(att, a.textContent ?? ''); return; }
    if (a && (!editable || e.ctrlKey || e.metaKey) && OK_PROTO.test(a.href)) { e.preventDefault(); window.open(a.href, '_blank', 'noopener,noreferrer'); }
  };

  return (
    <div className="group/rte rounded-xl bg-white ring-1 ring-(--field-ring) focus-within:ring-2 focus-within:ring-brand-500 dark:bg-zinc-800 dark:focus-within:ring-brand-400">
      {editable && (
        <div role="toolbar" aria-label={t('editor.toolbar')} className="sticky top-0 z-10 flex items-center gap-0.5 overflow-x-auto rounded-t-xl border-b border-zinc-200 bg-white p-1.5 sm:flex-wrap dark:border-zinc-700 dark:bg-zinc-800">
          <Tb label={t('editor.undo')} icon="undo" keys={EDITOR_KEYS.undo} off={!on?.canUndo} on={() => c().undo().run()} />
          <Tb label={t('editor.redo')} icon="redo" keys={EDITOR_KEYS.redo} off={!on?.canRedo} on={() => c().redo().run()} />
          <Sep />
          <Tb label={t('editor.bold')} icon="bold" keys={EDITOR_KEYS.bold} active={on?.bold} on={() => c().toggleBold().run()} />
          <Tb label={t('editor.italic')} icon="italic" keys={EDITOR_KEYS.italic} active={on?.italic} on={() => c().toggleItalic().run()} />
          <Tb label={t('editor.strike')} icon="strike" keys={EDITOR_KEYS.strike} active={on?.strike} on={() => c().toggleStrike().run()} />
          <Tb label={t('editor.code')} icon="code" keys={EDITOR_KEYS.code} active={on?.code} on={() => c().toggleCode().run()} />
          <Sep />
          <Tb label={t('editor.heading', { level: 1 })} icon="h1" active={on?.h3} on={() => c().toggleHeading({ level: 3 }).run()} />
          <Tb label={t('editor.heading', { level: 2 })} icon="h2" active={on?.h4} on={() => c().toggleHeading({ level: 4 }).run()} />
          <Tb label={t('editor.heading', { level: 3 })} icon="h3" active={on?.h5} on={() => c().toggleHeading({ level: 5 }).run()} />
          <Tb label={t('editor.bulletList')} icon="ul" active={on?.ul} keys={EDITOR_KEYS.bulletList} on={() => c().toggleBulletList().run()} />
          <Tb label={t('editor.orderedList')} icon="ol" active={on?.ol} keys={EDITOR_KEYS.orderedList} on={() => c().toggleOrderedList().run()} />
          {(on?.ul || on?.ol) && <>
            <Tb label={t('editor.outdent')} icon="outdent" keys={EDITOR_KEYS.outdent} on={() => c().liftListItem('listItem').run()} />
            <Tb label={t('editor.indent')} icon="indent" keys={EDITOR_KEYS.indent} on={() => c().sinkListItem('listItem').run()} />
          </>}
          <Tb label={t('editor.quote')} icon="quote" keys={EDITOR_KEYS.quote} active={on?.quote} on={() => c().toggleBlockquote().run()} />
          <Tb label={t('editor.codeBlock')} icon="codeBlock" keys={EDITOR_KEYS.codeBlock} active={on?.codeBlock} on={() => c().toggleCodeBlock().run()} />
          <Tb label={t('editor.rule')} icon="hr" on={() => c().setHorizontalRule().run()} />
          <Sep />
          <Tb label={t('editor.link')} icon="link" keys={EDITOR_KEYS.link} active={on?.link} on={link} />
          <Tb label={t('editor.table')} icon="table" on={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
        </div>
      )}
      {editable && (
        <BubbleMenu editor={editor} shouldShow={({ editor }) => editor.isActive('table')}
          getReferencedVirtualElement={() => ({ getBoundingClientRect: () => tableRect(editor) })}
          options={{ placement: 'top-end', offset: 6, strategy: 'fixed' }}>
          <div className="flex items-center gap-0.5 rounded-xl bg-white p-1 text-zinc-800 shadow-xl ring-1 ring-black/10 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/15">
            <Tb label={t('editor.rowAfter')} icon="rowPlus" on={() => c().addRowAfter().run()} />
            <Tb label={t('editor.colAfter')} icon="colPlus" on={() => c().addColumnAfter().run()} />
            <Tb label={t('editor.rowDelete')} icon="rowMinus" on={() => c().deleteRow().run()} />
            <Tb label={t('editor.colDelete')} icon="colMinus" on={() => c().deleteColumn().run()} />
            <Sep />
            <Tb label={t('editor.headerRow')} icon="header" on={() => c().toggleHeaderRow().run()} />
            <Tb label={t('editor.tableDelete')} icon="trash" danger on={() => c().deleteTable().run()} />
          </div>
        </BubbleMenu>
      )}
      <div onClick={onClick} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && isLetter(e, 'k') && editable) { e.preventDefault(); void link(); } }}>
        {!editable && !value ? <p className="p-3 text-sm text-zinc-500 dark:text-zinc-400">{t('editor.empty')}</p> : <EditorContent editor={editor} />}
      </div>
      {/* Hinweis nur beim Schreiben (Fokus im Editor oder in der Werkzeugleiste), sonst kostet er dauerhaft zwei Zeilen */}
      {editable && <p className="hidden border-t border-zinc-200 px-3 py-1 group-focus-within/rte:block text-[11px] text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">{t('editor.hint')}</p>}
    </div>
  );
}
