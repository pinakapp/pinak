// Texte der Oberfläche: t() liefert eine Zeichenkette, tx() React-Inhalt (Platzhalter dürfen Elemente sein).
// Platzhalter {name}, Mehrzahl als { one, other } mit {n} (Intl.PluralRules).
import { Fragment, createElement, type ReactNode } from 'react';
import de from './de';
import en from './en';

// ---------- Sprachen ----------
// Neue Sprache: Datei wie de.ts (Typ `Texts`), hier eintragen, dieselbe Sprache in server/texts.ts (TEXTS); `node dev/texts-check.mjs --langs` prüft beides.
// `name` steht in der Sprache selbst (Auswahl in „Mein Konto“), `locale` gilt für Datum, Zahlen, Mehrzahl und Sortieren.
export const LANGS = {
  de: { texts: de, locale: 'de-AT', name: 'Deutsch' },
  en: { texts: en, locale: 'en-GB', name: 'English' },
} as const satisfies Record<string, { texts: Texts; locale: string; name: string }>;
export type Lang = keyof typeof LANGS;
export const isLang = (v: unknown): v is Lang => typeof v === 'string' && Object.hasOwn(LANGS, v);

// Die Sprache steht vor dem ersten Rendern fest und wechselt nur mit einem Neuladen (Intl-Objekte und Texte werden einmal gebildet).
// Gerätespeicher: LANG_KEY = Wahl der Person (aus /api/me, auch offline), DEFAULT_KEY = DEFAULT_LANGUAGE des Servers. Ohne Wahl: Sprache des Browsers, sonst Standard.
const LANG_KEY = 'pinak.lang', DEFAULT_KEY = 'pinak.lang.default';
const stored = (k: string) => { try { return globalThis.localStorage?.getItem(k) ?? null; } catch { return null; } };
/** erste unterstützte Sprache des Browsers („en-GB“ → „en“) */
export const browserLang = (): Lang | null => {
  const nav = globalThis.document ? globalThis.navigator : undefined; // nur im Browser (Node hat seit Version 21 ein navigator mit „en-US“: Logik-Tests sollen deutsch bleiben)
  for (const l of nav?.languages?.length ? nav.languages : nav?.language ? [nav.language] : []) { const b = l.toLowerCase().split('-')[0]; if (isLang(b)) return b; }
  return null;
};
const pickLang = (chosen: unknown, fallback: unknown): Lang => isLang(chosen) ? chosen : browserLang() ?? (isLang(fallback) ? fallback : 'de');
/** Sprache dieser Seite */
export const LANG: Lang = pickLang(stored(LANG_KEY), stored(DEFAULT_KEY));
const TEXTS: Texts = LANGS[LANG].texts;
export const LOCALE: string = LANGS[LANG].locale;
if (globalThis.document) document.documentElement.lang = LANG;

/** Stand des Servers (/api/me: `lang` = Wahl der Person oder null, `defaultLang`) übernehmen; weicht die Sprache dann ab, lädt die Seite neu */
export function adoptLang(me: { lang?: string | null; defaultLang?: string | null }) {
  try {
    if (isLang(me.lang)) localStorage.setItem(LANG_KEY, me.lang); else localStorage.removeItem(LANG_KEY);
    if (isLang(me.defaultLang)) localStorage.setItem(DEFAULT_KEY, me.defaultLang);
  } catch { return; } // ohne Gerätespeicher bliebe die Wahl beim Neuladen nicht stehen: kein Neuladen (sonst Schleife)
  if (pickLang(me.lang, me.defaultLang) !== LANG) location.reload();
}

type Plural = { readonly one: string; readonly other: string };
type Leaf = string | Plural;
type Paths<T, P extends string = ''> = { [K in keyof T & string]: T[K] extends Leaf ? `${P}${K}` : Paths<T[K], `${P}${K}.`> }[keyof T & string];
type At<T, K extends string> = K extends `${infer H}.${infer R}` ? H extends keyof T ? At<T[H], R> : never : K extends keyof T ? T[K] : never;
type Ph<S> = S extends `${string}{${infer V}}${infer R}` ? V | Ph<R> : never;
type Names<V> = V extends Plural ? Ph<V['one'] | V['other']> | 'n' : Ph<V>;
type Widen<T> = T extends string ? string : { [K in keyof T]: Widen<T[K]> };

export type Key = Paths<typeof de>;
/** Schlüssel ohne Platzhalter (für Listen von Schlüsseln, z. B. Reiter oder Auswahlwerte) */
export type PlainKey = { [K in Key]: [Names<At<typeof de, K>>] extends [never] ? K : never }[Key];
/** Form, die jede weitere Sprache erfüllen muss (gleiche Schlüssel) */
export type Texts = Widen<typeof de>;
type Args<K extends Key, V> = [Names<At<typeof de, K>>] extends [never] ? [vars?: undefined] : [vars: Record<Names<At<typeof de, K>>, V>];

const plural = new Intl.PluralRules(LOCALE);
const cache = new Map<string, Leaf>();
function leaf(key: string): Leaf {
  let v = cache.get(key);
  if (v === undefined) {
    v = key.split('.').reduce<any>((o, k) => o?.[k], TEXTS) as Leaf | undefined;
    if (v === undefined) throw new Error(`Text fehlt: ${key}`);
    cache.set(key, v);
  }
  return v;
}
const pick = (v: Leaf, vars?: Record<string, unknown>) => typeof v === 'string' ? v : plural.select(Number(vars?.n)) === 'one' ? v.one : v.other;

// Zahlen in Platzhaltern immer in der Schreibweise der Sprache („10.000“, „2,5“; Regel „Zahlen nur über Intl“). Vorher roh: das Archiv zeigte „Archiv (10000)“, Grenzen „2.5 GB“
const numFmt = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });
const show = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? numFmt.format(v) : v);
export function t<K extends Key>(key: K, ...[vars]: Args<K, string | number>): string {
  const s = pick(leaf(key), vars);
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => k in vars ? String(show((vars as any)[k])) : m) : s;
}

export function tx<K extends Key>(key: K, ...[vars]: Args<K, ReactNode>): ReactNode {
  const s = pick(leaf(key), vars as Record<string, unknown>);
  if (!vars) return s;
  return s.split(/\{(\w+)\}/g).map((p, i) => i % 2 ? createElement(Fragment, { key: i }, show((vars as any)[p]) as ReactNode) : p);
}

const num = new Intl.NumberFormat(LOCALE);
/** Text zu einer Ablehnung des Servers (`{ code, error, …Werte }`): eigener Text zum `code` aus dem Bereich `server`, sonst der Text des Servers, sonst `fallback` */
export function serverText(j: any, fallback: string): string {
  const v = typeof j?.code === 'string' ? (TEXTS.server as Record<string, string>)[j.code] : undefined;
  if (typeof v === 'string') return v.replace(/\{(\w+)\}/g, (m, k) => k in j ? (typeof j[k] === 'number' ? num.format(j[k]) : String(j[k])) : m);
  return (typeof j?.message === 'string' && j.message) || (typeof j?.error === 'string' && j.error) || fallback;
}
