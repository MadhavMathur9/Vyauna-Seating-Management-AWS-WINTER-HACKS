import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  GitCommitHorizontal,
  Info,
  MapPin,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Snowflake,
  UserPlus,
  Users,
  Wind,
  ZapOff,
} from 'lucide-react';
import { VenueCanvas } from '../canvas/VenueCanvas';
import { ConflictPanel } from '../components/ConflictPanel';
import { DiffDrawer } from '../components/DiffDrawer';
import { GuestManager } from '../components/GuestManager';
import { NlRuleBar } from '../components/NlRuleBar';
import { PrintView } from '../components/PrintView';
import { SolverDashboard } from '../components/SolverDashboard';
import { TableDetailPanel } from '../components/TableDetailPanel';
import { GlassPanel, PillButton } from '../components/ui/primitives';
import { cn } from '../lib/utils';
import { useVenueStore } from '../state/useVenueStore';

const BASE_ACTION_CHIP_CLASS =
  'border-white/80 bg-white/38 text-[#0B1A33] backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] hover:border-amber-500/60 hover:bg-white/62';
const ACTIVE_ACTION_CHIP_CLASS =
  'border-amber-600/65 bg-amber-400/24 text-[#92400E] backdrop-blur-md hover:border-amber-600/80 hover:bg-amber-400/32 font-semibold';
const OUTAGE_ACTION_CHIP_CLASS =
  'border-rose-600/75 bg-rose-100/45 text-rose-800 backdrop-blur-md hover:border-rose-700 hover:bg-rose-100/70';
const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 focus-visible:ring-offset-[#BCE2FF]';

interface WorkspacePageProps {
  onNavigate: (to: string) => void;
  snowEnabled?: boolean;
  onToggleSnow?: () => void;
}

function stripVersionPrefix(label: string): string {
  return label.replace(/^v\d+\s*[·:-]?\s*/i, '').trim();
}

function formatScenarioLabel(label: string): string {
  const cleaned = stripVersionPrefix(label);
  const lower = cleaned.toLowerCase();

  if (lower.includes('initial 400')) return 'Scenario: Initial 400';
  if (lower.includes('late rsvp')) {
    const numMatch = cleaned.match(/\+\d+/);
    return `Scenario: ${numMatch ? numMatch[0] : '+12'} RSVP`;
  }
  if (lower.includes('heater emergency')) return 'Scenario: Heater Repair';
  if (lower.startsWith('restored')) return 'Scenario: Restored';
  if (lower.includes('incremental repair')) return 'Scenario: Inc. Repair';
  if (lower.includes('global optimize')) return 'Scenario: Global Opt.';
  if (lower.includes('apply nl rule')) return 'Scenario: NL Rules';

  const short = cleaned.length > 14 ? `${cleaned.slice(0, 13)}…` : cleaned || 'Plan';
  return `Scenario: ${short}`;
}

export function WorkspacePage({
  onNavigate,
  snowEnabled = true,
  onToggleSnow,
}: WorkspacePageProps) {
  const event = useVenueStore((s) => s.event);
  const planHistory = useVenueStore((s) => s.planHistory);
  const selectedTableId = useVenueStore((s) => s.selectedTableId);
  const isSolving = useVenueStore((s) => s.isSolving);
  const lastError = useVenueStore((s) => s.lastError);
  const openDrawer = useVenueStore((s) => s.openDrawer);
  const moveDiffOverlayActive = useVenueStore((s) => s.moveDiffOverlayActive);
  const panelCollapsed = useVenueStore((s) => s.panelCollapsed);

  const selectTable = useVenueStore((s) => s.selectTable);
  const focusTable = useVenueStore((s) => s.focusTable);
  const setOpenDrawer = useVenueStore((s) => s.setOpenDrawer);
  const setMoveDiffOverlayActive = useVenueStore((s) => s.setMoveDiffOverlayActive);
  const setPanelCollapsed = useVenueStore((s) => s.setPanelCollapsed);
  const simulateLateRsvp = useVenueStore((s) => s.simulateLateRsvp);
  const simulateHeaterOutage = useVenueStore((s) => s.simulateHeaterOutage);
  const toggleDraught = useVenueStore((s) => s.toggleDraught);
  const restoreVersion = useVenueStore((s) => s.restoreVersion);
  const resetDemo = useVenueStore((s) => s.resetDemo);

  const [mobileSolverOpen, setMobileSolverOpen] = useState(false);

  useEffect(() => {
    if (useVenueStore.getState().viewMode !== '2.5d') {
      useVenueStore.getState().setViewMode('2.5d');
    }
  }, []);

  useEffect(() => {
    if (
      selectedTableId !== null &&
      !event.tables.some((t) => t.id === selectedTableId)
    ) {
      selectTable(null);
    }
  }, [event.tables, selectedTableId, selectTable]);

  useEffect(() => {
    if (
      selectedTableId !== null &&
      typeof window !== 'undefined' &&
      window.matchMedia('(max-width: 1023px)').matches
    ) {
      setMobileSolverOpen(true);
    }
  }, [selectedTableId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (openDrawer !== 'none') {
          setOpenDrawer('none');
        } else if (mobileSolverOpen) {
          setMobileSolverOpen(false);
          if (selectedTableId !== null) {
            selectTable(null);
          }
        } else if (selectedTableId !== null) {
          selectTable(null);
        }
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    openDrawer,
    mobileSolverOpen,
    selectedTableId,
    setOpenDrawer,
    selectTable,
  ]);

  const seatedCount = useMemo(
    () => Object.keys(event.currentPlan.assignments).length,
    [event.currentPlan.assignments],
  );
  const activeTablesCount = useMemo(
    () => event.tables.filter((t) => !t.isDisabled).length,
    [event.tables],
  );
  const activeHeatersCount = useMemo(
    () => event.heaters.filter((h) => h.isActive).length,
    [event.heaters],
  );

  const totalViolations = event.currentPlan.violations.length;
  const movedCount = event.currentPlan.diff?.movedGuests.length ?? 0;
  const firstOffendingTableId =
    event.currentPlan.violations.find((v) => v.affectedTableIds.length > 0)
      ?.affectedTableIds[0] ?? null;
  const stabilityPct = event.currentPlan.score.stabilityScore.toFixed(1);
  const stabilityTooltip = `Percentage of previously seated guests whose assigned table ID stayed unchanged (rounded to 0.1%). Weighted in score by Stability / Churn Penalty: ${event.config.weights.churnResistance}%.`;

  const southDraught = useMemo(
    () =>
      event.draughtZones.find((d) => d.id === 'dz-south') ??
      event.draughtZones[0] ??
      null,
    [event.draughtZones],
  );

  const activeSnapshot = useMemo(
    () =>
      planHistory.find((snap) => snap.version === event.activeVersion) ??
      event.currentPlan,
    [planHistory, event.activeVersion, event.currentPlan],
  );
  const activeScenarioShortLabel = useMemo(
    () => formatScenarioLabel(activeSnapshot.label),
    [activeSnapshot.label],
  );
  const activeSnapshotFullLabel = stripVersionPrefix(activeSnapshot.label) || 'Seating Plan';

  const toggleDrawer = (drawer: 'conflicts' | 'diff' | 'guests' | 'print') => {
    setOpenDrawer(openDrawer === drawer ? 'none' : drawer);
  };

  const handleToggleConflicts = () => {
    if (openDrawer === 'conflicts') {
      setOpenDrawer('none');
      return;
    }
    setOpenDrawer('conflicts');
    if (totalViolations > 0 && firstOffendingTableId) {
      focusTable(firstOffendingTableId);
    }
  };

  const handleToggleMoveDiff = () => {
    const next = !moveDiffOverlayActive;
    setMoveDiffOverlayActive(next);
    if (next) {
      setOpenDrawer('diff');
    } else if (openDrawer === 'diff') {
      setOpenDrawer('none');
    }
  };

  const renderStabilityReadout = (label: string) => (
    <span
      tabIndex={0}
      role="note"
      title={stabilityTooltip}
      aria-label={`Stability ${stabilityPct}%. ${stabilityTooltip}`}
      className={cn(
        'group relative inline-flex h-7 shrink-0 cursor-help items-center gap-1 whitespace-nowrap rounded-full border border-white/75 bg-white/58 px-2 2xl:px-2.5 text-[13px] font-medium tabular-nums text-[#0F172A] shadow-[0_2px_8px_rgba(148,187,217,0.16)]',
        FOCUS_RING,
      )}
    >
      <span className="underline decoration-dotted decoration-amber-600/70 underline-offset-2">
        {label}
      </span>
      <Info aria-hidden="true" className="size-3.5 text-[#334155]" />
      <span
        role="tooltip"
        className="pointer-events-none absolute top-full right-0 z-50 mt-2 w-72 rounded-xl border border-white/80 bg-white/95 p-3 text-left font-sans text-[13px] font-normal leading-relaxed text-[#0F172A] opacity-0 shadow-[0_12px_36px_rgba(148,187,217,0.38)] backdrop-blur-[20px] transition-opacity duration-150 motion-reduce:transition-none group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
      >
        <span className="block text-[#1E293B]">{stabilityTooltip}</span>
        <span className="mt-1.5 inline-block rounded-full border border-amber-600/35 bg-amber-500/15 px-2 py-0.5 font-mono text-[13px] font-semibold text-[#92400E]">
          Churn Weight: {event.config.weights.churnResistance}%
        </span>
      </span>
    </span>
  );

  return (
    <>
      <div className="print:hidden winter-daylight-backdrop relative h-screen w-full max-w-full overflow-hidden overflow-x-hidden text-[#0F172A]">
        {/* Full-Bleed 2D / 3D Interactive Venue Backdrop */}
        <div className="absolute inset-0 z-0 h-full w-full max-w-full overflow-x-hidden">
          <VenueCanvas />
        </div>

        {/* Single Floating Top HUD Bar */}
        <header className="pointer-events-none absolute inset-x-3 top-3 z-20 max-w-full sm:inset-x-4">
          <GlassPanel className="pointer-events-auto flex min-w-0 w-full max-w-full flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 xl:flex-nowrap xl:gap-2 xl:px-3">
            {/* Left: V Logo + Wordmark + Version + Worker Mode */}
            <div className="flex min-w-0 shrink items-center gap-1.5 xl:gap-2">
              <div
                aria-hidden="true"
                className="flex size-7 shrink-0 items-center justify-center rounded-full border border-amber-600/45 bg-amber-500/18 text-[#B45309] shadow-[inset_0_1px_0_rgba(255,255,255,0.65)]"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  className="size-4"
                  aria-hidden="true"
                >
                  <path
                    d="M5.5 6.5L12 18.5L18.5 6.5"
                    stroke="currentColor"
                    strokeWidth="2.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
              <div className="flex min-w-0 items-center gap-1.5 xl:gap-2">
                <h1 className="truncate text-[13px] font-bold tracking-tight text-[#0B1A33]">
                  Vyauna Seating Management
                </h1>
              </div>
            </div>

            {/* Right: 4 KPI Stat Chips + Version Select + Snowfall + Reset + Mobile Solver Toggle */}
            <div className="order-2 flex min-w-0 items-center gap-1 xl:order-3 2xl:gap-1.5">
              <div
                role="group"
                aria-label="Seating Plan Stats"
                className="hidden shrink-0 items-center gap-1 md:flex 2xl:gap-1.5"
              >
                <span
                  className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-600/45 bg-amber-500/18 px-2 text-[13px] font-semibold tabular-nums text-[#92400E] shadow-[0_2px_8px_rgba(217,119,6,0.12)] 2xl:px-2.5"
                  title="Guests Seated"
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full bg-emerald-600 ring-2 ring-amber-400/60"
                  />
                  <Users aria-hidden="true" className="size-3.5 text-[#B45309]" />
                  {seatedCount}/{event.guests.length} Guests Seated
                </span>
                <span className="hidden h-7 shrink-0 items-center whitespace-nowrap rounded-full border border-white/80 bg-white/38 backdrop-blur-md px-2 text-[13px] font-medium tabular-nums text-[#0B1A33] shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_2px_8px_rgba(14,116,144,0.12)] xl:inline-flex 2xl:px-2.5">
                  {activeTablesCount} Tables
                </span>
                <span
                  data-testid="header-heater-count"
                  title={`${activeHeatersCount} of ${event.heaters.length} patio heaters active`}
                  className="hidden h-7 shrink-0 items-center whitespace-nowrap rounded-full border border-white/80 bg-white/38 backdrop-blur-md px-2 text-[13px] font-medium tabular-nums text-[#0B1A33] shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_2px_8px_rgba(14,116,144,0.12)] xl:inline-flex 2xl:px-2.5"
                >
                  {activeHeatersCount}/{event.heaters.length} Heaters
                </span>
                {renderStabilityReadout(`${stabilityPct}% Stability`)}
              </div>

              <div
                className="relative hidden min-w-[84px] max-w-[165px] shrink items-center gap-1.5 rounded-full border border-white/80 bg-white/38 backdrop-blur-md px-2 py-1 text-[13px] shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_2px_8px_rgba(14,116,144,0.12)] focus-within:ring-2 focus-within:ring-amber-500 sm:inline-flex 2xl:max-w-[230px] 2xl:px-2.5"
                title={activeSnapshotFullLabel}
              >
                <GitCommitHorizontal aria-hidden="true" className="size-3.5 shrink-0 text-[#B45309]" />
                <span className="pointer-events-none min-w-0 truncate whitespace-nowrap font-mono text-[13px] font-medium text-[#0F172A]">
                  {activeScenarioShortLabel}
                </span>
                <ChevronDown aria-hidden="true" className="pointer-events-none size-3.5 shrink-0 text-[#334155]" />
                <select
                  aria-label="Plan Version History"
                  title={activeSnapshotFullLabel}
                  value={event.activeVersion}
                  onChange={(e) => restoreVersion(Number(e.target.value))}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0 focus:outline-none"
                >
                  {planHistory.map((snap) => {
                    const cleanLabel = stripVersionPrefix(snap.label) || 'Seating Plan';
                    return (
                      <option
                        key={snap.version}
                        value={snap.version}
                        title={cleanLabel}
                        className="bg-white text-[#0F172A]"
                      >
                        {formatScenarioLabel(snap.label)} ({cleanLabel})
                      </option>
                    );
                  })}
                </select>
              </div>

              {onToggleSnow && (
                <button
                  type="button"
                  onClick={onToggleSnow}
                  aria-pressed={snowEnabled}
                  aria-label="Toggle winter snowfall"
                  title={snowEnabled ? 'Disable ambient snowfall' : 'Enable ambient snowfall'}
                  className={cn(
                    'inline-flex size-7 shrink-0 items-center justify-center rounded-full border backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_2px_8px_rgba(14,116,144,0.12)]',
                    'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
                    snowEnabled
                      ? 'border-sky-500/60 bg-sky-400/24 text-[#0369A1] hover:border-sky-600/70 hover:bg-sky-400/32'
                      : 'border-white/80 bg-white/38 text-[#334155] hover:border-amber-500/60 hover:bg-white/62 hover:text-[#92400E]',
                    FOCUS_RING,
                  )}
                >
                  <Snowflake aria-hidden="true" className="size-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={resetDemo}
                aria-label="Reset Demo"
                title="Reset Demo to initial 400-guest seed"
                className={cn(
                  'inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-white/80 bg-white/38 backdrop-blur-md text-[#0B1A33] shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_2px_8px_rgba(14,116,144,0.12)]',
                  'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
                  'hover:border-amber-500/60 hover:bg-white/62 hover:text-[#92400E]',
                  FOCUS_RING,
                )}
              >
                <RotateCcw aria-hidden="true" className="size-3.5" />
              </button>

              <button
                type="button"
                onClick={() => setMobileSolverOpen((prev) => !prev)}
                aria-label="Toggle Solver Control"
                aria-expanded={mobileSolverOpen}
                className={cn(
                  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-amber-600/45 bg-amber-500/18 px-2.5 text-[13px] font-semibold text-[#92400E] lg:hidden',
                  'transition-[background-color,border-color] duration-150 ease-out motion-reduce:transition-none',
                  'hover:bg-amber-500/28',
                  FOCUS_RING,
                )}
              >
                <Sliders aria-hidden="true" className="size-3.5" />
                <span>Solver</span>
              </button>
            </div>
          </GlassPanel>
        </header>

        {/* Floating Right Panel: Table Detail or Solver Control (Desktop lg+) */}
        {!panelCollapsed && (
          <aside className="pointer-events-auto hidden lg:block absolute top-[106px] xl:top-16 right-4 bottom-4 w-[316px] xl:w-[340px] z-20">
            {selectedTableId !== null ? (
              <TableDetailPanel />
            ) : (
              <SolverDashboard onCollapse={() => setPanelCollapsed(true)} />
            )}
          </aside>
        )}

        {/* Slim Frosted Edge Tab when Right Panel is Collapsed (lg+) */}
        {panelCollapsed && (
          <button
            type="button"
            onClick={() => setPanelCollapsed(false)}
            aria-label="Expand Solver Control panel"
            aria-expanded={false}
            title="Expand Solver Control panel"
            className={cn(
              'frozen-glass pointer-events-auto hidden lg:inline-flex items-center justify-center fixed top-1/2 right-0 -translate-y-1/2 z-20 h-12 w-6 rounded-l-xl border-r-0 text-[#0B1A33]',
              'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
              'hover:border-amber-500/60 hover:text-[#92400E]',
              FOCUS_RING,
            )}
          >
            <ChevronLeft aria-hidden="true" className="size-4" />
          </button>
        )}

        {/* Mobile Collapsible Solver / Table Detail Drawer (< 1024px) */}
        {mobileSolverOpen && (
          <div className="fixed inset-0 z-30 flex justify-end bg-sky-950/25 backdrop-blur-xs lg:hidden">
            <div
              className="flex-1"
              onClick={() => {
                setMobileSolverOpen(false);
                if (selectedTableId !== null) {
                  selectTable(null);
                }
              }}
              aria-hidden="true"
            />
            <div className="h-full w-full max-w-[340px] p-3">
              {selectedTableId !== null ? (
                <TableDetailPanel onClose={() => setMobileSolverOpen(false)} />
              ) : (
                <SolverDashboard onClose={() => setMobileSolverOpen(false)} />
              )}
            </div>
          </div>
        )}

        {/* Floating Error Toast (above bottom dock) */}
        {lastError && (
          <div className="pointer-events-auto absolute bottom-[150px] left-4 z-20 max-w-md">
            <GlassPanel className="border-rose-500/55 bg-rose-50/90 px-3.5 py-2 text-[13px] text-rose-900">
              <strong className="font-semibold">Notice: </strong>
              {lastError}
            </GlassPanel>
          </div>
        )}

        {/* Floating Bottom Action & Strands NL Dock */}
        <div
          className={cn(
            'pointer-events-none absolute bottom-3 left-4 right-4 z-20 max-w-full',
            panelCollapsed ? 'lg:right-4' : 'lg:right-[340px] xl:right-[364px]',
          )}
        >
          <GlassPanel className="pointer-events-auto flex min-w-0 w-full max-w-full flex-col gap-2 px-3 py-2.5">
            {/* Grouped Demo Action Chips: Simulate & Inspect */}
            <div className="flex min-w-0 w-full flex-wrap items-center gap-x-2 gap-y-1.5 xl:gap-x-2.5">
              <div
                role="group"
                aria-label="Simulate"
                className="flex min-w-0 flex-wrap items-center gap-1 2xl:gap-1.5"
              >
                <span className="text-[13px] font-semibold uppercase tracking-wider text-[#334155] select-none">
                  Simulate
                </span>

                <PillButton
                  variant="secondary"
                  size="sm"
                  disabled={isSolving}
                  onClick={() => void simulateLateRsvp()}
                  className={cn('px-2.5 2xl:px-3', BASE_ACTION_CHIP_CLASS)}
                >
                  <UserPlus className="size-3.5 text-[#B45309]" />
                  <span>{isSolving ? 'Solving…' : '+12 Late RSVP'}</span>
                </PillButton>

                <PillButton
                  variant="secondary"
                  size="sm"
                  disabled={isSolving || activeHeatersCount === 0}
                  onClick={simulateHeaterOutage}
                  title="Turn off up to 2 active heaters to simulate a gas outage"
                  className={cn('px-2.5 2xl:px-3', OUTAGE_ACTION_CHIP_CLASS)}
                >
                  <ZapOff className="size-3.5 text-rose-600" />
                  <span>Heater Outage</span>
                </PillButton>

                {southDraught && (
                  <PillButton
                    variant="secondary"
                    size="sm"
                    active={southDraught.isActive}
                    aria-pressed={southDraught.isActive}
                    onClick={() => toggleDraught(southDraught.id)}
                    title="Toggle South Gate cold draught zone"
                    className={cn(
                      'px-2.5 2xl:px-3',
                      southDraught.isActive
                        ? ACTIVE_ACTION_CHIP_CLASS
                        : BASE_ACTION_CHIP_CLASS,
                    )}
                  >
                    <Wind className="size-3.5 text-sky-700" />
                    <span>Draught: {southDraught.isActive ? 'ON' : 'OFF'}</span>
                  </PillButton>
                )}
              </div>

              <div
                aria-hidden="true"
                className="hidden h-5 w-px shrink-0 bg-slate-400/35 xl:block"
              />

              <div
                role="group"
                aria-label="Inspect"
                className="flex min-w-0 flex-wrap items-center gap-1 2xl:gap-1.5"
              >
                <span className="text-[13px] font-semibold uppercase tracking-wider text-[#334155] select-none">
                  Inspect
                </span>

                <PillButton
                  variant="secondary"
                  size="sm"
                  active={openDrawer === 'guests'}
                  aria-pressed={openDrawer === 'guests'}
                  onClick={() => toggleDrawer('guests')}
                  className={cn(
                    'px-2.5 2xl:px-3',
                    openDrawer === 'guests'
                      ? ACTIVE_ACTION_CHIP_CLASS
                      : BASE_ACTION_CHIP_CLASS,
                  )}
                >
                  <Users className="size-3.5 text-emerald-700" />
                  <span>Guests &amp; CSV</span>
                  {event.currentPlan.unseatedGuestIds.length > 0 && (
                    <span className="rounded-full bg-[#B45309] px-1.5 font-mono text-[13px] font-bold text-white">
                      {event.currentPlan.unseatedGuestIds.length}
                    </span>
                  )}
                </PillButton>

                <PillButton
                  variant="secondary"
                  size="sm"
                  active={openDrawer === 'conflicts'}
                  aria-pressed={openDrawer === 'conflicts'}
                  onClick={handleToggleConflicts}
                  className={cn(
                    'px-2.5 2xl:px-3',
                    openDrawer === 'conflicts'
                      ? ACTIVE_ACTION_CHIP_CLASS
                      : BASE_ACTION_CHIP_CLASS,
                  )}
                >
                  {totalViolations > 0 ? (
                    <AlertTriangle className="size-3.5 text-rose-600" />
                  ) : (
                    <ShieldCheck className="size-3.5 text-emerald-700" />
                  )}
                  <span>Conflicts</span>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-1.5 font-mono text-[13px] font-bold',
                      totalViolations >= 1
                        ? 'bg-rose-600 text-white'
                        : 'border border-emerald-600/35 bg-emerald-500/18 text-emerald-800',
                    )}
                  >
                    {totalViolations === 0 && <CheckCircle2 className="size-3" />}
                    {totalViolations}
                  </span>
                </PillButton>

                <PillButton
                  variant="secondary"
                  size="sm"
                  active={moveDiffOverlayActive}
                  aria-pressed={moveDiffOverlayActive}
                  onClick={handleToggleMoveDiff}
                  className={cn(
                    'px-2.5 2xl:px-3',
                    moveDiffOverlayActive
                      ? ACTIVE_ACTION_CHIP_CLASS
                      : BASE_ACTION_CHIP_CLASS,
                  )}
                >
                  <ArrowRightLeft className="size-3.5 text-[#B45309]" />
                  <span>Move Diff</span>
                  {movedCount > 0 && (
                    <span className="rounded-full bg-amber-500/20 px-1.5 font-mono text-[13px] font-semibold text-[#92400E]">
                      {movedCount}
                    </span>
                  )}
                </PillButton>

                <PillButton
                  variant="secondary"
                  size="sm"
                  onClick={() => onNavigate(`/check-in/${event.eventId}`)}
                  className={cn('px-2.5 2xl:px-3', BASE_ACTION_CHIP_CLASS)}
                >
                  <MapPin className="size-3.5 text-emerald-700" />
                  <span>Gate Usher</span>
                </PillButton>
              </div>
            </div>

            {/* Inline Strands NL Rule Bar (overlays float upward) */}
            <NlRuleBar />
          </GlassPanel>
        </div>

        {/* Slide-over Drawers (Conflicts / Diff / Guests) */}
        {(openDrawer === 'conflicts' ||
          openDrawer === 'diff' ||
          openDrawer === 'guests') && (
          <div className="fixed inset-0 z-40 flex justify-end bg-sky-950/25 backdrop-blur-xs">
            <div
              className="flex-1"
              onClick={() => setOpenDrawer('none')}
              aria-hidden="true"
            />
            <div className="frozen-glass-drawer pointer-events-auto h-full w-full max-w-xl border-l">
              {openDrawer === 'conflicts' && (
                <ConflictPanel onClose={() => setOpenDrawer('none')} />
              )}
              {openDrawer === 'diff' && <DiffDrawer onClose={() => setOpenDrawer('none')} />}
              {openDrawer === 'guests' && <GuestManager onClose={() => setOpenDrawer('none')} />}
            </div>
          </div>
        )}
      </div>

      {/* Print Drawer (rendered outside print:hidden shell so window.print() prints cleanly) */}
      {openDrawer === 'print' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-sky-950/35 p-4 backdrop-blur-sm print:static print:block print:bg-white print:p-0">
          <div className="frozen-glass-drawer pointer-events-auto h-[92vh] w-full max-w-5xl overflow-hidden rounded-2xl border print:h-auto print:max-w-none print:overflow-visible print:rounded-none print:border-none print:bg-white print:shadow-none">
            <PrintView onClose={() => setOpenDrawer('none')} />
          </div>
        </div>
      )}
    </>
  );
}
