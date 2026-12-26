import { AlertTriangle, MoveRight } from 'lucide-react';
import { LayoutGroup, motion } from 'motion/react';
import { useState } from 'react';
import { api, useApi } from '../api.ts';
import { compactMoney, money, timeAgo } from '../format.ts';
import type { BoardColumn, Lead, LeadStatus } from '../types.ts';
import { ErrorNote, LEAD_STATUS, Loading, TierBadge, cx, useToast } from '../ui.tsx';

const HINT: Partial<Record<LeadStatus, string>> = {
  NEW: 'Nobody has replied yet',
  CONTACTED: 'You called or wrote',
  QUALIFIED: 'Ready to book',
  BOOKED: 'A visit is in the calendar',
  WON: 'Came in for treatment',
  LOST: 'Decided against it',
};
/** Follow-up emails stop in these stages. */
const STOPS: LeadStatus[] = ['BOOKED', 'WON', 'LOST'];

const without = (columns: BoardColumn[], lead: Lead) =>
  columns.map((c) => (c.status === lead.status ? { ...c, total: c.total - 1, value: c.value - lead.estimatedValue, items: c.items.filter((l) => l.id !== lead.id) } : c));
const withLead = (columns: BoardColumn[], lead: Lead) =>
  columns.map((c) => (c.status === lead.status ? { ...c, total: c.total + 1, value: c.value + lead.estimatedValue, items: [lead, ...c.items] } : c));

/** Every open lead by stage. Drag a card, or use its "Move to" menu. */
export function LeadBoard({ editable, version }: { editable: boolean; version: number }) {
  const board = useApi<{ columns: BoardColumn[] }>(`/leads/board?v=${version}`);
  const [dragging, setDragging] = useState<Lead>();
  const [over, setOver] = useState<LeadStatus>();
  const toast = useToast();

  async function move(lead: Lead, status: LeadStatus, undo = false) {
    if (lead.status === status) return;
    const moved = { ...lead, status };
    board.setData((d) => (d ? { columns: withLead(without(d.columns, lead), moved) } : d));
    try {
      await api<Lead>(`/leads/${lead.id}`, { method: 'PATCH', body: { status } });
      const name = lead.name ?? 'The lead';
      if (undo) toast(`${name} is back in ${LEAD_STATUS[status].label}`);
      else
        toast(`${name} moved to ${LEAD_STATUS[status].label}${STOPS.includes(status) && !STOPS.includes(lead.status) ? '. Follow-up emails have stopped' : ''}`, 'ok', {
          label: 'Undo',
          run: () => void move(moved, lead.status, true),
        });
    } catch (e) {
      board.setData((d) => (d ? { columns: withLead(without(d.columns, moved), lead) } : d));
      toast(e instanceof Error ? e.message : 'Something went wrong.', 'error');
    }
  }

  if (board.error) return <ErrorNote error={board.error} onRetry={board.reload} />;
  if (!board.data) return <Loading />;

  return (
    <LayoutGroup>
      <div className="scroll-thin -mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-3 sm:-mx-6 sm:snap-none sm:px-6" tabIndex={0} role="region" aria-label="Lead pipeline, scrolls sideways">
        {board.data.columns.map((c) => (
          <section
            key={c.status}
            aria-label={`${LEAD_STATUS[c.status].label}, ${c.total} ${c.total === 1 ? 'lead' : 'leads'}`}
            onDragOver={(e) => {
              if (!dragging) return;
              e.preventDefault();
              setOver(c.status);
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(undefined)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(undefined);
              if (dragging) void move(dragging, c.status);
              setDragging(undefined);
            }}
            className={cx(
              'flex w-[82vw] max-w-[300px] flex-none snap-center flex-col rounded-2xl border p-2 transition-colors sm:w-[252px]',
              over === c.status && dragging?.status !== c.status ? 'border-teal-700 bg-teal-50' : 'border-transparent bg-slate-100'
            )}
          >
            <header className="px-2 pb-2 pt-1">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  {LEAD_STATUS[c.status].label} <span className="font-normal tabular-nums text-slate-500">{c.total}</span>
                </h2>
                {c.value > 0 && (
                  <span className="text-xs font-medium tabular-nums text-slate-600" title={`${money(c.value)} estimated treatment value`}>
                    {compactMoney(c.value)}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">{HINT[c.status]}</p>
            </header>
            <ul className="flex min-h-24 flex-1 flex-col gap-2">
              {c.items.map((l) => (
                <motion.li key={l.id} layout="position" layoutId={l.id} transition={{ type: 'spring', stiffness: 520, damping: 42 }}>
                  <div
                    draggable={editable}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', l.id);
                      setDragging(l);
                    }}
                    onDragEnd={() => {
                      setDragging(undefined);
                      setOver(undefined);
                    }}
                    className={cx('rounded-xl border border-slate-200 bg-white p-3 shadow-sm transition-shadow hover:shadow-md', editable && 'cursor-grab active:cursor-grabbing', dragging?.id === l.id && 'opacity-40')}
                  >
                    <a href={`#/leads/${l.id}`} draggable={false} className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 tap hover:underline">
                      {l.urgent && <AlertTriangle size={14} className="flex-none text-red-600" aria-label="Urgent" />}
                      <span className="truncate">{l.name ?? l.email ?? 'Unnamed lead'}</span>
                    </a>
                    <p className="mt-0.5 truncate text-xs text-slate-600">{l.serviceInterest ?? 'General enquiry'}</p>
                    <div className="mt-2.5 flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="flex items-center gap-2 tabular-nums" title={l.scoreReasons.join('\n') || undefined}>
                        <TierBadge tier={l.tier} score={l.score} />
                        {l.estimatedValue > 0 && compactMoney(l.estimatedValue)}
                      </span>
                      <span>{timeAgo(l.lastActivityAt)}</span>
                    </div>
                    {editable && (
                      <label className="relative mt-2 flex items-center gap-1.5 text-xs font-medium text-teal-700">
                        <MoveRight size={13} /> Move to
                        <select aria-label={`Move ${l.name ?? 'this lead'} to`} value={l.status} onChange={(e) => void move(l, e.target.value as LeadStatus)} className="absolute inset-0 cursor-pointer opacity-0">
                          {board.data!.columns.map((x) => (
                            <option key={x.status} value={x.status}>
                              {LEAD_STATUS[x.status].label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                </motion.li>
              ))}
              {!c.items.length && <li className="grid flex-1 place-items-center rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-xs text-slate-500">{editable ? 'Drop a lead here' : 'No leads'}</li>}
              {c.total > c.items.length && <li className="px-2 pb-1 text-center text-xs text-slate-500">and {c.total - c.items.length} more in the list</li>}
            </ul>
          </section>
        ))}
      </div>
    </LayoutGroup>
  );
}
