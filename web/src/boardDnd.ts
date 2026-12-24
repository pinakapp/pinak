// Ziehen auf dem Board (dnd-kit): Ziel nach Zeiger, davor oder dahinter
import { Active, ClientRect, CollisionDetection, Over, UniqueIdentifier, closestCenter, closestCorners } from '@dnd-kit/core';

// liegt die gezogene Karte unterhalb der Mitte der Zielkarte, wird dahinter eingefügt (ermöglicht die letzte Position)
// Listen werden nur gegen Listen geprüft, Karten gegen Karten und Listen
// Ziel beim Ziehen: Listen nach Mitte, Karten nach dem Finger/Zeiger (nicht nach Ecken: bei unterschiedlich hohen Karten
  // liegen die Ecken einer hohen Karte weit auseinander, und eine kleine Nachbarkarte würde fälschlich gewinnen)
export const collide: CollisionDetection = args => {
  if (args.active.data.current?.type === 'list') return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter(d => d.data.current?.type === 'list') });
  const p = args.pointerCoordinates;
  if (!p) return closestCorners(args);
  const rects = args.droppableRects, isList = (d: { data: { current?: { type?: string } } }) => d.data.current?.type === 'list';
  let col: { id: UniqueIdentifier; r: ClientRect } | null = null, best = Infinity; // Spalte unter dem Finger (nur nach x), sonst die nächste
  for (const d of args.droppableContainers.filter(isList)) { const r = rects.get(d.id); if (!r) continue; const dx = p.x < r.left ? r.left - p.x : p.x > r.right ? p.x - r.right : 0; if (dx < best) { best = dx; col = { id: d.id, r }; } }
  if (!col) return closestCorners(args);
  const inCol = args.droppableContainers.filter(d => { const r = rects.get(d.id); return !isList(d) && !!r && r.left >= col!.r.left - 1 && r.right <= col!.r.right + 1; });
  if (!inCol.length) return [{ id: col.id }];
  const mid = (id: UniqueIdentifier) => { const r = rects.get(id)!; return r.top + r.height / 2; };
  const under = inCol.find(d => { const r = rects.get(d.id)!; return p.y >= r.top && p.y <= r.bottom; });
  const hit = under ?? inCol.reduce((a, b) => (Math.abs(p.y - mid(a.id)) <= Math.abs(p.y - mid(b.id)) ? a : b));
  return [{ id: hit.id }];
};
// Liegt der Finger unterhalb der Mitte der Zielkarte? (Fallback ohne Zeiger: Mitte der gezogenen Karte)
const clientY = (ev: Event) => { const e = ev as TouchEvent & MouseEvent; return e.touches?.[0]?.clientY ?? e.clientY ?? null; };
export const pointerY = (e: { activatorEvent: Event; delta: { y: number } }) => { const y0 = clientY(e.activatorEvent); return y0 == null ? null : y0 + e.delta.y; };
export const isBelow = (a: Active, o: Over | null, py: number | null) => {
  if (!o) return false;
  const mid = o.rect.top + o.rect.height / 2;
  if (py != null) return py > mid;
  const t = a.rect.current.translated; return !!(t && t.top + t.height / 2 > mid);
};
