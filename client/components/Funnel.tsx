/**
 * How far enquiries get: each step's bar is its share of the conversations,
 * and the figure beside it is the share of the step before.
 */
export function Funnel({ steps }: { steps: { label: string; value: number; hint?: string }[] }) {
  const top = Math.max(1, ...steps.map((s) => s.value));
  return (
    <ol className="space-y-4">
      {steps.map((s, i) => {
        const before = steps[i - 1]?.value;
        const share = before ? Math.min(100, Math.round((s.value / before) * 100)) : undefined;
        return (
          <li key={s.label}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-slate-700">{s.label}</span>
              <span className="tabular-nums text-slate-500">
                {share !== undefined && <span className="mr-2 text-xs">{share}% of the step before</span>}
                <b className="font-semibold text-slate-900">{s.value}</b>
              </span>
            </div>
            <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-chart-key transition-[width] duration-700" style={{ width: `${(s.value / top) * 100}%`, opacity: 1 - i * 0.12 }} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
