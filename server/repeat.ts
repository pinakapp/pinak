// Regeln wiederkehrender Karten: Schema ohne Routen, damit es auch der Import (import.ts, auch im Befehl import-cli.ts) nutzen kann; Routen und Lauf in routes/repeats.ts
import { z } from 'zod';
import type { Rule } from '../web/src/recur';

export const MAX_REPEATS = 50; // je Board
const n = (min: number, max: number) => z.number().int().min(min).max(max);
export const RULE = z.union([
  z.object({ freq: z.literal('day'), every: n(1, 365) }),
  z.object({ freq: z.literal('workday') }),
  z.object({ freq: z.literal('week'), every: n(1, 52), days: z.array(n(1, 7)).min(1).max(7).transform(d => [...new Set(d)].sort()) }),
  z.object({ freq: z.literal('month'), every: n(1, 12), day: z.union([n(1, 31), z.literal(-1)]) }),
  z.object({ freq: z.literal('month'), every: n(1, 12), nth: z.union([n(1, 4), z.literal(-1)]), weekday: n(1, 7) }),
  z.object({ freq: z.literal('year'), month: n(1, 12), day: n(1, 31) }),
]) as unknown as z.ZodType<Rule>;
const fields = {
  rule: RULE, startsAt: z.string().datetime({ offset: true }), listId: z.string().uuid(),
  dueDays: n(0, 60).nullable(), dueTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(), whenOpen: z.enum(['skip', 'create']),
  endsAt: z.string().datetime({ offset: true }).nullable(), maxRuns: n(1, 1000).nullable(),
};
// Eingabe der Route PUT /api/cards/:id/repeat und Teil des Exports (card.repeat)
export const REPEAT = z.object(fields).refine(p => p.dueDays === null || p.dueTime !== null, { path: ['dueTime'] });
