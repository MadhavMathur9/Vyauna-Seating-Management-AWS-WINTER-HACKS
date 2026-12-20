import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Flame,
  GripVertical,
  Lock,
  Snowflake,
  Unlock,
  Users,
  Volume2,
  Wind,
  X,
} from 'lucide-react';
import {
  getEffectiveCapacity,
  tableDistance,
  type Guest,
  type GuestTag,
  type Table,
} from '@shaadi/core-solver';
import { cn } from '../lib/utils';
import { useVenueStore } from '../state/useVenueStore';
import {
  GlassPanel,
  GoldSwitch,
  StatusBadge,
  type StatusBadgeTone,
} from './ui/primitives';

export interface TableDetailPanelProps {
  onClose?: () => void;
}

interface TableCategoryInfo {
  label:
    | 'Disabled'
    | 'Frozen'
    | 'Accessible (Wheelchair)'
    | 'Elder & VIP Priority'
    | 'Bride Side'
    | 'Groom & Mutual';
  tone: StatusBadgeTone;
  className?: string;
}

function getTableSemanticCategory(
  table: Table,
  guests: readonly Guest[],
): TableCategoryInfo {
  if (table.isDisabled) {
    return {
      label: 'Disabled',
      tone: 'neutral',
      className: 'bg-slate-200/75 text-[#334155] border-slate-400/60',
    };
  }
  if (table.isFrozen) {
    return {
      label: 'Frozen',
      tone: 'sky',
      className: 'bg-cyan-500/15 text-cyan-900 border-cyan-600/45',
    };
  }
  if (table.wheelchairSlots > 0 || guests.some((g) => g.tags.includes('wheelchair'))) {
    return {
      label: 'Accessible (Wheelchair)',
      tone: 'sky',
      className: 'bg-teal-500/15 text-teal-900 border-teal-600/45',
    };
  }
  if (
    guests.some(
      (g) =>
        g.ageGroup === 'elder' ||
        g.ageGroup === 'infant' ||
        g.tags.includes('elderly') ||
        g.tags.includes('infant') ||
        g.tags.includes('vip'),
    )
  ) {
    return {
      label: 'Elder & VIP Priority',
      tone: 'gold',
    };
  }
  let brideCount = 0;
  let groomCount = 0;
  for (const g of guests) {
    if (g.side === 'bride') brideCount += 1;
    else if (g.side === 'groom') groomCount += 1;
  }
  if (brideCount > groomCount) {
    return {
      label: 'Bride Side',
      tone: 'rose',
    };
  }
  return {
    label: 'Groom & Mutual',
    tone: 'neutral',
    className: 'bg-amber-100/80 text-[#78350F] border-amber-500/40',
  };
}

interface GuestBadge {
  key: string;
  label: string;
  className: string;
}

const TAG_BADGE_MAP: Record<GuestTag, { label: string; className: string }> = {
  elderly: {
    label: 'Elder',
    className: 'border-amber-600/40 bg-amber-500/15 text-[#92400E]',
  },
  wheelchair: {
    label: 'Wheelchair',
    className: 'border-teal-600/40 bg-teal-500/15 text-teal-900',
  },
  vip: {
    label: 'VIP',
    className: 'border-purple-600/40 bg-purple-500/15 text-purple-900',
  },
  infant: {
    label: 'Infant',
    className: 'border-pink-600/40 bg-pink-500/15 text-pink-900',
  },
  pure_veg: {
    label: 'Pure Veg',
    className: 'border-emerald-600/40 bg-emerald-500/15 text-emerald-900',
  },
  jain: {
    label: 'Jain',
    className: 'border-lime-600/45 bg-lime-500/15 text-lime-900',
  },
  kid: {
    label: 'Kid',
    className: 'border-indigo-600/40 bg-indigo-500/15 text-indigo-900',
  },
};

function getGuestBadges(guest: Guest): GuestBadge[] {
  const seen = new Set<GuestTag>();
  const orderedTags: GuestTag[] = [];

  if (guest.ageGroup === 'elder' || guest.tags.includes('elderly')) {
    seen.add('elderly');
    orderedTags.push('elderly');
  }
  if (guest.tags.includes('wheelchair')) {
    seen.add('wheelchair');
    orderedTags.push('wheelchair');
  }
  if (guest.tags.includes('vip')) {
    seen.add('vip');
    orderedTags.push('vip');
  }
  if (guest.ageGroup === 'infant' || guest.tags.includes('infant')) {
    seen.add('infant');
    orderedTags.push('infant');
  }
  for (const tag of guest.tags) {
    if (!seen.has(tag)) {
      seen.add(tag);
      orderedTags.push(tag);
    }
  }

  return orderedTags.map((tag) => ({
    key: tag,
    ...TAG_BADGE_MAP[tag],
  }));
}

function formatSideLabel(side: Guest['side']): string {
  if (side === 'bride') return 'Bride';
  if (side === 'groom') return 'Groom';
  return 'Mutual';
}

export function TableDetailPanel({ onClose }: TableDetailPanelProps) {
  const event = useVenueStore((s) => s.event);
  const selectedTableId = useVenueStore((s) => s.selectedTableId);
  const selectedGuestId = useVenueStore((s) => s.selectedGuestId);

  const selectTable = useVenueStore((s) => s.selectTable);
  const selectGuest = useVenueStore((s) => s.selectGuest);
  const toggleTableFreeze = useVenueStore((s) => s.toggleTableFreeze);
  const toggleGuestLock = useVenueStore((s) => s.toggleGuestLock);
  const moveGuestManual = useVenueStore((s) => s.moveGuestManual);

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const [hasMoreBelow, setHasMoreBelow] = useState(false);
  const [draggingGuestId, setDraggingGuestId] = useState<string | null>(null);

  const table = useMemo(
    () => event.tables.find((t) => t.id === selectedTableId) ?? null,
    [event.tables, selectedTableId],
  );

  const seatedGuests = useMemo(() => {
    if (!table) return [];
    return event.guests
      .filter((g) => event.currentPlan.assignments[g.id] === table.id)
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [event.guests, event.currentPlan.assignments, table]);

  const wheelchairCount = useMemo(
    () => seatedGuests.filter((g) => g.tags.includes('wheelchair')).length,
    [seatedGuests],
  );

  const effectiveCapacity = useMemo(() => {
    if (!table) return 0;
    return getEffectiveCapacity(table, wheelchairCount, event.config);
  }, [table, wheelchairCount, event.config]);

  const draughtExposure = useMemo(() => {
    if (!table) return 0;
    let total = 0;
    for (const draught of event.draughtZones) {
      if (!draught.isActive || draught.radius <= 0) continue;
      const dist = tableDistance(table, draught);
      if (dist < draught.radius) {
        total += draught.intensity * (1 - dist / draught.radius);
      }
    }
    return total;
  }, [table, event.draughtZones]);

  const tableViolations = useMemo(() => {
    if (!table) return [];
    return event.currentPlan.violations.filter((v) =>
      v.affectedTableIds.includes(table.id),
    );
  }, [event.currentPlan.violations, table]);

  const sortedTables = useMemo(
    () =>
      [...event.tables]
        .filter((t) => !t.isDisabled || t.id === selectedTableId)
        .sort((a, b) => a.label.localeCompare(b.label)),
    [event.tables, selectedTableId],
  );

  const tableOccupancy = useMemo(() => {
    const map = new Map<string, number>();
    for (const tid of Object.values(event.currentPlan.assignments)) {
      map.set(tid, (map.get(tid) ?? 0) + 1);
    }
    return map;
  }, [event.currentPlan.assignments]);

  const tableWheelchairCounts = useMemo(() => {
    const map = new Map<string, number>();
    const guestById = new Map(event.guests.map((g) => [g.id, g]));
    for (const [gid, tid] of Object.entries(event.currentPlan.assignments)) {
      const guest = guestById.get(gid);
      if (guest && guest.tags.includes('wheelchair')) {
        map.set(tid, (map.get(tid) ?? 0) + 1);
      }
    }
    return map;
  }, [event.guests, event.currentPlan.assignments]);

  const updateScrollFade = useCallback(() => {
    const el = scrollBodyRef.current;
    if (!el) return;
    setHasMoreBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 4);
  }, []);

  useEffect(() => {
    const el = scrollBodyRef.current;
    if (!el) return;
    updateScrollFade();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => updateScrollFade());
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateScrollFade, selectedTableId, seatedGuests.length, tableViolations.length]);

  const handleBackToSolver = () => {
    selectTable(null);
    selectGuest(null);
  };

  const handleClose = () => {
    selectTable(null);
    selectGuest(null);
    onClose?.();
  };

  if (!table) {
    return (
      <GlassPanel className="flex h-full w-full flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/65 px-4 py-3">
          <button
            type="button"
            onClick={handleBackToSolver}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[13px] font-medium text-[#92400E] transition-[background-color,color] duration-150 hover:bg-white/70 hover:text-[#78350F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
          >
            <ArrowLeft className="size-3.5" />
            <span>Back to Solver Control</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleClose();
            }}
            aria-label="Close table details"
            className="relative z-20 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/70 bg-white/45 text-[#0B1A33] transition-[background-color,border-color,color] duration-150 hover:border-amber-500/60 hover:bg-white/85 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="flex flex-1 items-center justify-center p-6 text-center text-[13px] text-[#334155]">
          Selected table is no longer available.
        </div>
      </GlassPanel>
    );
  }

  const category = getTableSemanticCategory(table, seatedGuests);
  const isOverCapacity = seatedGuests.length > effectiveCapacity;
  const isWheelchairBufferActive =
    event.config.wheelchairSpaceBuffer && wheelchairCount > 0;
  const isBelowWarmThreshold = table.warmthScore < event.config.warmZoneThreshold;
  const formattedDraught =
    Number(draughtExposure.toFixed(1)) === 0 ? '0' : draughtExposure.toFixed(1);

  return (
    <GlassPanel className="flex h-full w-full flex-col overflow-hidden">
      {/* Top Header */}
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-white/65 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleBackToSolver}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border border-white/75 bg-white/55 px-2.5 py-1 text-[13px] font-medium text-[#92400E]',
              'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
              'hover:border-amber-500/55 hover:bg-white/80 hover:text-[#78350F]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
            )}
          >
            <ArrowLeft className="size-3.5" />
            <span>Back to Solver Control</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleClose();
            }}
            aria-label="Close table details"
            className="relative z-20 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/70 bg-white/45 text-[#0B1A33] transition-[background-color,border-color,color] duration-150 hover:border-amber-500/60 hover:bg-white/85 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[15px] font-bold tracking-tight text-[#0F172A]">
              Table {table.label}
            </h2>
            <span className="text-[13px] font-medium text-[#334155]">
              {table.zone}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge tone={category.tone} className={category.className}>
              {table.isFrozen && <Snowflake className="size-3" />}
              {category.label}
            </StatusBadge>
          </div>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={scrollBodyRef}
          onScroll={updateScrollFade}
          className="flex h-full flex-col gap-4 overflow-y-auto px-4 pt-3.5 pb-10"
        >
          {/* Environment & Capacity Metrics Grid */}
          <section className="grid grid-cols-2 gap-2">
            {/* Occupancy */}
            <div
              className={cn(
                'rounded-xl border px-3 py-2',
                isOverCapacity
                  ? 'border-rose-500/50 bg-rose-50/75'
                  : 'frozen-glass-subtle',
              )}
            >
              <span className="flex items-center gap-1.5 text-[13px] font-medium text-[#334155]">
                <Users
                  className={cn(
                    'size-3.5',
                    isOverCapacity ? 'text-rose-600' : 'text-emerald-700',
                  )}
                />
                Occupancy
              </span>
              <div
                className={cn(
                  'mt-1 font-mono text-sm font-bold tabular-nums',
                  isOverCapacity ? 'text-rose-800' : 'text-emerald-800',
                )}
              >
                {seatedGuests.length} / {effectiveCapacity}
              </div>
              <p className="mt-0.5 text-[13px] leading-tight text-[#334155]">
                {isOverCapacity
                  ? `Over capacity by ${seatedGuests.length - effectiveCapacity}`
                  : isWheelchairBufferActive
                    ? `Wheelchair buffer (-${wheelchairCount} of ${table.capacity})`
                    : table.wheelchairSlots > 0
                      ? `${table.wheelchairSlots} wheelchair slots`
                      : `Base capacity ${table.capacity}`}
              </p>
            </div>

            {/* Warmth Score */}
            <div
              className={cn(
                'rounded-xl border px-3 py-2',
                isBelowWarmThreshold
                  ? 'border-amber-600/45 bg-amber-500/15'
                  : 'frozen-glass-subtle',
              )}
            >
              <span className="flex items-center gap-1.5 text-[13px] font-medium text-[#334155]">
                <Flame className="size-3.5 text-[#B45309]" />
                Warmth Score
              </span>
              <div className="mt-1 font-mono text-sm font-bold tabular-nums text-[#92400E]">
                {table.warmthScore} / 100
              </div>
              <p
                className={cn(
                  'mt-0.5 text-[13px] leading-tight',
                  isBelowWarmThreshold ? 'font-medium text-[#92400E]' : 'text-[#334155]',
                )}
              >
                {isBelowWarmThreshold
                  ? `Below ${event.config.warmZoneThreshold}°F cutoff`
                  : `Meets ${event.config.warmZoneThreshold}°F cutoff`}
              </p>
            </div>

            {/* Draught Exposure */}
            <div className="frozen-glass-subtle rounded-xl px-3 py-2">
              <span className="flex items-center gap-1.5 text-[13px] font-medium text-[#334155]">
                <Wind className="size-3.5 text-cyan-700" />
                Draught Exposure
              </span>
              <div
                className={cn(
                  'mt-1 font-mono text-sm font-bold tabular-nums',
                  draughtExposure > 0 ? 'text-cyan-900' : 'text-[#0F172A]',
                )}
              >
                {formattedDraught}
              </div>
              <p className="mt-0.5 text-[13px] leading-tight text-[#334155]">
                {draughtExposure > 0 ? 'Active cold air impact' : 'No active draught'}
              </p>
            </div>

            {/* Noise Exposure */}
            <div className="frozen-glass-subtle rounded-xl px-3 py-2">
              <span className="flex items-center gap-1.5 text-[13px] font-medium text-[#334155]">
                <Volume2 className="size-3.5 text-sky-700" />
                Noise Exposure
              </span>
              <div
                className={cn(
                  'mt-1 font-mono text-sm font-bold tabular-nums',
                  table.noiseScore >= 70 ? 'text-rose-800' : 'text-sky-900',
                )}
              >
                {table.noiseScore} / 100
              </div>
              <p className="mt-0.5 text-[13px] leading-tight text-[#334155]">
                {table.noiseScore >= 70
                  ? 'High DJ proximity'
                  : table.noiseScore >= 40
                    ? 'Moderate DJ bleed'
                    : 'Quiet acoustic zone'}
              </p>
            </div>
          </section>

          {/* Freeze Table Toggle */}
          <section className="frozen-glass-subtle rounded-xl px-3 py-2.5">
            <GoldSwitch
              label="Freeze table"
              description={
                table.isFrozen
                  ? 'Locked against solver additions or removals'
                  : 'Prevent solver from moving guests in or out'
              }
              checked={table.isFrozen}
              onCheckedChange={() => toggleTableFreeze(table.id)}
            />
          </section>

          <div className="h-px w-full bg-white/65" />

          {/* Conflicts on this Table */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-[#1E293B]">
                Conflicts on this Table
              </h3>
              <StatusBadge
                tone={
                  tableViolations.some((v) => v.severity === 'hard')
                    ? 'rose'
                    : tableViolations.length > 0
                      ? 'gold'
                      : 'emerald'
                }
                className="font-mono"
              >
                {tableViolations.length}
              </StatusBadge>
            </div>

            {tableViolations.length === 0 ? (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-600/35 bg-emerald-500/12 px-3 py-2 text-[13px] font-medium text-emerald-900">
                <CheckCircle2 className="size-3.5 shrink-0 text-emerald-700" />
                <span>0 conflicts on this table</span>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {tableViolations.map((v) => {
                  const isHard = v.severity === 'hard';
                  return (
                    <div
                      key={v.id}
                      className={cn(
                        'rounded-xl border px-3 py-2 text-[13px]',
                        isHard
                          ? 'border-rose-500/45 bg-rose-50/75 text-[#0F172A]'
                          : 'border-amber-600/40 bg-amber-50/75 text-[#0F172A]',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <StatusBadge
                          tone={isHard ? 'rose' : 'gold'}
                          className="px-2 py-0 text-[13px] font-bold uppercase"
                        >
                          {isHard ? (
                            <AlertOctagon className="size-3" />
                          ) : (
                            <AlertTriangle className="size-3" />
                          )}
                          {v.severity}
                        </StatusBadge>
                        <span className="font-mono text-[13px] font-medium text-[#334155]">
                          {v.code}
                        </span>
                      </div>
                      <p className="mt-1.5 leading-snug text-[#0F172A]">{v.message}</p>
                      {v.suggestedFix && (
                        <p className="mt-1 text-[13px] leading-snug text-[#334155]">
                          <span className="font-semibold text-[#92400E]">
                            Suggested fix:
                          </span>{' '}
                          {v.suggestedFix}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <div className="h-px w-full bg-white/65" />

          {/* Seated Guests List (Draggable onto 2D/3D canvas tables or swapped via select) */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-[#1E293B]">
                Seated Guests ({seatedGuests.length})
              </h3>
              <span className="text-[13px] text-[#334155]">
                Drag to table or move below
              </span>
            </div>

            {seatedGuests.length === 0 ? (
              <p className="rounded-xl border border-white/75 bg-white/45 py-5 text-center text-[13px] text-[#334155]">
                No guests currently seated at {table.label}.
              </p>
            ) : (
              <div className="flex flex-col gap-2">
                {seatedGuests.map((guest) => {
                  const badges = getGuestBadges(guest);
                  const familyGroup = guest.familyId.replace(/^fam-/, '');
                  const isDragging = draggingGuestId === guest.id;
                  const isSelected = selectedGuestId === guest.id;
                  return (
                    <div
                      key={guest.id}
                      draggable={true}
                      onDragStart={(e) => {
                        const payload = JSON.stringify({
                          guestId: guest.id,
                          fromTableId: table.id,
                        });
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('application/x-shaadi-guest-id', guest.id);
                        e.dataTransfer.setData('application/json', payload);
                        e.dataTransfer.setData('text/plain', payload);
                        setDraggingGuestId(guest.id);
                        selectGuest(guest.id);
                      }}
                      onDragEnd={() => {
                        setDraggingGuestId(null);
                      }}
                      onClick={() => selectGuest(guest.id)}
                      className={cn(
                        'cursor-grab rounded-xl border p-2.5 text-[13px] active:cursor-grabbing',
                        'transition-[background-color,border-color,box-shadow,opacity,transform] duration-150 ease-out motion-reduce:transition-none',
                        isDragging
                          ? 'scale-[0.99] border-amber-600 bg-amber-500/22 opacity-80 ring-2 ring-amber-500/45'
                          : isSelected
                            ? 'border-amber-600/60 bg-amber-500/16 shadow-[0_2px_10px_rgba(217,119,6,0.12)]'
                            : 'border-white/75 bg-white/52 hover:border-amber-500/45 hover:bg-white/75',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-1 items-start gap-1.5">
                          <GripVertical
                            aria-hidden="true"
                            className="mt-0.5 size-4 shrink-0 text-[#475569]"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13px] font-semibold text-[#0F172A]">
                              {guest.name}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-[#334155]">
                              <span className="font-mono text-[#334155]">
                                {familyGroup}
                              </span>
                              <span aria-hidden="true" className="text-[#475569]">
                                &middot;
                              </span>
                              <span className="text-[#334155]">
                                {formatSideLabel(guest.side)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          draggable={false}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleGuestLock(guest.id);
                          }}
                          title={guest.isLocked ? 'Unlock Guest' : 'Lock Guest'}
                          aria-label={
                            guest.isLocked
                              ? `Unlock ${guest.name}`
                              : `Lock ${guest.name}`
                          }
                          aria-pressed={guest.isLocked}
                          className={cn(
                            'shrink-0 rounded-lg border p-1.5',
                            'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                            guest.isLocked
                              ? 'border-amber-600/55 bg-amber-500/20 text-[#92400E]'
                              : 'border-white/80 bg-white/65 text-[#334155] hover:border-amber-500/45 hover:text-[#0F172A]',
                          )}
                        >
                          {guest.isLocked ? (
                            <Lock className="size-3.5" />
                          ) : (
                            <Unlock className="size-3.5" />
                          )}
                        </button>
                      </div>

                      {badges.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1 pl-5">
                          {badges.map((badge) => (
                            <span
                              key={badge.key}
                              className={cn(
                                'inline-flex items-center rounded-full border px-2 py-0.5 text-[13px] font-medium',
                                badge.className,
                              )}
                            >
                              {badge.label}
                            </span>
                          ))}
                        </div>
                      )}

                      <div
                        className="mt-2 pl-5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <select
                          aria-label={`Move ${guest.name} to table`}
                          value={table.id}
                          onChange={(e) =>
                            moveGuestManual(guest.id, e.target.value || null)
                          }
                          className="w-full rounded-lg border border-slate-300/80 bg-white/80 px-2.5 py-1.5 text-[13px] text-[#0F172A] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                        >
                          <option value="">Move to Unseated Tray</option>
                          {sortedTables.map((t) => {
                            const occ = tableOccupancy.get(t.id) ?? 0;
                            const effCap = getEffectiveCapacity(
                              t,
                              tableWheelchairCounts.get(t.id) ?? 0,
                              event.config,
                            );
                            const isFull = occ >= effCap;
                            return (
                              <option key={t.id} value={t.id}>
                                {t.label} ({occ}/{effCap})
                                {t.isFrozen ? ' (Frozen)' : ''}
                                {isFull ? ' (Full)' : ''}
                                {t.id === table.id ? ' — Current' : ''}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {hasMoreBelow && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-white/90 via-white/55 to-transparent"
          />
        )}
      </div>
    </GlassPanel>
  );
}
