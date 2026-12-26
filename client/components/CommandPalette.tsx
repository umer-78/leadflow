import { BookOpen, CalendarPlus, CornerDownLeft, MessagesSquare, Search, UserRound } from 'lucide-react';
import { motion } from 'motion/react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api.ts';
import { phone, timeAgo } from '../format.ts';
import { navigate } from '../router.ts';
import type { SearchResults } from '../types.ts';
import { LeadStatusBadge, Spinner, cx, useDialog } from '../ui.tsx';

interface Item {
  id: string;
  group: string;
  icon: ReactNode;
  title: string;
  detail?: ReactNode;
  end?: ReactNode;
  to: string;
}

/** Ctrl K or ⌘ K: jump to a page, a lead, something a patient said, or an article. */
export function CommandPalette({ pages, canBook, onClose }: { pages: { path: string; label: string; icon: ReactNode }[]; canBook: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<SearchResults>();
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const ref = useDialog(onClose, true, 'input');
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setFound(undefined);
      setBusy(false);
      return;
    }
    let stale = false;
    setBusy(true);
    const t = setTimeout(() => {
      api<SearchResults>(`/search?q=${encodeURIComponent(query)}`)
        .then((r) => !stale && setFound(r))
        .catch(() => !stale && setFound({ leads: [], conversations: [], articles: [] }))
        .finally(() => !stale && setBusy(false));
    }, 180);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q]);

  const items = useMemo<Item[]>(() => {
    const words = q.trim().toLowerCase();
    const matches = (label: string) => !words || label.toLowerCase().includes(words);
    const actions: Item[] = canBook && matches('new appointment book a visit') ? [{ id: 'new', group: 'Do', icon: <CalendarPlus size={17} />, title: 'New appointment', to: '/appointments?new=1' }] : [];
    const go: Item[] = pages.filter((p) => matches(p.label)).map((p) => ({ id: p.path, group: 'Go to', icon: p.icon, title: p.label, to: `/${p.path}` }));
    const leads: Item[] = (found?.leads ?? []).map((l) => ({
      id: l.id,
      group: 'Leads',
      icon: <UserRound size={17} />,
      title: l.name ?? l.email ?? phone(l.phone),
      detail: [l.serviceInterest, phone(l.phone) || l.email].filter(Boolean).join(' · '),
      end: <LeadStatusBadge status={l.status} />,
      to: `/leads/${l.id}`,
    }));
    const said: Item[] = (found?.conversations ?? []).map((c) => ({
      id: c.id,
      group: 'Said in a chat',
      icon: <MessagesSquare size={17} />,
      title: `“${c.text}”`,
      detail: `${c.leadName ?? 'Anonymous visitor'} · ${timeAgo(c.createdAt)}`,
      to: `/conversations/${c.id}`,
    }));
    const articles: Item[] = (found?.articles ?? []).map((a) => ({ id: a.id, group: 'Knowledge', icon: <BookOpen size={17} />, title: a.title, to: `/knowledge?edit=${a.id}` }));
    return [...leads, ...said, ...articles, ...actions, ...go];
  }, [q, found, pages, canBook]);

  useEffect(() => setActive(0), [q, found]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const open = (item?: Item) => {
    if (!item) return;
    onClose();
    navigate(item.to);
  };

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.12 }} className="fixed inset-0 z-50 bg-black/45 p-3 pt-[10vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <motion.div
        ref={ref}
        initial={{ y: -10, opacity: 0.5, scale: 0.985 }}
        animate={{ y: 0, opacity: 1, scale: 1 }}
        transition={{ type: 'spring', stiffness: 500, damping: 36 }}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        className="mx-auto flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
      >
        <div className="flex items-center gap-3 border-b border-slate-200 px-4">
          <Search size={18} className="flex-none text-slate-400" />
          <input
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={items[active] ? `${listId}-${active}` : undefined}
            aria-label="Search leads, chats, articles and pages"
            placeholder="A name, a phone number, something a patient said…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => (items.length ? (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length : 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                open(items[active]);
              }
            }}
            className="h-14 w-full bg-transparent text-base text-slate-900 outline-none placeholder:text-slate-400"
          />
          {busy && <Spinner className="h-4 w-4 text-slate-400" />}
        </div>
        <ul ref={list} id={listId} role="listbox" aria-label="Results" className="scroll-thin overflow-y-auto p-2">
          {items.map((item, i) => (
            <li key={`${item.group}-${item.id}`} role="presentation">
              {item.group !== items[i - 1]?.group && <p className="px-3 pb-1 pt-3 text-xs font-medium text-slate-500">{item.group}</p>}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseMove={() => setActive(i)}
                onClick={() => open(item)}
                className={cx('flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm', i === active ? 'bg-teal-50 text-teal-900' : 'text-slate-700')}
              >
                <span className="flex-none text-slate-400">{item.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-slate-900">{item.title}</span>
                  {item.detail && <span className="block truncate text-xs text-slate-500">{item.detail}</span>}
                </span>
                {item.end}
                {i === active && <CornerDownLeft size={14} className="hidden flex-none text-slate-400 sm:block" />}
              </div>
            </li>
          ))}
        </ul>
        {!items.length && !busy && <p className="px-5 pb-8 pt-4 text-center text-sm text-slate-500">Nothing matches “{q.trim()}”.</p>}
      </motion.div>
    </motion.div>
  );
}
