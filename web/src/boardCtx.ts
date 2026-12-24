// Gemeinsamer Zustand der Board-Ansicht für Karten und Listen (BoardView setzt die Werte)
import { createContext } from 'react';

export const CardColors = createContext<{ bg: string | null; fg: string | null; edge: string | null }>({ bg: null, fg: null, edge: null });

export type Tone = 'dark' | 'light' | null;

// Wer angemeldet ist: auf der Karte ist nur der eigene Timer rot, fremde laufende Timer bleiben grau
export const MeCtx = createContext('');
// Kompaktansicht (je Board auf diesem Gerät, density.ts): kleinere Karten, Labels als Farbstreifen, Bilder nur als Anzahl, Checkliste als Chip mit Vorschau
export const Dense = createContext(false);
// „Bald fällig“ (gelb): Stunden vor der Fälligkeit, wirksamer Wert des Boards aus der Board-Antwort (dueSoon.hours); tick zählt hoch, sobald eine Karte
// ihre Farbe wechselt (BoardView stellt dafür einen Wecker auf den nächsten Wechsel), damit Karten und Kalender ohne anderen Anlass neu zeichnen
export const DueSoon = createContext({ hours: 48, tick: 0 });
