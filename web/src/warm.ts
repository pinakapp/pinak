import { api } from './api';
import { queryClient as qc } from './client';
import { useSync } from './offline';

const last = new Map<string, number>();
const IMG = /^image\/(png|jpe?g|gif|webp|avif)$/;

// Höchstens zwei Boards zugleich (beim Start lud die App sonst alle Boards gleichzeitig); das offene Board (SSE) stellt sich vorne an
const MAX = 2, queue: { id: string; go: () => void }[] = [];
let active = 0;
const slot = (id: string, first: boolean) => new Promise<boolean>(go => {
  if (active < MAX) { active++; go(true); return; }
  const i = queue.findIndex(x => x.id === id);
  if (i >= 0) { if (first) queue.unshift(...queue.splice(i, 1)); go(false); return; } // wartet schon: nur einmal laden (gegebenenfalls nach vorne)
  const job = { id, go: () => { active++; go(true); } };
  if (first) queue.unshift(job); else queue.push(job);
});
const done = () => { active--; queue.shift()?.go(); };

// Lädt ein Board samt allen Karten-Details und Miniaturbildern im Hintergrund, damit alles offline verfügbar ist
export async function warmBoard(id: string, force = false, first = false) {
  if (!useSync.getState().online) return;
  if (!force && Date.now() - (last.get(id) ?? 0) < 30000) return;
  last.set(id, Date.now());
  if (!(await slot(id, first))) return;
  try {
    await qc.prefetchQuery({ queryKey: ['board', id], queryFn: () => api(`/boards/${id}`) });
    const list: any[] = await api(`/boards/${id}/details`);
    // je Karte kommen höchstens 50 Kommentare: gekürzte Karten gleich als veraltet markieren, ein offener Kartendialog lädt sie dann vollständig nach
    for (const x of list) { qc.setQueryData(['card', x.card.id], x); if (x.comments.length >= 50) void qc.invalidateQueries({ queryKey: ['card', x.card.id], exact: true }); }
    const thumbs = list.flatMap(x => x.attachments.filter((a: any) => IMG.test(a.mime)).map((a: any) => a.id as string));
    for (let i = 0; i < thumbs.length; i += 4) // der Service Worker legt die Miniaturen im Cache ab
      await Promise.all(thumbs.slice(i, i + 4).map(t => fetch(`/api/attachments/${t}/thumb`).then(r => r.blob()).catch(() => {})));
  } catch { /* offline oder Fehler: beim nächsten Mal erneut */ } finally { done(); }
}
