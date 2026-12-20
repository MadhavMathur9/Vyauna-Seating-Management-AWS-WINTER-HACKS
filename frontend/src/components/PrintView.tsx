import { useMemo, useState } from 'react';
import { Download, Printer, Sparkles, Table2, X } from 'lucide-react';
import { exportCatererCsv, type Guest, type Table } from '@shaadi/core-solver';
import { useVenueStore } from '../state/useVenueStore';

type PrintTab = 'both' | 'tents' | 'chart';

interface TableCardData {
  table: Table;
  guests: Guest[];
  pureVegCount: number;
  jainCount: number;
  wheelchairCount: number;
  elderCount: number;
}

interface PrintViewProps {
  onClose?: () => void;
}

export function PrintView({ onClose }: PrintViewProps) {
  const event = useVenueStore((s) => s.event);
  const setOpenDrawer = useVenueStore((s) => s.setOpenDrawer);
  const handleClose = onClose ?? (() => setOpenDrawer('none'));
  const [tab, setTab] = useState<PrintTab>('both');

  const tableCards = useMemo<TableCardData[]>(() => {
    const byTable = new Map<string, Guest[]>();
    for (const guest of event.guests) {
      const tid = event.currentPlan.assignments[guest.id];
      if (!tid) continue;
      const list = byTable.get(tid);
      if (list) {
        list.push(guest);
      } else {
        byTable.set(tid, [guest]);
      }
    }

    return [...event.tables]
      .filter((t) => !t.isDisabled)
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((table) => {
        const guests = [...(byTable.get(table.id) ?? [])].sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        return {
          table,
          guests,
          pureVegCount: guests.filter((g) => g.tags.includes('pure_veg')).length,
          jainCount: guests.filter((g) => g.tags.includes('jain')).length,
          wheelchairCount: guests.filter((g) => g.tags.includes('wheelchair')).length,
          elderCount: guests.filter(
            (g) => g.ageGroup === 'elder' || g.tags.includes('elderly'),
          ).length,
        };
      });
  }, [event.tables, event.guests, event.currentPlan.assignments]);

  const masterDirectory = useMemo(() => {
    const tableById = new Map(event.tables.map((t) => [t.id, t]));
    return [...event.guests]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((guest) => {
        const tid = event.currentPlan.assignments[guest.id];
        const table = tid ? tableById.get(tid) : undefined;
        return { guest, table };
      });
  }, [event.guests, event.tables, event.currentPlan.assignments]);

  const seatedTotal = useMemo(
    () => Object.keys(event.currentPlan.assignments).length,
    [event.currentPlan.assignments],
  );

  const handleExportCsv = () => {
    const csv = exportCatererCsv(event);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${event.eventId}-caterer-seating.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="print-sheet flex h-full flex-col bg-slate-900 text-slate-100 print:block print:bg-white print:text-slate-900">
      {/* Screen Header (Hidden when printing) */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
            <Printer className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Print Table Cards &amp; Master Chart
            </h2>
            <p className="text-xs text-slate-400">
              {seatedTotal} seated across{' '}
              {tableCards.filter((c) => c.guests.length > 0).length} tables
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
            {(['both', 'tents', 'chart'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setTab(mode)}
                className={`rounded-md px-2.5 py-1 font-medium capitalize transition ${
                  tab === mode
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {mode === 'both' ? 'All Sheets' : mode === 'tents' ? 'Table Tents' : 'Master Chart'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5 text-emerald-400" />
            Caterer CSV
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400"
          >
            <Printer className="h-3.5 w-3.5" />
            Print Table Cards
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleClose();
            }}
            className="relative z-20 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/70 bg-white/45 text-[#0B1A33] transition-[background-color,border-color,color] duration-150 hover:border-amber-500/60 hover:bg-white/85 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
            aria-label="Close Print View"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Printable Body */}
      <div className="flex-1 space-y-8 overflow-y-auto p-6 print:overflow-visible print:p-0">
        {/* Print-only banner */}
        <div className="hidden border-b-2 border-slate-900 pb-3 print:block">
          <div className="flex items-baseline justify-between">
            <h1 className="text-xl font-bold text-slate-900">{event.title}</h1>
            <span className="text-xs font-medium text-slate-600">
              {seatedTotal}/{event.guests.length} Seated
            </span>
          </div>
        </div>

        {/* Section 1: Printable Table Tents */}
        {(tab === 'both' || tab === 'tents') && (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-amber-300 print:text-slate-900">
                <Sparkles className="h-4 w-4 print:hidden" />
                Printable Table Tents
              </h3>
              <span className="text-xs text-slate-400 print:text-slate-600">
                {tableCards.length} tables (break-inside: avoid)
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 print:grid-cols-2 print:gap-4">
              {tableCards.map((card) => (
                <article
                  key={card.table.id}
                  className="print-table-card rounded-2xl border border-slate-700 bg-slate-950/70 p-4 shadow-sm print:rounded-xl print:border-slate-300 print:bg-white print:text-slate-900"
                >
                  <div className="flex items-start justify-between border-b border-slate-800 pb-2.5 print:border-slate-300">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-widest text-amber-400 print:text-amber-700">
                        {event.title}
                      </p>
                      <h4 className="mt-0.5 text-xl font-bold tracking-tight text-slate-100 print:text-slate-900">
                        Table {card.table.label}
                      </h4>
                      <p className="text-xs text-slate-400 print:text-slate-600">
                        {card.table.zone} &middot; Warmth {card.table.warmthScore}/100
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="inline-block rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs font-semibold text-slate-200 print:border-slate-300 print:bg-slate-100 print:text-slate-900">
                        {card.guests.length}/{card.table.capacity} seats
                      </span>
                      {card.table.isFrozen && (
                        <p className="mt-1 text-[10px] font-medium text-cyan-400 print:text-cyan-700">
                          Frozen Table
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Dietary / Elder Summary */}
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
                    {card.pureVegCount > 0 && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-medium text-emerald-300 print:border print:border-emerald-300 print:bg-emerald-50 print:text-emerald-800">
                        Pure Veg: {card.pureVegCount}
                      </span>
                    )}
                    {card.jainCount > 0 && (
                      <span className="rounded bg-lime-500/15 px-1.5 py-0.5 font-medium text-lime-300 print:border print:border-lime-300 print:bg-lime-50 print:text-lime-800">
                        Jain: {card.jainCount}
                      </span>
                    )}
                    {card.wheelchairCount > 0 && (
                      <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-medium text-sky-300 print:border print:border-sky-300 print:bg-sky-50 print:text-sky-800">
                        Wheelchair: {card.wheelchairCount}
                      </span>
                    )}
                    {card.elderCount > 0 && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-300 print:border print:border-amber-300 print:bg-amber-50 print:text-amber-800">
                        Elders: {card.elderCount}
                      </span>
                    )}
                  </div>

                  {/* Seated Guest List */}
                  {card.guests.length === 0 ? (
                    <p className="mt-3 text-xs italic text-slate-500">
                      Open reserve table (0 guests assigned)
                    </p>
                  ) : (
                    <ol className="mt-3 space-y-1 text-xs">
                      {card.guests.map((guest, idx) => (
                        <li
                          key={guest.id}
                          className="flex items-center justify-between border-b border-slate-800/60 pb-1 last:border-b-0 print:border-slate-200"
                        >
                          <span className="font-medium text-slate-100 print:text-slate-900">
                            {idx + 1}. {guest.name}
                          </span>
                          <span className="text-[10px] text-slate-400 print:text-slate-600">
                            {guest.tags.length > 0 ? guest.tags.join(', ') : guest.side}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </article>
              ))}
            </div>
          </section>
        )}

        {/* Section 2: Master Seating Chart */}
        {(tab === 'both' || tab === 'chart') && (
          <section className="space-y-3 pt-2 print:break-before-page">
            <div className="flex items-center justify-between">
              <h3 className="inline-flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-emerald-300 print:text-slate-900">
                <Table2 className="h-4 w-4 print:hidden" />
                Master Seating Chart (Alphabetical)
              </h3>
              <span className="text-xs text-slate-400 print:text-slate-600">
                {masterDirectory.length} guests
              </span>
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-700 print:border-slate-300">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="bg-slate-950 text-[11px] uppercase tracking-wider text-slate-400 print:bg-slate-100 print:text-slate-700">
                  <tr>
                    <th className="px-3 py-2">Guest</th>
                    <th className="px-3 py-2">Table</th>
                    <th className="px-3 py-2">Zone</th>
                    <th className="px-3 py-2">Family</th>
                    <th className="px-3 py-2">Tags / Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 print:divide-slate-200">
                  {masterDirectory.map(({ guest, table }) => (
                    <tr
                      key={guest.id}
                      className="bg-slate-900/50 print:bg-white print:text-slate-900"
                    >
                      <td className="px-3 py-1.5 font-medium text-slate-100 print:text-slate-900">
                        {guest.name}
                        {guest.aliases && guest.aliases.length > 0 && (
                          <span className="ml-1.5 text-[10px] text-slate-400 print:text-slate-500">
                            ({guest.aliases[0]})
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 font-semibold text-amber-300 print:text-slate-900">
                        {table ? table.label : 'UNSEATED'}
                      </td>
                      <td className="px-3 py-1.5 text-slate-300 print:text-slate-700">
                        {table ? table.zone : '—'}
                      </td>
                      <td className="px-3 py-1.5 text-slate-400 print:text-slate-600">
                        {guest.familyId}
                      </td>
                      <td className="px-3 py-1.5 text-slate-400 print:text-slate-600">
                        {guest.tags.join(', ') || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
