import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Cpu,
  Download,
  Flame,
  Info,
  Loader2,
  Lock,
  Play,
  Printer,
  RotateCcw,
  Settings2,
  Users,
  X,
} from 'lucide-react';
import {
  DEFAULT_SOLVER_CONFIG,
  SOLVER_PRESETS,
  exportCatererCsv,
  type SolverConfig,
} from '@shaadi/core-solver';
import { cn } from '../lib/utils';
import { useVenueStore } from '../state/useVenueStore';
import {
  GlassPanel,
  GoldSlider,
  GoldSwitch,
  PillButton,
  StatusBadge,
} from './ui/primitives';

const PRESET_PILLS: Array<{
  id: Exclude<SolverConfig['preset'], 'custom'>;
  label: string;
  icon: typeof Flame;
}> = [
  {
    id: 'winter_comfort',
    label: 'Winter Comfort (Default)',
    icon: Flame,
  },
  {
    id: 'wedding_night_lock',
    label: 'Last-Minute Lock-In',
    icon: Lock,
  },
  {
    id: 'family_unity',
    label: 'Family Unity',
    icon: Users,
  },
  {
    id: 'heater_emergency',
    label: 'Heater Emergency',
    icon: AlertTriangle,
  },
];

function formatPresetSubtitle(id: Exclude<SolverConfig['preset'], 'custom'>): string {
  const p = SOLVER_PRESETS[id];
  const thermal =
    p.weights?.thermalPriority ?? DEFAULT_SOLVER_CONFIG.weights.thermalPriority;
  const churn =
    p.weights?.churnResistance ?? DEFAULT_SOLVER_CONFIG.weights.churnResistance;
  const family =
    p.weights?.familyCohesion ?? DEFAULT_SOLVER_CONFIG.weights.familyCohesion;
  const cutoff = p.warmZoneThreshold ?? DEFAULT_SOLVER_CONFIG.warmZoneThreshold;
  const modeLabel = p.mode === 'incremental_repair' ? 'Repair' : 'Global';

  if (id === 'family_unity') {
    return `${modeLabel} · Family ${family}% · Warmth ${thermal}% · Cutoff ${cutoff}°F`;
  }
  if (id === 'wedding_night_lock') {
    return `${modeLabel} · Churn ${churn}% · Warmth ${thermal}% · Cutoff ${cutoff}°F`;
  }
  return `${modeLabel} · Warmth ${thermal}% · Churn ${churn}% · Cutoff ${cutoff}°F`;
}

const SOFT_SLIDERS: Array<{
  key: keyof Pick<
    SolverConfig['weights'],
    'thermalPriority' | 'churnResistance' | 'familyCohesion' | 'acousticComfort'
  >;
  label: string;
  hint: string;
}> = [
  {
    key: 'thermalPriority',
    label: 'Warmth Priority (Elders)',
    hint: 'Higher favors warm heaters for elders/infants; lower relaxes thermal preference.',
  },
  {
    key: 'churnResistance',
    label: 'Stability / Churn Penalty',
    hint: 'Higher keeps existing guests at current tables; lower allows freer moves.',
  },
  {
    key: 'familyCohesion',
    label: 'Family Cohesion',
    hint: 'Higher keeps family blocks together; lower allows splitting for fit.',
  },
  {
    key: 'acousticComfort',
    label: 'Acoustic Comfort (DJ Buffer)',
    hint: 'Higher shields elders from DJ noise; lower seats closer to stage.',
  },
];

const HARD_TOGGLES: Array<{
  key:
    | 'wheelchairSpaceBuffer'
    | 'proximityKeepApart'
    | 'noOrphanFamilySplits'
    | 'caregiverBinding'
    | 'respectLocks'
    | 'pureVegGrouping';
  label: string;
}> = [
  { key: 'wheelchairSpaceBuffer', label: 'Wheelchair Space Buffer' },
  { key: 'proximityKeepApart', label: 'Strict Keep-Apart' },
  { key: 'noOrphanFamilySplits', label: 'No-Orphan Family Splits' },
  { key: 'caregiverBinding', label: 'Caregiver Binding' },
  { key: 'respectLocks', label: 'Respect Locks' },
  { key: 'pureVegGrouping', label: 'Pure-Veg Grouping' },
];

export interface SolverDashboardProps {
  onClose?: () => void;
  onCollapse?: () => void;
}

export function SolverDashboard({ onClose, onCollapse }: SolverDashboardProps) {
  const event = useVenueStore((s) => s.event);
  const isSolving = useVenueStore((s) => s.isSolving);
  const isDirty = useVenueStore((s) => s.isDirty);
  const lastError = useVenueStore((s) => s.lastError);
  const apiMode = useVenueStore((s) => s.apiMode);
  const lastApplyFeedback = useVenueStore((s) => s.lastApplyFeedback);
  const applyPreset = useVenueStore((s) => s.applyPreset);
  const updateConfig = useVenueStore((s) => s.updateConfig);
  const updateWeights = useVenueStore((s) => s.updateWeights);
  const resetToActivePreset = useVenueStore((s) => s.resetToActivePreset);
  const runSolve = useVenueStore((s) => s.runSolve);
  const setOpenDrawer = useVenueStore((s) => s.setOpenDrawer);
  const undoLastApply = useVenueStore((s) => s.undoLastApply);
  const dismissApplyFeedback = useVenueStore((s) => s.dismissApplyFeedback);

  const { config, currentPlan } = event;
  const presetDefaults =
    config.preset !== 'custom' ? SOLVER_PRESETS[config.preset] : undefined;
  const defaultWarmZoneCutoff =
    presetDefaults?.warmZoneThreshold ?? DEFAULT_SOLVER_CONFIG.warmZoneThreshold;
  const { score, diff, meta } = currentPlan;
  const totalViolations = score.hardViolationCount + score.softViolationCount;
  const movedCount = diff?.movedGuests.length ?? 0;
  const addedCount = diff?.addedGuestIds.length ?? 0;
  const stabilityTooltip = `Percentage of previously seated guests whose assigned table ID stayed unchanged (rounded to 0.1%). Weighted in score by Stability / Churn Penalty: ${config.weights.churnResistance}%.`;

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const [hasMoreBelow, setHasMoreBelow] = useState(false);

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
  }, [updateScrollFade, config.preset, lastError, isDirty, lastApplyFeedback]);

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
    <GlassPanel className="flex h-full w-full flex-col overflow-hidden">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/65 px-4 py-3">
        <div className="flex items-center gap-2">
          <Settings2 className="size-4 text-[#B45309]" aria-hidden="true" />
          <h2 className="text-[13px] font-bold tracking-wider text-[#0F172A] uppercase">
            SOLVER CONTROL
          </h2>
        </div>
        <div className="flex items-center gap-1.5">
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              aria-label="Collapse Solver Control panel"
              aria-expanded={true}
              title="Collapse Solver Control panel"
              className="inline-flex size-7 items-center justify-center rounded-lg border border-white/80 bg-white/38 backdrop-blur-md text-[#0B1A33] transition-[background-color,border-color,color] duration-150 hover:border-amber-500/60 hover:bg-white/62 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
            >
              <ChevronRight aria-hidden="true" className="size-4" />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Solver Control"
              className="rounded-lg p-1 text-[#334155] transition-[background-color,color] duration-150 hover:bg-white/70 hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Control Body */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={scrollBodyRef}
          onScroll={updateScrollFade}
          className="flex h-full flex-col gap-4 overflow-y-auto px-4 pt-3.5 pb-12"
        >
          {/* Stacked Preset Pills */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-[#1E293B]">Strategy Presets</h3>
              {config.preset === 'custom' && (
                <StatusBadge tone="neutral">Custom</StatusBadge>
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              {PRESET_PILLS.map((p) => {
                const Icon = p.icon;
                const active = config.preset === p.id;
                const subtitle = formatPresetSubtitle(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPreset(p.id)}
                    className={cn(
                      'flex w-full items-start gap-2 rounded-xl border px-3 py-2 text-left',
                      'transition-[background-color,border-color,color,box-shadow] duration-150 ease-out motion-reduce:transition-none',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                      active
                        ? 'border-amber-600/60 bg-amber-400/24 backdrop-blur-md text-[#0B1A33] shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_2px_12px_rgba(217,119,6,0.14)]'
                        : 'frozen-glass-subtle text-[#0B1A33] hover:border-amber-500/55 hover:bg-white/55',
                    )}
                  >
                    <Icon
                      className={cn(
                        'mt-0.5 size-3.5 shrink-0',
                        active ? 'text-[#B45309]' : 'text-[#334155]',
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-medium">{p.label}</span>
                        {active && (
                          <StatusBadge
                            tone="gold"
                            className="shrink-0 px-2 py-0 text-[13px] font-semibold"
                          >
                            Active
                          </StatusBadge>
                        )}
                      </div>
                      <p
                        className={cn(
                          'mt-0.5 text-[13px] leading-snug tabular-nums',
                          active ? 'text-[#78350F]' : 'text-[#334155]',
                        )}
                      >
                        {subtitle}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <div className="h-px w-full bg-white/65" />

          {/* Objective Sliders */}
          <section className="flex flex-col gap-3">
            <h3 className="text-[13px] font-semibold text-[#1E293B]">Objective Weights</h3>
            {SOFT_SLIDERS.map((slider) => {
              const defaultVal =
                presetDefaults?.weights?.[slider.key] ??
                DEFAULT_SOLVER_CONFIG.weights[slider.key];
              const currentVal = config.weights[slider.key];
              return (
                <GoldSlider
                  key={slider.key}
                  label={slider.label}
                  value={currentVal}
                  defaultValue={defaultVal}
                  isModified={currentVal !== defaultVal}
                  hint={slider.hint}
                  min={0}
                  max={100}
                  unit="%"
                  onChange={(val) => updateWeights({ [slider.key]: val })}
                />
              );
            })}
            <GoldSlider
              label="Warm-Zone Cutoff"
              value={config.warmZoneThreshold}
              defaultValue={defaultWarmZoneCutoff}
              isModified={config.warmZoneThreshold !== defaultWarmZoneCutoff}
              hint="Minimum warmth threshold required for elder tables (higher = stricter)."
              min={50}
              max={85}
              unit="°F"
              formatValue={(v) => `${v}°F`}
              onChange={(val) => updateConfig({ warmZoneThreshold: val })}
            />
          </section>

          <div className="h-px w-full bg-white/65" />

          {/* Hard Constraint Gold Switches */}
          <section className="flex flex-col gap-2.5">
            <h3 className="text-[13px] font-semibold text-[#1E293B]">Hard Constraints</h3>
            {HARD_TOGGLES.map((item) => (
              <GoldSwitch
                key={item.key}
                label={item.label}
                checked={config[item.key]}
                onCheckedChange={(checked) => updateConfig({ [item.key]: checked })}
              />
            ))}
          </section>

          <div className="h-px w-full bg-white/65" />

          {/* Compact AWS Step Functions Solver Status Card */}
          <section className="frozen-glass-subtle flex flex-col gap-2.5 rounded-xl p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#0F172A]">
                {apiMode === 'aws' ? (
                  <Cloud className="size-3.5 text-[#B45309]" />
                ) : (
                  <Cpu className="size-3.5 text-[#B45309]" />
                )}
                <span>AWS Step Functions Solver</span>
              </div>
              <button
                type="button"
                onClick={() => setOpenDrawer('conflicts')}
                className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                <StatusBadge
                  tone={
                    score.hardViolationCount > 0
                      ? 'rose'
                      : totalViolations > 0
                        ? 'gold'
                        : 'emerald'
                  }
                  className="font-mono"
                >
                  {totalViolations === 0 ? (
                    <>
                      <CheckCircle2 className="size-3" />
                      Optimal
                    </>
                  ) : (
                    `${score.hardViolationCount}H / ${score.softViolationCount}S`
                  )}
                </StatusBadge>
              </button>
            </div>

            {/* Solve Mode Toggle */}
            <div className="grid grid-cols-2 gap-1 rounded-full border border-white/80 bg-white/30 backdrop-blur-md p-0.5">
              <button
                type="button"
                onClick={() => updateConfig({ mode: 'incremental_repair' })}
                className={cn(
                  'rounded-full border px-2.5 py-1 text-[13px] font-medium',
                  'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                  config.mode === 'incremental_repair'
                    ? 'border-amber-600/55 bg-amber-400/24 text-[#92400E] font-semibold'
                    : 'border-transparent text-[#1E293B] hover:bg-white/48 hover:text-[#0B1A33]',
                )}
              >
                Incremental Repair
              </button>
              <button
                type="button"
                onClick={() => updateConfig({ mode: 'fresh_global' })}
                className={cn(
                  'rounded-full border px-2.5 py-1 text-[13px] font-medium',
                  'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                  config.mode === 'fresh_global'
                    ? 'border-amber-600/55 bg-amber-400/24 text-[#92400E] font-semibold'
                    : 'border-transparent text-[#1E293B] hover:bg-white/48 hover:text-[#0B1A33]',
                )}
              >
                Fresh Global
              </button>
            </div>

            {/* Parallel Workers */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] text-[#334155]">Parallel Workers</span>
              <div className="flex items-center gap-1">
                {([2, 4, 6] as const).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => updateConfig({ parallelWorkers: w })}
                    className={cn(
                      'h-6 min-w-7 rounded-full border px-2 font-mono text-[13px] font-semibold tabular-nums',
                      'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                      config.parallelWorkers === w
                        ? 'border-amber-600/55 bg-amber-400/24 text-[#92400E]'
                        : 'border-white/80 bg-white/38 text-[#0B1A33] hover:border-amber-500/55 hover:bg-white/62',
                    )}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>

            {/* Deterministic Seeds */}
            <GoldSwitch
              label="Deterministic Seeds"
              checked={config.deterministicSeeds}
              onCheckedChange={(checked) => updateConfig({ deterministicSeeds: checked })}
            />

            {/* Compact Telemetry Row */}
            <div className="flex items-center justify-between border-t border-white/65 pt-2 font-mono text-[13px] tabular-nums text-[#334155]">
              <span>
                {meta.durationMs.toFixed(0)}ms &middot; {meta.iterations.toLocaleString()} iters
              </span>
              <span>
                Seed #{meta.winningSeed} &middot;{' '}
                <span className="font-semibold text-[#92400E]">{score.totalScore.toFixed(1)}</span>
              </span>
            </div>
          </section>

          {/* Compact Late RSVP Re-Solve Diff Mini-Card */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => setOpenDrawer('diff')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setOpenDrawer('diff');
              }
            }}
            className={cn(
              'frozen-glass-subtle flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left',
              'transition-[background-color,border-color] duration-150 ease-out motion-reduce:transition-none',
              'hover:border-amber-500/55 hover:bg-white/55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#0F172A]">
                <ArrowRightLeft className="size-3.5 shrink-0 text-[#B45309]" />
                <span className="truncate">Late RSVP Re-Solve Diff</span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1 font-mono text-[13px] tabular-nums text-[#334155]">
                <span
                  tabIndex={0}
                  role="note"
                  title={stabilityTooltip}
                  aria-label={stabilityTooltip}
                  onClick={(e) => e.stopPropagation()}
                  className="group relative inline-flex cursor-help items-center gap-1 rounded underline decoration-dotted decoration-amber-600/60 underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                >
                  <span>{score.stabilityScore.toFixed(1)}% stable</span>
                  <Info className="size-3 text-[#334155]" />
                  <span
                    role="tooltip"
                    className="pointer-events-none absolute bottom-full left-0 z-50 mb-2 w-64 rounded-xl frozen-glass p-2.5 text-left font-sans text-[13px] font-normal leading-relaxed text-[#0B1A33] opacity-0 transition-opacity duration-150 motion-reduce:transition-none group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
                  >
                    <span className="block text-[#1E293B]">{stabilityTooltip}</span>
                    <span className="mt-1.5 inline-block rounded-full border border-amber-600/35 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[13px] font-semibold text-[#92400E]">
                      Churn Weight: {config.weights.churnResistance}%
                    </span>
                  </span>
                </span>
                <span>&middot; {movedCount} moved</span>
                {addedCount > 0 ? <span>&middot; +{addedCount} added</span> : null}
              </div>
            </div>
            <div className="shrink-0 text-right font-mono text-[13px] font-semibold tabular-nums">
              {diff && diff.scoreDelta !== 0 ? (
                <span className={diff.scoreDelta > 0 ? 'text-emerald-700' : 'text-rose-700'}>
                  {diff.scoreDelta > 0 ? '+' : ''}
                  {diff.scoreDelta.toFixed(1)}
                </span>
              ) : (
                <span className="text-[#92400E]">Inspect</span>
              )}
            </div>
          </div>
        </div>
        {hasMoreBelow && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-sky-100/75 via-sky-50/35 to-transparent"
          />
        )}
      </div>

      {/* Inline Apply Feedback Summary + Undo */}
      {lastApplyFeedback && (
        <div
          role="status"
          aria-live="polite"
          className="flex shrink-0 items-center justify-between gap-2 border-t border-emerald-500/30 bg-emerald-50/85 px-4 py-2 text-[13px] text-emerald-950"
        >
          <div className="min-w-0 flex-1 font-medium leading-snug">
            Moved {lastApplyFeedback.movedCount} guests, {lastApplyFeedback.conflictCount}{' '}
            conflicts, {lastApplyFeedback.stabilityPct.toFixed(1)}% stable
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={undoLastApply}
              className="inline-flex items-center gap-1 rounded-full border border-amber-600/45 bg-amber-500/18 px-2.5 py-0.5 text-[13px] font-semibold text-[#92400E] transition-colors duration-150 hover:bg-amber-500/28 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
            >
              <RotateCcw className="size-3" />
              Undo
            </button>
            <button
              type="button"
              onClick={dismissApplyFeedback}
              aria-label="Dismiss apply summary"
              className="rounded-full p-1 text-emerald-800 transition-colors duration-150 hover:bg-emerald-200/70 hover:text-emerald-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Pinned Primary & Secondary Action Footer */}
      <div className="flex shrink-0 flex-col gap-2 border-t border-white/75 bg-white/28 px-4 py-3 backdrop-blur-md">
        {lastError && (
          <div className="rounded-xl border border-rose-500/45 bg-rose-50/85 px-3 py-1.5 text-[13px] text-rose-900">
            {lastError}
          </div>
        )}
        {isDirty && (
          <div className="flex items-center justify-between gap-2 text-[13px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#92400E]">
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-[#D97706]"
              />
              Unapplied changes
            </span>
            <button
              type="button"
              onClick={resetToActivePreset}
              disabled={isSolving}
              className="cursor-pointer rounded text-[13px] font-medium text-[#334155] underline decoration-slate-500/60 underline-offset-2 transition-colors duration-150 hover:text-[#92400E] hover:decoration-amber-600/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
            >
              Reset to preset
            </button>
          </div>
        )}
        <PillButton
          variant="primary"
          size="md"
          disabled={!isDirty || isSolving}
          onClick={() => void runSolve()}
          className="w-full"
        >
          {isSolving ? (
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          ) : (
            <Play className="size-3.5" />
          )}
          <span>{isSolving ? 'Optimizing Seating…' : 'Apply & Re-Optimize'}</span>
        </PillButton>

        <div className="grid grid-cols-[1.3fr_1fr] gap-2">
          <PillButton
            variant="secondary"
            size="sm"
            onClick={() => setOpenDrawer('print')}
            className="w-full px-2.5"
          >
            <Printer className="size-3.5 shrink-0 text-[#B45309]" />
            <span>Print Table Cards</span>
          </PillButton>
          <PillButton
            variant="secondary"
            size="sm"
            onClick={handleExportCsv}
            className="w-full px-2.5"
          >
            <Download className="size-3.5 shrink-0 text-[#B45309]" />
            <span>Export CSV</span>
          </PillButton>
        </div>
      </div>
    </GlassPanel>
  );
}
