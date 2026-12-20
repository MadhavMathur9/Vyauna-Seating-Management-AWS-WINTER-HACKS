import { ArrowRight, CheckCircle2, Eye, EyeOff, GitCompare, UserPlus, X } from 'lucide-react';
import { isElderOrInfantGuest } from '../canvas/isoMath';
import { cn } from '../lib/utils';
import { useVenueStore } from '../state/useVenueStore';

interface DiffDrawerProps {
  onClose?: () => void;
}

export function DiffDrawer({ onClose }: DiffDrawerProps) {
  const event = useVenueStore((s) => s.event);
  const planHistory = useVenueStore((s) => s.planHistory);
  const moveDiffOverlayActive = useVenueStore((s) => s.moveDiffOverlayActive);
  const moveDiffCompareMode = useVenueStore((s) => s.moveDiffCompareMode);
  const setOpenDrawer = useVenueStore((s) => s.setOpenDrawer);
  const selectGuest = useVenueStore((s) => s.selectGuest);
  const focusTable = useVenueStore((s) => s.focusTable);
  const setMoveDiffOverlayActive = useVenueStore((s) => s.setMoveDiffOverlayActive);
  const setMoveDiffCompareMode = useVenueStore((s) => s.setMoveDiffCompareMode);

  const handleClose = onClose ?? (() => setOpenDrawer('none'));
  const { currentPlan, tables, guests } = event;
  const diff = currentPlan.diff;

  const activeIdx = planHistory.findIndex((s) => s.version === event.activeVersion);
  const hasPrevSnapshot =
    planHistory.length >= 2 && (activeIdx > 0 || activeIdx === -1);

  const tableById = new Map(tables.map((t) => [t.id, t]));
  const tableLabelById = new Map(tables.map((t) => [t.id, t.label]));
  const guestById = new Map(guests.map((g) => [g.id, g]));

  const formatTable = (tableId: string | null, isAdded: boolean): string => {
    if (tableId === null) {
      return isAdded ? 'New RSVP' : 'Unseated';
    }
    return tableLabelById.get(tableId) ?? tableId;
  };

  return (
    <div className="flex h-full flex-col bg-transparent text-[#0B1A33]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/75 px-4 py-3">
        <div className="flex items-center gap-2">
          <GitCompare className="h-4 w-4 text-[#B45309]" />
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Minimal-Churn Move Diff
            </h3>
            <p className="text-[13px] text-[#334155]">
              {currentPlan.label.replace(/^v\d+\s*[·:-]?\s*/i, '').trim()}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleClose();
          }}
          aria-label="Close diff drawer"
          className="relative z-20 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/70 bg-white/45 text-[#0B1A33] transition-[background-color,border-color,color] duration-150 hover:border-amber-500/60 hover:bg-white/85 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Overlay & Before/After Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/75 bg-white/24 px-4 py-2.5">
        <div
          role="group"
          aria-label="Before or After comparison"
          className="inline-flex items-center rounded-full border border-white/80 bg-white/36 p-0.5"
        >
          <button
            type="button"
            disabled={!hasPrevSnapshot}
            onClick={() => setMoveDiffCompareMode('before')}
            className={cn(
              'rounded-full border px-3 py-1 text-[13px] font-semibold transition-[background-color,border-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none',
              moveDiffCompareMode === 'before'
                ? 'border-amber-600/50 bg-amber-500/20 text-[#92400E]'
                : 'border-transparent text-[#334155] hover:bg-white/65 hover:text-[#0F172A]',
            )}
          >
            Before
          </button>
          <button
            type="button"
            onClick={() => setMoveDiffCompareMode('after')}
            className={cn(
              'rounded-full border px-3 py-1 text-[13px] font-semibold transition-[background-color,border-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none',
              moveDiffCompareMode === 'after'
                ? 'border-amber-600/50 bg-amber-500/20 text-[#92400E]'
                : 'border-transparent text-[#334155] hover:bg-white/65 hover:text-[#0F172A]',
            )}
          >
            After
          </button>
        </div>

        <button
          type="button"
          aria-pressed={moveDiffOverlayActive}
          onClick={() => setMoveDiffOverlayActive(!moveDiffOverlayActive)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] font-semibold transition-[background-color,border-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none',
            moveDiffOverlayActive
              ? 'border-emerald-600/50 bg-emerald-500/15 text-emerald-900'
              : 'border-white/80 bg-white/60 text-[#334155] hover:border-amber-500/45 hover:text-[#0F172A]',
          )}
        >
          {moveDiffOverlayActive ? (
            <Eye className="h-3.5 w-3.5 text-emerald-700" />
          ) : (
            <EyeOff className="h-3.5 w-3.5 text-[#334155]" />
          )}
          <span>Overlay {moveDiffOverlayActive ? 'ON' : 'OFF'}</span>
        </button>
      </div>

      {!diff ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-[#334155]">
          <CheckCircle2 className="h-8 w-8 text-emerald-700" />
          <div className="mt-2 text-sm font-semibold text-[#0F172A]">
            Baseline Plan Snapshot
          </div>
          <p className="mt-1 text-[13px] text-[#334155]">
            Run an incremental repair or simulate late RSVPs to inspect exact table-to-table move diffs.
          </p>
        </div>
      ) : (
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {/* Summary Metrics */}
          <div className="grid grid-cols-3 gap-2">
            <div className="frozen-glass-subtle rounded-xl p-2.5">
              <div className="text-[13px] font-medium text-[#334155]">
                Stability
              </div>
              <div className="mt-0.5 font-mono text-lg font-bold tabular-nums text-emerald-800">
                {diff.stabilityPercentage.toFixed(1)}%
              </div>
            </div>

            <div className="frozen-glass-subtle rounded-xl p-2.5">
              <div className="text-[13px] font-medium text-[#334155]">
                Tables Intact
              </div>
              <div className="mt-0.5 font-mono text-lg font-bold tabular-nums text-sky-900">
                {diff.tablesUnaffected}
                <span className="text-[13px] font-normal text-[#334155]">
                  /{diff.totalTables}
                </span>
              </div>
            </div>

            <div className="frozen-glass-subtle rounded-xl p-2.5">
              <div className="text-[13px] font-medium text-[#334155]">
                Score Delta
              </div>
              <div
                className={cn(
                  'mt-0.5 font-mono text-lg font-bold tabular-nums',
                  diff.scoreDelta >= 0 ? 'text-[#92400E]' : 'text-rose-700',
                )}
              >
                {diff.scoreDelta >= 0 ? '+' : ''}
                {diff.scoreDelta.toFixed(1)}
              </div>
            </div>
          </div>

          {/* Newly Added Guests */}
          {diff.addedGuestIds.length > 0 && (
            <div>
              <div className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold uppercase tracking-wider text-emerald-800">
                <UserPlus className="h-3.5 w-3.5" />
                Added Guests ({diff.addedGuestIds.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {diff.addedGuestIds.map((gid) => {
                  const g = guestById.get(gid);
                  const tid = currentPlan.assignments[gid];
                  const tLabel = tid ? (tableLabelById.get(tid) ?? tid) : 'Unseated';
                  return (
                    <button
                      key={gid}
                      type="button"
                      onClick={() => {
                        selectGuest(gid);
                        if (tid) focusTable(tid);
                      }}
                      className="rounded-full border border-emerald-600/35 bg-emerald-500/12 px-2.5 py-1 text-[13px] font-medium text-emerald-900 transition-[background-color,border-color] duration-150 hover:bg-emerald-500/22 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                    >
                      {g?.name ?? gid}{' '}
                      <span className="font-mono font-semibold text-emerald-800">&rarr; {tLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* MoveRecord List */}
          <div>
            <div className="mb-2 flex items-center justify-between text-[13px] font-semibold uppercase tracking-wider text-[#334155]">
              <span>Exact Guest Moves ({diff.movedGuests.length})</span>
              {diff.unseatedGuestIds.length > 0 && (
                <span className="text-rose-700">
                  {diff.unseatedGuestIds.length} unseated
                </span>
              )}
            </div>

            {diff.movedGuests.length === 0 ? (
              <div className="rounded-xl border border-white/75 bg-white/50 p-4 text-center text-[13px] text-[#334155]">
                Zero existing guests needed to change tables.
              </div>
            ) : (
              <div className="space-y-1.5">
                {diff.movedGuests.map((m) => {
                  const isAdded = m.fromTableId === null;
                  const fromTable = m.fromTableId ? tableById.get(m.fromTableId) : undefined;
                  const toTable = m.toTableId ? tableById.get(m.toTableId) : undefined;
                  const guest = guestById.get(m.guestId);
                  const isThermalRescue =
                    !isAdded &&
                    Boolean(guest && isElderOrInfantGuest(guest)) &&
                    Boolean(fromTable && toTable && toTable.warmthScore > fromTable.warmthScore);

                  const reasonLabel = isAdded
                    ? 'New RSVP'
                    : isThermalRescue
                      ? 'Thermal Rescue'
                      : 'Rebalance';
                  const reasonColor = isAdded
                    ? '#059669'
                    : isThermalRescue
                      ? '#d97706'
                      : '#0284c7';
                  const targetTableId = m.toTableId ?? m.fromTableId;

                  return (
                    <button
                      key={m.guestId}
                      type="button"
                      onClick={() => {
                        selectGuest(m.guestId);
                        if (targetTableId) {
                          focusTable(targetTableId);
                        }
                      }}
                      className="flex w-full items-center justify-between rounded-xl border border-white/75 bg-white/55 px-3 py-2 text-left transition-[border-color,background-color] duration-150 hover:border-amber-500/55 hover:bg-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                    >
                      <div className="flex min-w-0 items-center gap-2.5 pr-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: reasonColor }}
                          title={reasonLabel}
                          aria-label={reasonLabel}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-semibold text-[#0F172A]">
                            {m.guestName}
                          </div>
                          <div className="text-[13px] text-[#334155]">{reasonLabel}</div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5 font-mono text-[13px]">
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.5',
                            isAdded
                              ? 'bg-emerald-500/15 text-emerald-900'
                              : 'bg-slate-200/80 text-[#1E293B]',
                          )}
                        >
                          {formatTable(m.fromTableId, isAdded)}
                        </span>
                        <ArrowRight className="h-3 w-3 text-[#B45309]" />
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-semibold text-[#92400E]">
                          {formatTable(m.toTableId, false)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
