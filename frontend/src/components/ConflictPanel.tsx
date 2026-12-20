import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Flame,
  RefreshCw,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import type { Violation } from '@shaadi/core-solver';
import { cn } from '../lib/utils';
import { useVenueStore } from '../state/useVenueStore';
import { PillButton, StatusBadge } from './ui/primitives';

interface ConflictPanelProps {
  onClose?: () => void;
}

export function ConflictPanel({ onClose }: ConflictPanelProps) {
  const event = useVenueStore((s) => s.event);
  const isSolving = useVenueStore((s) => s.isSolving);
  const setOpenDrawer = useVenueStore((s) => s.setOpenDrawer);
  const focusTable = useVenueStore((s) => s.focusTable);
  const addHeaterNearColdest = useVenueStore((s) => s.addHeaterNearColdest);
  const toggleTableFreeze = useVenueStore((s) => s.toggleTableFreeze);
  const toggleGuestLock = useVenueStore((s) => s.toggleGuestLock);
  const removeConstraint = useVenueStore((s) => s.removeConstraint);
  const applyPreset = useVenueStore((s) => s.applyPreset);
  const runSolve = useVenueStore((s) => s.runSolve);

  const handleClose = onClose ?? (() => setOpenDrawer('none'));
  const violations = event.currentPlan.violations;
  const hardCount = violations.filter((v) => v.severity === 'hard').length;
  const softCount = violations.filter((v) => v.severity === 'soft').length;

  const tableById = new Map(event.tables.map((t) => [t.id, t]));
  const guestById = new Map(event.guests.map((g) => [g.id, g]));

  const findRemovableConstraintId = (v: Violation): string | null => {
    const affected = new Set(v.affectedGuestIds);
    if (affected.size === 0) return null;

    if (v.code === 'KEEP_APART_BROKEN' || v.code === 'TRANSITIVE_CYCLE') {
      const keepApartMatch = event.constraints.find(
        (c) =>
          c.type === 'keep_apart' &&
          affected.has(c.guestAId) &&
          affected.has(c.guestBId),
      );
      if (keepApartMatch) return keepApartMatch.id;
    }

    const anyPairMatch = event.constraints.find(
      (c) => affected.has(c.guestAId) && affected.has(c.guestBId),
    );
    if (anyPairMatch) return anyPairMatch.id;

    const anyGuestMatch = event.constraints.find(
      (c) => affected.has(c.guestAId) || affected.has(c.guestBId),
    );
    return anyGuestMatch?.id ?? null;
  };

  const handleUnlockFix = (v: Violation) => {
    const frozenTarget = v.affectedTableIds
      .map((id) => tableById.get(id))
      .find((t) => t?.isFrozen);

    if (frozenTarget) {
      toggleTableFreeze(frozenTarget.id);
      return;
    }

    // Check if suggestedFix mentions a table label or ID
    if (v.suggestedFix) {
      const match = v.suggestedFix.match(/\b(table-\d+|T-\d+)\b/i);
      if (match?.[1]) {
        const ref = match[1].toLowerCase();
        const found = event.tables.find(
          (t) => t.id.toLowerCase() === ref || t.label.toLowerCase() === ref,
        );
        if (found?.isFrozen) {
          toggleTableFreeze(found.id);
          return;
        }
      }
    }

    // Otherwise unlock first affected locked guest
    const lockedGuestId = v.affectedGuestIds.find((gid) => guestById.get(gid)?.isLocked);
    if (lockedGuestId) {
      toggleGuestLock(lockedGuestId);
    }
  };

  return (
    <div className="flex h-full flex-col bg-transparent text-[#0B1A33]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/75 px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold text-[#0F172A]">
            Explainable Conflict Diagnostics
          </h3>
          <p className="text-[13px] text-[#334155]">
            {hardCount} hard &middot; {softCount} soft violations detected
          </p>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleClose();
          }}
          aria-label="Close diagnostics"
          className="relative z-20 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/70 bg-white/45 text-[#0B1A33] transition-[background-color,border-color,color] duration-150 hover:border-amber-500/60 hover:bg-white/85 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Quick Global Actions */}
      {violations.length > 0 && (
        <div className="flex flex-wrap gap-2 border-b border-white/75 bg-white/24 px-4 py-2.5">
          <PillButton
            variant="secondary"
            size="sm"
            disabled={isSolving}
            onClick={() => void runSolve('Repair Conflicts', 'incremental_repair')}
            className="border-amber-600/55 bg-amber-500/20 font-semibold text-[#92400E] hover:bg-amber-500/28"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', isSolving && 'animate-spin motion-reduce:animate-none')} />
            <span>Re-Optimize Plan</span>
          </PillButton>
          {violations.some((v) => v.code === 'COLD_ELDER') && (
            <PillButton
              variant="secondary"
              size="sm"
              onClick={addHeaterNearColdest}
              className="border-amber-600/45 bg-white/70 text-[#92400E] hover:bg-white/90"
            >
              <Flame className="h-3.5 w-3.5 text-[#D97706]" />
              <span>Add 2 Heaters</span>
            </PillButton>
          )}
        </div>
      )}

      {/* Diagnostics List */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
        {violations.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-emerald-600/35 bg-emerald-50/75 px-6 py-12 text-center">
            <CheckCircle2 className="h-9 w-9 text-emerald-700" />
            <div className="mt-3 text-sm font-semibold text-emerald-900">
              All Constraints &amp; Thermal Thresholds Satisfied
            </div>
            <p className="mt-1 text-[13px] text-[#334155]">
              0 hard violations and 0 soft warnings on the active seating plan.
            </p>
          </div>
        ) : (
          violations.map((v) => {
            const isHard = v.severity === 'hard';
            const removableConstraintId =
              v.code === 'TRANSITIVE_CYCLE' || v.code === 'KEEP_APART_BROKEN'
                ? findRemovableConstraintId(v)
                : null;

            const primaryTableId = v.affectedTableIds[0];

            return (
              <div
                key={v.id}
                role={primaryTableId ? 'button' : undefined}
                tabIndex={primaryTableId ? 0 : undefined}
                onClick={primaryTableId ? () => focusTable(primaryTableId) : undefined}
                onKeyDown={
                  primaryTableId
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          focusTable(primaryTableId);
                        }
                      }
                    : undefined
                }
                className={cn(
                  'rounded-xl border p-3 transition-[border-color,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none',
                  primaryTableId && 'cursor-pointer hover:border-amber-500/65',
                  isHard
                    ? 'border-rose-500/45 bg-rose-50/75'
                    : 'border-amber-600/40 bg-amber-50/75',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {isHard ? (
                      <AlertOctagon className="h-4 w-4 shrink-0 text-rose-700" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 shrink-0 text-[#B45309]" />
                    )}
                    <StatusBadge
                      tone={isHard ? 'rose' : 'gold'}
                      className="px-2 py-0 text-[13px] font-bold uppercase tracking-wider"
                    >
                      {v.severity}
                    </StatusBadge>
                    <span className="font-mono text-[13px] font-semibold text-[#1E293B]">
                      {v.code}
                    </span>
                  </div>
                </div>

                <p className="mt-2 text-[13px] leading-relaxed text-[#0F172A]">
                  {v.message}
                </p>

                {v.suggestedFix && (
                  <p className="mt-1.5 text-[13px] text-[#334155]">
                    <span className="font-semibold text-[#92400E]">Suggested fix:</span>{' '}
                    {v.suggestedFix}
                  </p>
                )}

                {v.affectedTableIds.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {v.affectedTableIds.slice(0, 6).map((tid) => {
                      const t = tableById.get(tid);
                      return (
                        <button
                          key={tid}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            focusTable(tid);
                          }}
                          className="rounded-full border border-sky-600/40 bg-sky-50/85 px-2.5 py-0.5 text-[13px] font-medium text-sky-900 transition-[border-color,background-color] duration-150 hover:border-sky-700 hover:bg-sky-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                        >
                          {t?.label ?? tid}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 1-Click Fix Buttons */}
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {v.code === 'COLD_ELDER' && (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          addHeaterNearColdest();
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-amber-600/45 bg-amber-500/18 px-2.5 py-1 text-[13px] font-semibold text-[#92400E] transition-[background-color,border-color] duration-150 hover:bg-amber-500/28 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                      >
                        <Flame className="h-3.5 w-3.5" />
                        Add 2 Heaters
                      </button>
                      <button
                        type="button"
                        disabled={isSolving}
                        onClick={(e) => {
                          e.stopPropagation();
                          applyPreset('heater_emergency');
                          void runSolve('Heater Emergency Repair', 'incremental_repair');
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-white/80 bg-white/75 px-2.5 py-1 text-[13px] font-medium text-[#0F172A] transition-[background-color,border-color] duration-150 hover:border-amber-500/50 hover:bg-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Emergency Re-Solve
                      </button>
                    </>
                  )}

                  {v.code === 'LOCK_VIOLATED' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleUnlockFix(v);
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-sky-600/45 bg-sky-500/15 px-2.5 py-1 text-[13px] font-semibold text-sky-900 transition-[background-color,border-color] duration-150 hover:bg-sky-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                    >
                      <Unlock className="h-3.5 w-3.5" />
                      Unlock Suggested Table
                    </button>
                  )}

                  {(v.code === 'TRANSITIVE_CYCLE' || v.code === 'KEEP_APART_BROKEN') &&
                    removableConstraintId && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeConstraint(removableConstraintId);
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-rose-600/65 bg-rose-50/75 px-2.5 py-1 text-[13px] font-semibold text-rose-700 transition-[background-color,border-color] duration-150 hover:bg-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove Constraint
                      </button>
                    )}

                  <button
                    type="button"
                    disabled={isSolving}
                    onClick={(e) => {
                      e.stopPropagation();
                      void runSolve(`Fix ${v.code}`, 'incremental_repair');
                    }}
                    className="inline-flex items-center gap-1 rounded-full border border-white/80 bg-white/75 px-2.5 py-1 text-[13px] font-medium text-[#0F172A] transition-[background-color,border-color] duration-150 hover:border-amber-500/50 hover:bg-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Re-Optimize
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
