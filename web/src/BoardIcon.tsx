import { createElement } from 'react';
import { BOARD_ICONS } from './boardIcons';
import { ICON_BG } from './ui';

/** Nur die Zeichnung eines Icons (Farbe = aktuelle Textfarbe) */
export function BoardGlyph({ icon, size = 20 }: { icon: string; size?: number }) {
  const def = BOARD_ICONS[icon];
  return def ? <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{def.node.map(([tag, a], i) => createElement(tag, { key: i, ...a }))}</svg> : null;
}

/** Kachel eines Boards: Icon (oder Anfangsbuchstabe) auf der Icon-Farbe des Boards (tint; fehlt sie, z. B. in altem Offline-Cache, Blau) */
export function BoardIcon({ icon, name, tint, size = 28, className = '' }: { icon?: string | null; name: string; tint?: string | null; size?: number; className?: string }) {
  const def = icon ? BOARD_ICONS[icon] : undefined;
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-lg font-semibold text-white ${className}`} style={{ width: size, height: size, fontSize: size * 0.46, background: (tint && ICON_BG[tint] || ICON_BG.blau).c }}>
      {def ? <BoardGlyph icon={icon!} size={size * 0.6} /> : (name.trim()[0]?.toUpperCase() ?? '?')}
    </span>
  );
}
