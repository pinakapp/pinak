// Drei-Wege-Zusammenführung von Absätzen (oberste Blöcke einer Beschreibung): base = Stand, auf dem beide aufbauen, mine = meine Fassung, theirs = aktueller Stand auf dem Server.
// Ohne DOM und Bibliotheken, damit sie sich in Node testen lässt (dev/merge-test.sh).
export type Prefer = 'mine' | 'theirs' | 'both';
export type Merge = { clean: boolean; blocks: string[]; conflicts: number };

// Zuordnung base[i] → other[j] (längste gemeinsame Teilfolge), -1 wenn der Block fehlt
function matches(base: string[], other: string[]): number[] {
  const n = base.length, m = other.length, L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = base[i] === other[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const map = new Array<number>(n).fill(-1);
  for (let i = 0, j = 0; i < n && j < m;) { if (base[i] === other[j]) { map[i++] = j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; }
  return map;
}
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function merge3(base: string[], mine: string[], theirs: string[], prefer: Prefer = 'both'): Merge {
  const mm = matches(base, mine), tm = matches(base, theirs);
  // Ankerpunkte: Blöcke der Basis, die in beiden Fassungen unverändert vorkommen; dazwischen liegen die geänderten Abschnitte
  const anchors: [number, number, number][] = [];
  base.forEach((_, i) => { if (mm[i] >= 0 && tm[i] >= 0) anchors.push([i, mm[i], tm[i]]); });
  anchors.push([base.length, mine.length, theirs.length]);
  const out: string[] = []; let bi = 0, mi = 0, ti = 0, conflicts = 0;
  for (const [ai, am, at] of anchors) {
    const b = base.slice(bi, ai), m = mine.slice(mi, am), t = theirs.slice(ti, at);
    if (same(m, b)) out.push(...t);               // nur die andere Person hat hier geändert
    else if (same(t, b) || same(m, t)) out.push(...m); // nur ich (oder beide gleich)
    else { conflicts++; out.push(...(prefer === 'mine' ? m : prefer === 'theirs' ? t : [...t, ...m])); }
    if (ai < base.length) out.push(base[ai]);
    bi = ai + 1; mi = am + 1; ti = at + 1;
  }
  return { clean: conflicts === 0, blocks: out, conflicts };
}
