// Übersicht der Tastenkürzel (Taste ? oder Hauptmenü am Desktop); Inhalt aus shortcuts.ts
import { Fragment } from 'react';
import { CloseBtn, Modal } from './ui';
import { SHORTCUTS, keyLabel, useShortcuts } from './shortcuts';
import { t } from './texts';

const sep = 'text-xs text-zinc-500 dark:text-zinc-400';
function Key({ k }: { k: string }) {
  const { text, sr } = keyLabel(k);
  if (k === 'click') return <span className={sep}>{text}</span>;
  return <kbd className="relative inline-grid h-6 min-w-7 place-items-center rounded-md bg-zinc-50 px-1.5 font-sans text-xs font-medium text-zinc-800 shadow-[inset_0_-2px_0_var(--field-ring)] ring-1 ring-(--field-ring) dark:bg-zinc-800 dark:text-zinc-200">
    {sr ? <><span aria-hidden="true">{text}</span><span className="sr-only">{sr}</span></> : text}
  </kbd>;
}
const Combo = ({ c }: { c: string }) => <span className="inline-flex items-center gap-1">{c.split('+').map((k, i) => <Fragment key={i}>{i > 0 && <span className={sep}>+</span>}<Key k={k} /></Fragment>)}</span>;

export function ShortcutsDialog() {
  const close = () => useShortcuts.setState({ open: false });
  return (
    <Modal onClose={close} label={t('shortcuts.title')} wide>
      <div className="flex items-center justify-between gap-3"><h2 className="truncate text-xl font-semibold">{t('shortcuts.title')}</h2><CloseBtn onClick={close} /></div>
      <p className={`mt-1 mb-5 text-sm text-zinc-500 dark:text-zinc-400`}>{t('shortcuts.intro')}</p>
      <div className="gap-x-10 min-[860px]:columns-2">
        {SHORTCUTS.map(g => (
          <section key={g.title} className="mb-5 break-inside-avoid">
            <h3 className="mb-1 text-[13px] font-medium text-zinc-600 dark:text-zinc-300">{t(g.title)}</h3>
            <dl>
              {g.rows.map(r => (
                <div key={r.what + r.keys.join()} className="flex items-center justify-between gap-4 border-b border-black/5 py-0.5 dark:border-white/10">
                  <dt className="text-sm">{t(r.what)}</dt>
                  <dd className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                    {r.keys.map((c, i) => <Fragment key={c}>{i > 0 && !r.pair && <span className={sep}>{t('keys.or')}</span>}<Combo c={c} /></Fragment>)}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
