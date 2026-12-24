// Editor-Erweiterungen der Beschreibung (gemeinsam für den Editor und die Normalisierung bei Konflikten)
import StarterKit from '@tiptap/starter-kit';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { ATT_HREF } from './attRef';

// Überschriften 3 bis 5 haben Knöpfe; h2 bleibt im Schema, damit nie umgewandelte Alt-Texte ihre Überschrift behalten. Tiptap 3: Link ist im StarterKit; Underline (nicht in der Whitelist) und automatischer Schlussabsatz bleiben aus, damit das gespeicherte HTML unverändert bleibt
export const RTE_EXTENSIONS = [
  StarterKit.configure({ heading: { levels: [2, 3, 4, 5] }, link: { openOnClick: false, autolink: true, isAllowedUri: (url, ctx) => ATT_HREF.test(url.trim()) || ctx.defaultValidate(url), /* att:<Id> = Verweis auf einen Anhang */ HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow' } }, underline: false, trailingNode: false }),
  Table, TableRow, TableHeader, TableCell,
];
