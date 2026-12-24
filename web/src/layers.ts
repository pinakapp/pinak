import { useEffect, useRef } from 'react';

// Zurück-Taste/-Geste schließt die oberste offene Ebene (Kartendialog, Bildansicht, Rückfrage), statt die Seite
// oder die installierte App zu verlassen (Android-PWA hat sonst keinen früheren Verlaufseintrag und schließt sich).
// Jede Ebene legt einen Eintrag mit derselben Adresse an (history.state.layer = Tiefe); Schließen per Knopf/Esc
// nimmt ihn wieder weg. Beim popstate werden alle Ebenen über der Tiefe des neuen Eintrags geschlossen.
type Layer = { close: () => boolean | void; depth: number; wait?: boolean };
const stack: Layer[] = [];
let pending = 0; // eigene Schritte zurück, die noch nicht ausgeführt sind (gebündelt, damit nichts dazwischenkommt)
// eigener Schritt zurück unterwegs (history.go ist asynchron): eine Ebene, die sich jetzt öffnet, legt ihren Eintrag erst danach an (wait),
// sonst landete der Schritt auf dem alten Eintrag und ihr popstate schlösse sie gleich wieder (zum Beispiel Esc und sofort / oder S)
let moving = 0, at = 0, guard = 0; // Zahl der Schritte unterwegs, Tiefe nach ihrer Ankunft
const queue: (() => void)[] = []; // Verlaufsänderungen, die auf die Ankunft warten (Einträge neuer Ebenen, Boardwechsel), in ihrer Reihenfolge
const depthOf = (s: unknown) => (s && typeof s === 'object' && typeof (s as { layer?: unknown }).layer === 'number' ? (s as { layer: number }).layer : 0);
const top = () => (moving ? at : depthOf(history.state)) - pending; // Tiefe des obersten Eintrags nach allen eigenen Schritten
const mark = (depth: number) => ({ ...(history.state && typeof history.state === 'object' ? history.state : {}), layer: depth });

const arrived = (all = false) => { // eigener Schritt angekommen: nach dem letzten die Einträge der inzwischen geöffneten Ebenen nachholen
  moving = all ? 0 : moving - 1; if (moving) return;
  clearTimeout(guard);
  for (const f of queue.splice(0)) f();
};
// fn ändert den Verlauf: sofort, oder nach der Ankunft eigener Schritte zurück (sonst verließe der Schritt den neuen Eintrag gleich wieder)
export const afterSteps = (fn: () => void) => { if (moving) queue.push(fn); else fn(); };

addEventListener('popstate', e => {
  if (moving) { arrived(); return; }
  const d = depthOf(e.state);
  while (stack.length > d) {
    const top = stack[stack.length - 1];
    if (top.close() === false) { history.pushState(mark(top.depth), ''); return; } // Ebene will nicht per Zurück schließen (Auswahl)
    stack.pop();
  }
});

const goBack = () => {
  if (pending++) return;
  setTimeout(() => {
    const n = pending; pending = 0;
    if (!n) return; // inzwischen wiederverwendet, nie go(0) (= neu laden)
    at = (moving ? at : depthOf(history.state)) - n; moving++;
    clearTimeout(guard); guard = window.setTimeout(() => arrived(true), 1000); // kommt kein popstate (Eintrag einer anderen Seite), nicht ewig warten
    history.go(-n);
  });
};

function push(close: () => boolean | void) {
  const l: Layer = { close, depth: stack.length + 1 };
  stack.push(l);
  if (pending) { pending--; history.replaceState(mark(l.depth), ''); } // Eintrag einer eben geschlossenen Ebene liegt noch oben: wiederverwenden
  else if (moving) { l.wait = true; queue.push(() => { if (l.wait) { l.wait = false; history.pushState(mark(l.depth), ''); } }); }
  else history.pushState(mark(l.depth), '');
  return () => {
    const i = stack.indexOf(l);
    if (i < 0) return; // schon per Zurück geschlossen
    stack.splice(i, 1);
    if (l.wait) { l.wait = false; return; } // Eintrag nie angelegt
    // nur zurückgehen, wenn unser Eintrag (nach den noch offenen Schritten) oben liegt; nach einem Boardwechsel nicht
    if (top() === l.depth) goBack();
  };
}

// true, solange der oberste Verlaufseintrag einer offenen Ebene gehört: ein Boardwechsel ersetzt ihn dann (nav.ts), sonst bliebe ein leerer Eintrag übrig
// (Zurück bräuchte nach einem Wechsel aus Hauptmenü oder Suche einen Tipper mehr)
export const inLayer = () => top() > 0;

// Solange active, gehört die Zurück-Taste dieser Ebene; onBack schließt sie (false = nicht schließen)
export function useBackLayer(active: boolean, onBack: () => boolean | void) {
  const cb = useRef(onBack); cb.current = onBack;
  useEffect(() => (active ? push(() => cb.current()) : undefined), [active]);
}
