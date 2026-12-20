import {
  SOLVER_PRESETS,
  createLateRsvpBatch,
  createWinterShaadiSeed,
  evaluatePlan,
  parseMessyGuestCsv,
  recomputeVenueThermals,
  solveMultiStart,
  tableDistance,
  type Constraint,
  type ConstraintType,
  type CsvImportResult,
  type EventState,
  type Guest,
  type Heater,
  type MoveRecord,
  type NlRuleCandidate,
  type NlRuleResponse,
  type PlanSnapshot,
  type SolveResult,
  type SolverConfig,
  type Table,
} from '@shaadi/core-solver';
import { create, type StateCreator, type StoreApi, type UseBoundStore } from 'zustand';
import {
  executeMultiStartSolve,
  type SolverWorkerRequest,
  type SolverWorkerResponse,
} from './solver.worker';

export type ViewMode = '2.5d' | '2d';
export type DrawerKind = 'none' | 'conflicts' | 'diff' | 'guests' | 'print';
export type HeatmapMode = 'off' | 'warmth' | 'draught' | 'noise';
export type MoveDiffCompareMode = 'after' | 'before';

export interface ApplyFeedback {
  movedCount: number;
  conflictCount: number;
  stabilityPct: number;
  previousVersion: number;
  label: string;
}

export interface StagedNlRule {
  id: string;
  label: string;
  proposedConstraint?: Omit<Constraint, 'id'>;
  proposedTableLock?: {
    tableId: string;
    tableLabel: string;
    action: 'freeze' | 'unfreeze';
  };
}

export interface ActiveMoveAnimation {
  moves: MoveRecord[];
  startedAt: number;
  durationMs: number;
}

export interface LastHeaterOutage {
  heaterId: string;
  x: number;
  y: number;
  at: number;
}

export interface VenueStoreState {
  event: EventState;
  planHistory: PlanSnapshot[];
  checkedInGuestIds: string[];
  viewMode: ViewMode;
  selectedTableId: string | null;
  selectedGuestId: string | null;
  highlightedTableId: string | null;
  isSolving: boolean;
  lastError: string | null;
  activeMoveAnimation: ActiveMoveAnimation | null;
  lastHeaterOutage: LastHeaterOutage | null;
  openDrawer: DrawerKind;
  nlResponse: NlRuleResponse | null;
  nlLoading: boolean;
  apiMode: 'aws' | 'local';
  heatmapMode: HeatmapMode;
  moveDiffOverlayActive: boolean;
  moveDiffCompareMode: MoveDiffCompareMode;
  cameraFocusRequest: { tableId: string; nonce: number } | null;
  panelCollapsed: boolean;
  legendOpen: boolean;
  lastAppliedConfig: SolverConfig;
  isDirty: boolean;
  lastApplyFeedback: ApplyFeedback | null;
  stagedNlRules: StagedNlRule[];

  setViewMode: (mode: ViewMode) => void;
  selectTable: (tableId: string | null) => void;
  selectGuest: (guestId: string | null) => void;
  setOpenDrawer: (drawer: DrawerKind) => void;
  setHeatmapMode: (mode: HeatmapMode) => void;
  toggleMoveDiffOverlay: () => void;
  setMoveDiffOverlayActive: (active: boolean) => void;
  setMoveDiffCompareMode: (mode: MoveDiffCompareMode) => void;
  focusTable: (tableId: string) => void;
  setPanelCollapsed: (collapsed: boolean) => void;
  setLegendOpen: (open: boolean) => void;
  resetToActivePreset: () => void;
  dismissApplyFeedback: () => void;
  undoLastApply: () => void;
  removeStagedNlRule: (id: string) => void;
  confirmStagedNlRules: (andSolve?: boolean) => void;
  applyPreset: (preset: Exclude<SolverConfig['preset'], 'custom'>) => void;
  updateConfig: (patch: Partial<SolverConfig>) => void;
  updateWeights: (patch: Partial<SolverConfig['weights']>) => void;
  runSolve: (label?: string, modeOverride?: SolverConfig['mode']) => Promise<void>;
  toggleHeater: (heaterId: string) => void;
  simulateHeaterOutage: () => void;
  addHeaterNearColdest: () => void;
  toggleDraught: (draughtId: string) => void;
  moveGuestManual: (guestId: string, targetTableId: string | null) => void;
  toggleGuestLock: (guestId: string) => void;
  toggleTableFreeze: (tableId: string) => void;
  toggleGuestCheckIn: (guestId: string) => void;
  simulateLateRsvp: () => Promise<void>;
  importCsvGuests: (csvText: string) => CsvImportResult;
  addGuest: (guest: Omit<Guest, 'id'>) => void;
  addConstraint: (c: Omit<Constraint, 'id'>) => void;
  removeConstraint: (id: string) => void;
  submitNlRule: (prompt: string) => Promise<void>;
  resolveNlDisambiguation: (term: string, guestId: string) => Promise<void>;
  applyProposedNlRule: () => void;
  clearNlResponse: () => void;
  restoreVersion: (version: number) => void;
  resetDemo: () => void;
}

const RAW_API_URL = (
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_URL ?? ''
)
  .trim()
  .replace(/\/+$/, '');

// Internal NL session tracking (not part of external store contract)
let lastNlPrompt = '';
let nlResolvedSelections: Record<string, string> = {};

// Web Worker bridge with inline fallback
let workerInstance: Worker | null = null;
let workerJobId = 1;
const pendingWorkerJobs = new Map<
  number,
  { resolve: (res: SolveResult) => void; reject: (err: Error) => void }
>();

function getSolverWorker(): Worker | null {
  if (typeof Worker === 'undefined') {
    return null;
  }
  if (workerInstance) {
    return workerInstance;
  }
  try {
    const worker = new Worker(new URL('./solver.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (ev: MessageEvent<SolverWorkerResponse>) => {
      const { id, result, error } = ev.data;
      const job = pendingWorkerJobs.get(id);
      if (!job) return;
      pendingWorkerJobs.delete(id);
      if (error || !result) {
        job.reject(new Error(error ?? 'Empty solver worker result'));
      } else {
        job.resolve(result);
      }
    };
    worker.onerror = (ev) => {
      const message = ev.message || 'Solver Web Worker crashed';
      for (const [id, job] of pendingWorkerJobs.entries()) {
        pendingWorkerJobs.delete(id);
        job.reject(new Error(message));
      }
      workerInstance = null;
    };
    workerInstance = worker;
    return worker;
  } catch {
    return null;
  }
}

async function runSolveInWorker(
  state: EventState,
  modeOverride?: SolverConfig['mode'],
): Promise<SolveResult> {
  const worker = getSolverWorker();
  if (!worker) {
    return executeMultiStartSolve(state, modeOverride);
  }
  const id = workerJobId++;
  return new Promise<SolveResult>((resolve, reject) => {
    pendingWorkerJobs.set(id, { resolve, reject });
    const req: SolverWorkerRequest = { id, state, modeOverride };
    try {
      worker.postMessage(req);
    } catch {
      pendingWorkerJobs.delete(id);
      resolve(executeMultiStartSolve(state, modeOverride));
    }
  });
}

function buildInitialState(): { event: EventState; planHistory: PlanSnapshot[] } {
  const seed = createWinterShaadiSeed(42);
  const initState: EventState = {
    ...seed,
    config: {
      ...seed.config,
      timeBudgetMs: 420,
      parallelWorkers: 2,
    },
  };

  const initialSolve = solveMultiStart(initState, {
    workers: 2,
    seeds: [101, 202],
  });

  const v1: PlanSnapshot = {
    version: 1,
    timestamp: new Date().toISOString(),
    label: 'Initial 400-Guest Optimal',
    assignments: initialSolve.assignments,
    unseatedGuestIds: initialSolve.unseatedGuestIds,
    score: initialSolve.score,
    violations: initialSolve.violations,
    diff: initialSolve.diff,
    meta: initialSolve.meta,
  };

  const event: EventState = {
    ...seed,
    activeVersion: 1,
    currentPlan: v1,
  };

  return {
    event,
    planHistory: [v1],
  };
}

function reEvaluateEvent(
  event: EventState,
  assignmentsOverride?: Record<string, string>,
  previousAssignmentsOverride?: Record<string, string>,
): EventState {
  const tables = recomputeVenueThermals(
    event.tables,
    event.heaters,
    event.draughtZones,
    event.djZone,
  );
  const assignments = assignmentsOverride ?? event.currentPlan.assignments;
  const unseatedGuestIds = event.guests
    .filter((g) => !assignments[g.id])
    .map((g) => g.id);

  const nextBase: EventState = {
    ...event,
    tables,
  };

  const { score, violations } = evaluatePlan(
    nextBase,
    assignments,
    previousAssignmentsOverride ?? event.currentPlan.assignments,
  );

  return {
    ...nextBase,
    currentPlan: {
      ...event.currentPlan,
      assignments,
      unseatedGuestIds,
      score,
      violations,
    },
  };
}

// ============================================================================
// Deterministic Browser NL Rule Parser (mirrors backend/src/handlers/nlRules.ts)
// ============================================================================

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/['"`.,!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePhonetic(value: string): string {
  return normalizeText(value)
    .replace(/aa/g, 'a')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/ph/g, 'f')
    .replace(/([a-z])\1+/g, '$1');
}

function tokenize(value: string): string[] {
  const norm = normalizeText(value);
  return norm ? norm.split(' ') : [];
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j] ?? 0;
  }
  return prev[b.length] ?? Math.max(a.length, b.length);
}

function toNlCandidate(guest: Guest): NlRuleCandidate {
  return {
    guestId: guest.id,
    name: guest.name,
    familyId: guest.familyId,
    side: guest.side,
    ...(guest.aliases && guest.aliases.length > 0 ? { aliases: [...guest.aliases] } : {}),
  };
}

function searchGuestsLocally(
  guests: readonly Guest[],
  rawQuery: string,
  limit = 10,
): NlRuleCandidate[] {
  const query = normalizeText(rawQuery);
  if (!query) return [];
  const queryPhonetic = normalizePhonetic(rawQuery);
  const queryTokens = tokenize(rawQuery);

  const scored: Array<{ guest: Guest; tier: 1 | 2 | 3 | 4; score: number }> = [];

  for (const guest of guests) {
    const nameNorm = normalizeText(guest.name);
    const aliasesNorm = (guest.aliases ?? []).map((a) => normalizeText(a)).filter(Boolean);
    const familyNorm = normalizeText(guest.familyId);
    const idNorm = normalizeText(guest.id);

    if (idNorm === query) {
      scored.push({ guest, tier: 1, score: 1100 });
      continue;
    }
    if (nameNorm === query) {
      scored.push({ guest, tier: 1, score: 1000 });
      continue;
    }
    if (aliasesNorm.some((a) => a === query)) {
      scored.push({ guest, tier: 1, score: 950 });
      continue;
    }
    if (familyNorm === query) {
      scored.push({ guest, tier: 1, score: 900 });
      continue;
    }
    if (
      normalizePhonetic(guest.name) === queryPhonetic ||
      aliasesNorm.some((a) => normalizePhonetic(a) === queryPhonetic)
    ) {
      scored.push({ guest, tier: 1, score: 880 });
      continue;
    }

    const nameTokens = tokenize(guest.name);
    const aliasTokenSets = aliasesNorm.map((a) => tokenize(a));
    const familyTokens = familyNorm.split(/[-_\s]+/).filter(Boolean);
    const allTokensMatchIn = (targets: string[]): boolean =>
      queryTokens.length > 0 &&
      queryTokens.every((qt) => {
        const qtPhon = normalizePhonetic(qt);
        return targets.some((tt) => tt === qt || normalizePhonetic(tt) === qtPhon);
      });

    if (allTokensMatchIn(nameTokens)) {
      scored.push({ guest, tier: 2, score: 750 });
      continue;
    }
    if (aliasTokenSets.some((tokens) => allTokensMatchIn(tokens))) {
      scored.push({ guest, tier: 2, score: 720 });
      continue;
    }
    if (allTokensMatchIn(familyTokens)) {
      scored.push({ guest, tier: 2, score: 650 });
      continue;
    }

    if (query.length >= 3) {
      if (nameNorm.includes(query)) {
        scored.push({ guest, tier: 3, score: 520 });
        continue;
      }
      if (aliasesNorm.some((a) => a.includes(query))) {
        scored.push({ guest, tier: 3, score: 500 });
        continue;
      }
      if (familyNorm.includes(query)) {
        scored.push({ guest, tier: 3, score: 450 });
        continue;
      }
    }

    const candidatesToCompare = [nameNorm, ...aliasesNorm, ...nameTokens];
    let bestSim = 0;
    for (const cand of candidatesToCompare) {
      const maxLen = Math.max(cand.length, query.length);
      if (maxLen === 0) continue;
      const sim = 1 - levenshtein(cand, query) / maxLen;
      if (sim > bestSim) bestSim = sim;

      const phonCand = normalizePhonetic(cand);
      const phonMax = Math.max(phonCand.length, queryPhonetic.length);
      if (phonMax > 0) {
        const phonSim = 1 - levenshtein(phonCand, queryPhonetic) / phonMax;
        if (phonSim > bestSim) bestSim = phonSim;
      }
    }
    if (bestSim >= 0.72) {
      scored.push({ guest, tier: 4, score: Math.round(bestSim * 400) });
    }
  }

  if (scored.length === 0) return [];

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (b.score !== a.score) return b.score - a.score;
    return a.guest.id.localeCompare(b.guest.id);
  });

  const bestTier = scored[0]!.tier;
  const bestScore = scored[0]!.score;
  const filtered = scored.filter((item) => {
    if (item.tier !== bestTier) return false;
    return bestTier === 4 ? bestScore - item.score <= 35 : bestScore - item.score <= 150;
  });

  return filtered.slice(0, Math.max(1, limit)).map((item) => toNlCandidate(item.guest));
}

function resolveTableRef(tables: readonly Table[], ref: string): Table | undefined {
  const lower = ref.trim().toLowerCase();
  if (!lower) return undefined;
  const exact = tables.find(
    (t) => t.id.toLowerCase() === lower || t.label.toLowerCase() === lower,
  );
  if (exact) return exact;
  const numMatch = lower.match(/(?:table[-\s]*|t[-\s]*)?(\d+)$/);
  if (numMatch?.[1]) {
    const num = Number.parseInt(numMatch[1], 10);
    if (Number.isFinite(num) && num > 0) {
      const padded = String(num).padStart(2, '0');
      return tables.find(
        (t) =>
          t.label.toLowerCase() === `t-${padded}` ||
          t.label.toLowerCase() === `t-${num}` ||
          t.id.toLowerCase() === `table-${padded}` ||
          t.id.toLowerCase() === `table-${num}`,
      );
    }
  }
  return undefined;
}

function cleanTerm(raw: string): string {
  return raw
    .replace(/^(?:both\s+|either\s+|guests?\s+|mr\.?\s+|mrs\.?\s+|ms\.?\s+)/i, '')
    .replace(/\s+(?:please|thanks|thank you|at all costs|right now|immediately)$/i, '')
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/[.,!?]+$/g, '')
    .trim();
}

function parseNlRuleLocally(
  prompt: string,
  eventState: EventState,
  resolvedSelections?: Record<string, string>,
): NlRuleResponse {
  let working = prompt.trim();
  if (!working) {
    return {
      status: 'unrecognized',
      message: 'Please enter a seating rule (e.g. "Keep Rajesh Sharma away from Vikram Verma").',
      fallbackUsed: true,
    };
  }

  let reason: string | undefined;
  const reasonMatch = working.match(/\s+(?:because|due to|since)\s+(.+)$/i);
  if (reasonMatch?.[1]) {
    reason = reasonMatch[1].replace(/[.,!?]+$/, '').trim();
    working = working.slice(0, reasonMatch.index).trim();
  }

  working = working
    .replace(/^(?:please\s+|can you\s+|could you\s+|make sure\s+(?:to\s+)?|i want to\s+)/i, '')
    .replace(/[.,!?]+$/, '')
    .trim();

  // 1. Table freeze / unfreeze
  const tableMatch = working.match(
    /^(unfreeze|unlock|thaw|freeze|lock|pin)\s+(?:table\s+)?(t-?\d+|table-?\d+|\d+)(?:\s+table)?$/i,
  );
  if (tableMatch?.[1] && tableMatch[2]) {
    const verb = tableMatch[1].toLowerCase();
    const action: 'freeze' | 'unfreeze' =
      verb === 'unfreeze' || verb === 'unlock' || verb === 'thaw' ? 'unfreeze' : 'freeze';
    const table = resolveTableRef(eventState.tables, tableMatch[2]);
    if (!table) {
      return {
        status: 'unrecognized',
        message: `Table "${tableMatch[2]}" was not found in "${eventState.title}".`,
        fallbackUsed: true,
      };
    }
    return {
      status: 'proposed',
      message: `Propose ${action} on table ${table.label}.`,
      proposedTableLock: {
        tableId: table.id,
        tableLabel: table.label,
        action,
      },
      fallbackUsed: true,
    };
  }

  let minTableDistance: number | undefined;
  const distMatch = working.match(
    /\s+(?:by\s+(?:at\s+least\s+)?)?(\d+(?:\.\d+)?)\s+(?:tables?|units?|grid\s+units?)(?:\s+away)?$/i,
  );
  if (distMatch?.[1]) {
    const parsedDist = Number.parseFloat(distMatch[1]);
    if (Number.isFinite(parsedDist) && parsedDist > 0) minTableDistance = parsedDist;
    working = working.slice(0, distMatch.index).trim();
  }

  let constraintType: ConstraintType | null = null;
  let termA = '';
  let termB = '';

  const caregiverPatterns: RegExp[] = [
    /^(?:pair|bind|assign)\s+caregiver\s+(.+?)\s+(?:with|to|for|and)\s+(.+)$/i,
    /^(.+?)\s+(?:is|as)\s+(?:the\s+)?caregiver\s+(?:for|of|to)\s+(.+)$/i,
  ];
  for (const re of caregiverPatterns) {
    const m = working.match(re);
    if (m?.[1] && m[2]) {
      constraintType = 'caregiver_pair';
      termA = cleanTerm(m[1]);
      termB = cleanTerm(m[2]);
      break;
    }
  }

  if (!constraintType) {
    const keepApartPatterns: RegExp[] = [
      /^(?:keep|seat|sit|place|put)\s+(.+?)\s+(?:far\s+)?away\s+from\s+(.+)$/i,
      /^(?:separate|keep\s+apart)\s+(.+?)\s+(?:from|and)\s+(.+)$/i,
      /^(?:keep|seat|sit|place|put)\s+(.+?)\s+and\s+(.+?)\s+(?:apart|separate|separated|far\s+apart)$/i,
      /^(?:don'?t|do\s+not|never)\s+(?:seat|sit|place|put)\s+(.+?)\s+(?:with|near|next\s+to|beside|by)\s+(.+)$/i,
      /^keep\s+(.+?)\s+(?:out\s+of|away\s+from)\s+(.+)$/i,
      /^(.+?)\s+(?:away\s+from|apart\s+from)\s+(.+)$/i,
    ];
    for (const re of keepApartPatterns) {
      const m = working.match(re);
      if (m?.[1] && m[2]) {
        constraintType = 'keep_apart';
        termA = cleanTerm(m[1]);
        termB = cleanTerm(m[2]);
        break;
      }
    }
  }

  if (!constraintType) {
    const togetherPatterns: RegExp[] = [
      /^(?:seat|sit|place|put|pair|group)\s+(.+?)\s+(?:together\s+with|next\s+to|beside|with)\s+(.+)$/i,
      /^(?:seat|sit|place|put|keep|group|pair)\s+(.+?)\s+and\s+(.+?)\s+together$/i,
      /^(.+?)\s+(?:must|should)\s+sit\s+(?:together\s+with|next\s+to|with)\s+(.+)$/i,
      /^(.+?)\s+and\s+(.+?)\s+(?:must|should)\s+sit\s+together$/i,
    ];
    for (const re of togetherPatterns) {
      const m = working.match(re);
      if (m?.[1] && m[2]) {
        constraintType = 'must_sit_together';
        termA = cleanTerm(m[1]);
        termB = cleanTerm(m[2]);
        break;
      }
    }
  }

  if (!constraintType || !termA || !termB) {
    return {
      status: 'unrecognized',
      message:
        'Could not parse rule. Try "Keep Rajesh Sharma away from Vikram Verma", "Seat Dadi with Aarav", or "Freeze Table T-01".',
      fallbackUsed: true,
    };
  }

  const resolveGuestTerm = (
    term: string,
  ):
    | { kind: 'resolved'; guest: Guest }
    | { kind: 'ambiguous'; matches: NlRuleCandidate[] }
    | { kind: 'missing'; message: string } => {
    if (resolvedSelections) {
      const targetNorm = normalizeText(term);
      const selectedId =
        resolvedSelections[term] ??
        Object.entries(resolvedSelections).find(([k]) => normalizeText(k) === targetNorm)?.[1];
      if (selectedId) {
        const g = eventState.guests.find((item) => item.id === selectedId);
        if (g) return { kind: 'resolved', guest: g };
      }
    }

    const matches = searchGuestsLocally(eventState.guests, term, 10);
    if (matches.length === 0) {
      return { kind: 'missing', message: `No guest matched "${term}" in "${eventState.title}".` };
    }
    if (matches.length === 1) {
      const guest = eventState.guests.find((g) => g.id === matches[0]!.guestId);
      if (guest) return { kind: 'resolved', guest };
    }
    return { kind: 'ambiguous', matches };
  };

  const resA = resolveGuestTerm(termA);
  const resB = resolveGuestTerm(termB);

  if (resA.kind === 'missing') {
    return { status: 'unrecognized', message: resA.message, fallbackUsed: true };
  }
  if (resB.kind === 'missing') {
    return { status: 'unrecognized', message: resB.message, fallbackUsed: true };
  }

  const ambiguous: Array<{ term: string; matches: NlRuleCandidate[] }> = [];
  if (resA.kind === 'ambiguous') ambiguous.push({ term: termA, matches: resA.matches });
  if (resB.kind === 'ambiguous') ambiguous.push({ term: termB, matches: resB.matches });

  if (ambiguous.length > 0) {
    return {
      status: 'disambiguation_needed',
      message: `Multiple guests match ${ambiguous.map((c) => `"${c.term}"`).join(' and ')}. Choose the exact guest below.`,
      candidates: ambiguous,
      fallbackUsed: true,
    };
  }

  if (resA.kind === 'resolved' && resB.kind === 'resolved') {
    if (resA.guest.id === resB.guest.id) {
      return {
        status: 'error',
        message: `Cannot create "${constraintType}" rule between ${resA.guest.name} and themselves.`,
        fallbackUsed: true,
      };
    }

    return {
      status: 'proposed',
      message: `Propose ${constraintType.replace(/_/g, ' ')} between ${resA.guest.name} and ${resB.guest.name}.`,
      proposedConstraint: {
        type: constraintType,
        guestAId: resA.guest.id,
        guestBId: resB.guest.id,
        ...(constraintType === 'keep_apart'
          ? { minTableDistance: minTableDistance ?? 2.0 }
          : {}),
        reason: reason ?? prompt.trim(),
      },
      fallbackUsed: true,
    };
  }

  return {
    status: 'unrecognized',
    message: 'Could not interpret the requested rule.',
    fallbackUsed: true,
  };
}

const LIVE_STORAGE_KEY = 'shaadi-seating-live-state-v1';
const PANEL_COLLAPSED_STORAGE_KEY = 'shaadi-panel-collapsed';
const LEGEND_OPEN_STORAGE_KEY = 'shaadi-legend-open';

function cloneSolverConfig(config: SolverConfig): SolverConfig {
  return {
    ...config,
    weights: { ...config.weights },
  };
}

function loadBooleanPreference(key: string, defaultValue: boolean): boolean {
  if (!canUseLocalStorage()) return defaultValue;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return defaultValue;
  } catch {
    return defaultValue;
  }
}

function persistBooleanPreference(key: string, value: boolean): void {
  if (!canUseLocalStorage()) return;
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Ignore storage quota or security restrictions cleanly
  }
}

function formatStagedNlRuleLabel(
  response: NlRuleResponse,
  guests: readonly Guest[],
): string {
  if (response.proposedTableLock) {
    const { action, tableLabel } = response.proposedTableLock;
    return `${action === 'freeze' ? 'Freeze' : 'Unfreeze'}: ${tableLabel}`;
  }
  const c = response.proposedConstraint;
  if (!c) return response.message;
  const nameA = guests.find((g) => g.id === c.guestAId)?.name ?? c.guestAId;
  const nameB = guests.find((g) => g.id === c.guestBId)?.name ?? c.guestBId;
  if (c.type === 'keep_apart') return `Keep apart: ${nameA} ↔ ${nameB}`;
  if (c.type === 'must_sit_together') return `Sit together: ${nameA} ↔ ${nameB}`;
  return `Caregiver: ${nameA} ↔ ${nameB}`;
}

function createStagedRuleFromResponse(
  response: NlRuleResponse,
  guests: readonly Guest[],
): StagedNlRule | null {
  if (response.status !== 'proposed') return null;
  if (!response.proposedConstraint && !response.proposedTableLock) return null;
  return {
    id: `staged-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    label: formatStagedNlRuleLabel(response, guests),
    ...(response.proposedConstraint ? { proposedConstraint: response.proposedConstraint } : {}),
    ...(response.proposedTableLock ? { proposedTableLock: response.proposedTableLock } : {}),
  };
}

function isSameStagedRule(a: StagedNlRule, b: StagedNlRule): boolean {
  if (a.proposedTableLock && b.proposedTableLock) {
    return (
      a.proposedTableLock.tableId === b.proposedTableLock.tableId &&
      a.proposedTableLock.action === b.proposedTableLock.action
    );
  }
  if (a.proposedConstraint && b.proposedConstraint) {
    const ca = a.proposedConstraint;
    const cb = b.proposedConstraint;
    if (ca.type !== cb.type) return false;
    return (
      (ca.guestAId === cb.guestAId && ca.guestBId === cb.guestBId) ||
      (ca.guestAId === cb.guestBId && ca.guestBId === cb.guestAId)
    );
  }
  return false;
}

function matchesNlResponse(rule: StagedNlRule, resp: NlRuleResponse): boolean {
  if (rule.proposedTableLock && resp.proposedTableLock) {
    return (
      rule.proposedTableLock.tableId === resp.proposedTableLock.tableId &&
      rule.proposedTableLock.action === resp.proposedTableLock.action
    );
  }
  if (rule.proposedConstraint && resp.proposedConstraint) {
    const ca = rule.proposedConstraint;
    const cb = resp.proposedConstraint;
    return (
      ca.type === cb.type &&
      ca.guestAId === cb.guestAId &&
      ca.guestBId === cb.guestBId
    );
  }
  return false;
}

interface PersistedLiveState {
  event: EventState;
  planHistory: PlanSnapshot[];
  checkedInGuestIds: string[];
}

function canUseLocalStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function parsePersistedLiveState(raw: string | null): PersistedLiveState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedLiveState> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const ev = parsed.event as Partial<EventState> | undefined;
    if (
      !ev ||
      typeof ev !== 'object' ||
      typeof ev.eventId !== 'string' ||
      typeof ev.activeVersion !== 'number' ||
      !Array.isArray(ev.guests) ||
      !Array.isArray(ev.tables) ||
      !Array.isArray(ev.heaters) ||
      !Array.isArray(ev.draughtZones) ||
      !ev.currentPlan ||
      typeof ev.currentPlan !== 'object' ||
      !ev.currentPlan.assignments ||
      typeof ev.currentPlan.assignments !== 'object'
    ) {
      return null;
    }
    if (!Array.isArray(parsed.planHistory) || parsed.planHistory.length === 0) {
      return null;
    }
    const checkedInGuestIds = Array.isArray(parsed.checkedInGuestIds)
      ? parsed.checkedInGuestIds.filter((id): id is string => typeof id === 'string')
      : [];

    return {
      event: parsed.event as EventState,
      planHistory: parsed.planHistory,
      checkedInGuestIds,
    };
  } catch {
    return null;
  }
}

function loadPersistedLiveState(): PersistedLiveState | null {
  if (!canUseLocalStorage()) return null;
  try {
    return parsePersistedLiveState(window.localStorage.getItem(LIVE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function persistLiveState(
  event: EventState,
  planHistory: PlanSnapshot[],
  checkedInGuestIds: string[],
): void {
  if (!canUseLocalStorage()) return;
  try {
    const payload: PersistedLiveState = { event, planHistory, checkedInGuestIds };
    window.localStorage.setItem(LIVE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or security restrictions cleanly
  }
}

function clearPersistedLiveState(): void {
  if (!canUseLocalStorage()) return;
  try {
    window.localStorage.removeItem(LIVE_STORAGE_KEY);
  } catch {
    // Ignore storage errors cleanly
  }
}

let moveAnimTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleMoveAnimationClear(
  startedAt: number,
  durationMs: number,
  set: (partial: Partial<VenueStoreState>) => void,
  get: () => VenueStoreState,
): void {
  if (moveAnimTimer) clearTimeout(moveAnimTimer);
  moveAnimTimer = setTimeout(() => {
    const cur = get().activeMoveAnimation;
    if (cur && cur.startedAt === startedAt) {
      set({ activeMoveAnimation: null });
    }
  }, durationMs + 150);
}

interface InitialVenueSlice {
  event: EventState;
  planHistory: PlanSnapshot[];
  checkedInGuestIds: string[];
}

function resolveInitialVenueSlice(): InitialVenueSlice {
  const hydrated = loadPersistedLiveState();
  if (hydrated) {
    return {
      event: hydrated.event,
      planHistory: hydrated.planHistory,
      checkedInGuestIds: hydrated.checkedInGuestIds,
    };
  }
  return {
    ...buildInitialState(),
    checkedInGuestIds: [] as string[],
  };
}

function buildVenueStateCreator(initial: InitialVenueSlice): StateCreator<VenueStoreState> {
  return (set, get) => ({
  event: initial.event,
  planHistory: initial.planHistory,
  checkedInGuestIds: initial.checkedInGuestIds,
  viewMode: '2.5d',
  selectedTableId: null,
  selectedGuestId: null,
  highlightedTableId: null,
  isSolving: false,
  lastError: null,
  activeMoveAnimation: null,
  lastHeaterOutage: null,
  openDrawer: 'none',
  nlResponse: null,
  nlLoading: false,
  apiMode: RAW_API_URL ? 'aws' : 'local',
  heatmapMode: 'off',
  moveDiffOverlayActive: false,
  moveDiffCompareMode: 'after',
  cameraFocusRequest: null,
  panelCollapsed: loadBooleanPreference(PANEL_COLLAPSED_STORAGE_KEY, false),
  legendOpen: loadBooleanPreference(LEGEND_OPEN_STORAGE_KEY, true),
  lastAppliedConfig: cloneSolverConfig(initial.event.config),
  isDirty: false,
  lastApplyFeedback: null,
  stagedNlRules: [],

  setViewMode: (mode) => set({ viewMode: mode }),

  selectTable: (tableId) => {
    if (tableId === null) {
      set({ selectedTableId: null, highlightedTableId: null });
      return;
    }
    const tables = get().event.tables;
    const matched = tables.find(
      (t) => t.id === tableId || t.label.toLowerCase() === tableId.toLowerCase(),
    );
    set({
      selectedTableId: matched ? matched.id : null,
      highlightedTableId: matched ? matched.id : null,
    });
  },

  selectGuest: (guestId) => {
    const state = get();
    const assignedTableId = guestId
      ? (state.event.currentPlan.assignments[guestId] ?? null)
      : null;
    const validTableId = assignedTableId
      ? (state.event.tables.find((t) => t.id === assignedTableId)?.id ?? null)
      : null;
    set({
      selectedGuestId: guestId,
      highlightedTableId: validTableId,
      ...(validTableId ? { selectedTableId: validTableId } : {}),
    });
  },

  setOpenDrawer: (drawer) => set({ openDrawer: drawer }),

  setHeatmapMode: (mode) => set({ heatmapMode: mode }),

  toggleMoveDiffOverlay: () =>
    set((state) => ({ moveDiffOverlayActive: !state.moveDiffOverlayActive })),

  setMoveDiffOverlayActive: (active) => set({ moveDiffOverlayActive: active }),

  setMoveDiffCompareMode: (mode) => set({ moveDiffCompareMode: mode }),

  focusTable: (tableId) => {
    const matched = get().event.tables.find(
      (t) => t.id === tableId || t.label.toLowerCase() === tableId.toLowerCase(),
    );
    if (!matched) {
      set({ selectedTableId: null, highlightedTableId: null });
      return;
    }
    const prevNonce = get().cameraFocusRequest?.nonce ?? 0;
    const now = Date.now();
    set({
      selectedTableId: matched.id,
      highlightedTableId: matched.id,
      cameraFocusRequest: {
        tableId: matched.id,
        nonce: now > prevNonce ? now : prevNonce + 1,
      },
    });
  },

  setPanelCollapsed: (collapsed) => {
    persistBooleanPreference(PANEL_COLLAPSED_STORAGE_KEY, collapsed);
    set({ panelCollapsed: collapsed });
  },

  setLegendOpen: (open) => {
    persistBooleanPreference(LEGEND_OPEN_STORAGE_KEY, open);
    set({ legendOpen: open });
  },

  resetToActivePreset: () => {
    set((state) => {
      const targetPreset =
        state.event.config.preset === 'custom'
          ? 'winter_comfort'
          : state.event.config.preset;
      const presetConfig = SOLVER_PRESETS[targetPreset];
      const nextConfig: SolverConfig = {
        ...state.event.config,
        ...presetConfig,
        preset: targetPreset,
        weights: {
          ...state.event.config.weights,
          ...(presetConfig.weights ?? {}),
        },
      };
      const updated = reEvaluateEvent({ ...state.event, config: nextConfig });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return {
        event: updated,
        isDirty: false,
      };
    });
  },

  dismissApplyFeedback: () => set({ lastApplyFeedback: null }),

  undoLastApply: () => {
    const feedback = get().lastApplyFeedback;
    if (!feedback) return;
    get().restoreVersion(feedback.previousVersion);
    set({ lastApplyFeedback: null });
  },

  removeStagedNlRule: (id) =>
    set((state) => ({
      stagedNlRules: state.stagedNlRules.filter((r) => r.id !== id),
    })),

  confirmStagedNlRules: (andSolve) => {
    const state = get();
    if (state.stagedNlRules.length === 0) return;

    set((prev) => {
      const nextConstraints = [...prev.event.constraints];
      let nextTables = [...prev.event.tables];
      let highlightedTableId = prev.highlightedTableId;
      let seq = nextConstraints.length + 1;

      for (const rule of prev.stagedNlRules) {
        if (rule.proposedConstraint) {
          const id = `const-${Date.now().toString(36)}-${seq++}`;
          nextConstraints.push({ ...rule.proposedConstraint, id });
        } else if (rule.proposedTableLock) {
          const { tableId, action } = rule.proposedTableLock;
          const shouldFreeze = action === 'freeze';
          nextTables = nextTables.map((t) =>
            t.id === tableId ? { ...t, isFrozen: shouldFreeze } : t,
          );
          highlightedTableId = tableId;
        }
      }

      const updated = reEvaluateEvent({
        ...prev.event,
        constraints: nextConstraints,
        tables: nextTables,
      });
      persistLiveState(updated, prev.planHistory, prev.checkedInGuestIds);
      return {
        event: updated,
        stagedNlRules: [],
        nlResponse: null,
        isDirty: true,
        highlightedTableId,
      };
    });

    lastNlPrompt = '';
    nlResolvedSelections = {};

    if (andSolve) {
      void get().runSolve('Apply NL Rules', 'incremental_repair');
    }
  },

  applyPreset: (preset) => {
    const presetConfig = SOLVER_PRESETS[preset];
    set((state) => {
      const nextConfig: SolverConfig = {
        ...state.event.config,
        ...presetConfig,
        preset,
        weights: {
          ...state.event.config.weights,
          ...(presetConfig.weights ?? {}),
        },
      };
      const updated = reEvaluateEvent({ ...state.event, config: nextConfig });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });
  },

  updateConfig: (patch) => {
    set((state) => {
      const nextConfig: SolverConfig = {
        ...state.event.config,
        ...patch,
        preset: patch.preset ?? 'custom',
        weights: patch.weights
          ? { ...state.event.config.weights, ...patch.weights }
          : state.event.config.weights,
      };
      const updated = reEvaluateEvent({ ...state.event, config: nextConfig });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });
  },

  updateWeights: (patch) => {
    set((state) => {
      const nextConfig: SolverConfig = {
        ...state.event.config,
        preset: 'custom',
        weights: {
          ...state.event.config.weights,
          ...patch,
        },
      };
      const updated = reEvaluateEvent({ ...state.event, config: nextConfig });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });
  },

  runSolve: async (label, modeOverride) => {
    const snapshotAtStart = get();
    const solveConfig: SolverConfig = modeOverride
      ? { ...snapshotAtStart.event.config, mode: modeOverride }
      : snapshotAtStart.event.config;

    const eventForSolve: EventState = {
      ...snapshotAtStart.event,
      config: solveConfig,
    };

    set({ isSolving: true, lastError: null });

    // 1. AWS API Gateway / Step Functions path when VITE_API_URL is configured
    if (RAW_API_URL) {
      try {
        const eventPath = `${RAW_API_URL}/events/${encodeURIComponent(eventForSolve.eventId)}`;
        // Ensure DynamoDB is seeded and fetch the authoritative activeVersion before PUT
        let expectedRemoteVersion: number | undefined;
        let stateToSync = eventForSolve;
        const getRes = await fetch(eventPath, { method: 'GET' });
        if (getRes.ok) {
          const remoteEvent = (await getRes.json()) as EventState;
          if (typeof remoteEvent.activeVersion === 'number') {
            expectedRemoteVersion = remoteEvent.activeVersion;
            stateToSync = {
              ...eventForSolve,
              activeVersion: remoteEvent.activeVersion,
            };
          }
        }

        // Sync local changes (heaters, guests, constraints, config) to DynamoDB first
        const putRes = await fetch(eventPath, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(expectedRemoteVersion !== undefined
              ? { expectedVersion: expectedRemoteVersion }
              : {}),
            state: stateToSync,
          }),
        });

        let syncedVersion = expectedRemoteVersion ?? eventForSolve.activeVersion;
        if (putRes.ok) {
          const saved = (await putRes.json()) as EventState;
          syncedVersion = saved.activeVersion;
        }

        const solveRes = await fetch(
          `${eventPath}/solve`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              expectedVersion: syncedVersion,
              ...(label ? { label } : {}),
              config: solveConfig,
            }),
          },
        );

        if (solveRes.ok) {
          const payload = (await solveRes.json()) as {
            eventState: EventState;
            snapshot: PlanSnapshot;
          };
          const moves = payload.snapshot.diff?.movedGuests ?? [];
          const startedAt = Date.now();
          const durationMs = 3200;

          set((prev) => {
            const nextHistory = [
              ...prev.planHistory.filter((p) => p.version !== payload.snapshot.version),
              payload.snapshot,
            ];
            persistLiveState(payload.eventState, nextHistory, prev.checkedInGuestIds);
            return {
              event: payload.eventState,
              planHistory: nextHistory,
              isSolving: false,
              lastError: null,
              apiMode: 'aws',
              lastAppliedConfig: cloneSolverConfig(payload.eventState.config),
              isDirty: false,
              lastApplyFeedback: {
                movedCount: moves.length,
                conflictCount: payload.snapshot.violations.length,
                stabilityPct: payload.snapshot.score.stabilityScore,
                previousVersion: prev.event.activeVersion,
                label: payload.snapshot.label,
              },
              activeMoveAnimation:
                moves.length > 0 ? { moves, startedAt, durationMs } : null,
            };
          });
          if (moves.length > 0) {
            scheduleMoveAnimationClear(startedAt, durationMs, set, get);
          }
          return;
        }

        if (solveRes.status === 422 || solveRes.status === 409) {
          const errBody = (await solveRes.json().catch(() => ({}))) as { error?: string };
          set({
            isSolving: false,
            lastError: errBody.error ?? `Solve rejected (HTTP ${solveRes.status})`,
            ...(solveRes.status === 422 ? { openDrawer: 'conflicts' as const } : {}),
          });
          return;
        }
      } catch {
        // Network error — fall back gracefully to local Web Worker
      }
    }

    // 2. Local Web Worker solver (or inline fallback in non-Worker environments)
    try {
      const result = await runSolveInWorker(eventForSolve, modeOverride);
      const latest = get();
      const nextVersion =
        Math.max(
          latest.event.activeVersion,
          ...latest.planHistory.map((p) => p.version),
        ) + 1;
      const defaultLabel =
        solveConfig.mode === 'incremental_repair'
          ? 'Incremental Repair'
          : 'Global Optimize';

      const snapshot: PlanSnapshot = {
        version: nextVersion,
        timestamp: new Date().toISOString(),
        label: label ?? defaultLabel,
        assignments: result.assignments,
        unseatedGuestIds: result.unseatedGuestIds,
        score: result.score,
        violations: result.violations,
        diff: result.diff,
        meta: result.meta,
      };

      const nextTables = recomputeVenueThermals(
        latest.event.tables,
        latest.event.heaters,
        latest.event.draughtZones,
        latest.event.djZone,
      );

      const nextEvent: EventState = {
        ...latest.event,
        activeVersion: nextVersion,
        tables: nextTables,
        config: solveConfig,
        currentPlan: snapshot,
      };

      const moves = result.diff.movedGuests;
      const startedAt = Date.now();
      const durationMs = 3200;

      set((prev) => {
        const nextHistory = [...prev.planHistory, snapshot];
        persistLiveState(nextEvent, nextHistory, prev.checkedInGuestIds);
        return {
          event: nextEvent,
          planHistory: nextHistory,
          isSolving: false,
          lastError: null,
          lastAppliedConfig: cloneSolverConfig(nextEvent.config),
          isDirty: false,
          lastApplyFeedback: {
            movedCount: moves.length,
            conflictCount: snapshot.violations.length,
            stabilityPct: snapshot.score.stabilityScore,
            previousVersion: prev.event.activeVersion,
            label: snapshot.label,
          },
          activeMoveAnimation:
            moves.length > 0 ? { moves, startedAt, durationMs } : null,
        };
      });

      if (moves.length > 0) {
        scheduleMoveAnimationClear(startedAt, durationMs, set, get);
      }
    } catch (err) {
      set({
        isSolving: false,
        lastError: err instanceof Error ? err.message : 'Solver execution failed',
      });
    }
  },

  toggleHeater: (heaterId) => {
    set((state) => {
      let outage: LastHeaterOutage | null = state.lastHeaterOutage;
      const nextHeaters = state.event.heaters.map((h) => {
        if (h.id !== heaterId) return h;
        const nextActive = !h.isActive;
        if (!nextActive) {
          outage = { heaterId: h.id, x: h.x, y: h.y, at: Date.now() };
        } else if (outage?.heaterId === h.id) {
          outage = null;
        }
        return { ...h, isActive: nextActive };
      });
      const updated = reEvaluateEvent({
        ...state.event,
        heaters: nextHeaters,
      });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return {
        event: updated,
        lastHeaterOutage: outage,
        isDirty: true,
      };
    });
  },

  simulateHeaterOutage: () => {
    set((state) => {
      const activeHeaters = state.event.heaters.filter((h) => h.isActive);
      if (activeHeaters.length === 0) return state;

      const h1 = activeHeaters.find((h) => h.id === 'heater-1');
      const h3 = activeHeaters.find((h) => h.id === 'heater-3');
      const targets = h1 && h3 ? [h1, h3] : activeHeaters.slice(0, 2);
      const targetIds = new Set(targets.map((h) => h.id));
      const firstOff = targets[0]!;

      const nextHeaters = state.event.heaters.map((h) =>
        targetIds.has(h.id) ? { ...h, isActive: false } : h,
      );
      const updated = reEvaluateEvent({
        ...state.event,
        heaters: nextHeaters,
      });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return {
        event: updated,
        isDirty: true,
        lastHeaterOutage: {
          heaterId: firstOff.id,
          x: firstOff.x,
          y: firstOff.y,
          at: Date.now(),
        },
      };
    });
  },

  addHeaterNearColdest: () => {
    set((state) => {
      const event = state.event;
      const assignments = event.currentPlan.assignments;
      const elderTableIds = new Set<string>();
      for (const guest of event.guests) {
        if (guest.ageGroup === 'elder' || guest.tags.includes('elderly')) {
          const tid = assignments[guest.id];
          if (tid) elderTableIds.add(tid);
        }
      }

      const activeTables = event.tables.filter((t) => !t.isDisabled);
      const coldElderTables = activeTables
        .filter((t) => elderTableIds.has(t.id) && t.warmthScore < event.config.warmZoneThreshold)
        .sort((a, b) => a.warmthScore - b.warmthScore);

      const fallbackColdTables = [...activeTables].sort((a, b) => a.warmthScore - b.warmthScore);
      const prioritizedColdTables = [...coldElderTables, ...fallbackColdTables];

      // 1. First reactivate up to 2 offline heaters nearest to the coldest elder/venue tables
      const offlineHeaters = event.heaters.filter((h) => !h.isActive);
      const reactivateIds = new Set<string>();
      if (offlineHeaters.length > 0) {
        const rankedOffline = offlineHeaters
          .map((h) => {
            const bestDist = prioritizedColdTables.reduce(
              (minD, t) => Math.min(minD, tableDistance(h, t)),
              Infinity,
            );
            return { id: h.id, bestDist };
          })
          .sort((a, b) => a.bestDist - b.bestDist);

        for (const cand of rankedOffline) {
          reactivateIds.add(cand.id);
          if (reactivateIds.size >= 2) break;
        }
      }

      const remainingSlots = Math.max(0, 2 - reactivateIds.size);
      const reactivatedHeaters = event.heaters.map((h) =>
        reactivateIds.has(h.id) ? { ...h, isActive: true } : h,
      );

      // 2. Only spawn new emergency heaters if fewer than 2 offline heaters existed
      const addedHeaters: Heater[] = [];
      if (remainingSlots > 0) {
        const allExisting = [...reactivatedHeaters];
        let nextNum = event.heaters.length + 1;
        for (const t of prioritizedColdTables) {
          const offsetX = t.x < 12 ? 0.65 : -0.65;
          const offsetY = t.y > 9 ? -0.65 : 0.65;
          const cx = Math.max(0.8, Math.min(23.2, Number((t.x + offsetX).toFixed(2))));
          const cy = Math.max(1.2, Math.min(17.2, Number((t.y + offsetY).toFixed(2))));

          const tooClose = [...allExisting, ...addedHeaters].some(
            (existing) => Math.hypot(existing.x - cx, existing.y - cy) < 1.8,
          );
          if (tooClose) continue;

          addedHeaters.push({
            id: `heater-emg-${Date.now().toString(36)}-${addedHeaters.length + 1}`,
            label: `Emergency Heater ${nextNum++}`,
            x: cx,
            y: cy,
            power: 115,
            isActive: true,
          });
          if (addedHeaters.length >= remainingSlots) break;
        }
      }

      if (reactivateIds.size === 0 && addedHeaters.length === 0) {
        return state;
      }

      const updated = reEvaluateEvent({
        ...event,
        heaters: [...reactivatedHeaters, ...addedHeaters],
      });

      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return {
        event: updated,
        lastHeaterOutage: null,
        isDirty: true,
      };
    });
  },

  toggleDraught: (draughtId) => {
    set((state) => {
      const nextDraughts = state.event.draughtZones.map((d) =>
        d.id === draughtId ? { ...d, isActive: !d.isActive } : d,
      );
      const updated = reEvaluateEvent({
        ...state.event,
        draughtZones: nextDraughts,
      });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });
  },

  moveGuestManual: (guestId, targetTableId) => {
    set((state) => {
      const guest = state.event.guests.find((g) => g.id === guestId);
      if (!guest) return state;

      const prevAssignments = state.event.currentPlan.assignments;
      const nextAssignments = { ...prevAssignments };
      if (targetTableId === null) {
        delete nextAssignments[guestId];
      } else {
        nextAssignments[guestId] = targetTableId;
      }

      const nextGuests = guest.isLocked
        ? state.event.guests.map((g) =>
            g.id === guestId
              ? {
                  ...g,
                  isLocked: targetTableId !== null,
                  lockedTableId: targetTableId ?? undefined,
                }
              : g,
          )
        : state.event.guests;

      const updated = reEvaluateEvent(
        {
          ...state.event,
          guests: nextGuests,
        },
        nextAssignments,
        prevAssignments,
      );

      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return {
        event: updated,
        highlightedTableId: targetTableId,
        isDirty: true,
      };
    });
  },

  toggleGuestLock: (guestId) => {
    set((state) => {
      const currentTableId = state.event.currentPlan.assignments[guestId];
      const nextGuests = state.event.guests.map((g) => {
        if (g.id !== guestId) return g;
        const nextLocked = !g.isLocked;
        return {
          ...g,
          isLocked: nextLocked,
          lockedTableId: nextLocked ? (g.lockedTableId ?? currentTableId) : undefined,
        };
      });
      const updated = reEvaluateEvent({ ...state.event, guests: nextGuests });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });
  },

  toggleTableFreeze: (tableId) => {
    set((state) => {
      const nextTables = state.event.tables.map((t) =>
        t.id === tableId ? { ...t, isFrozen: !t.isFrozen } : t,
      );
      const updated = reEvaluateEvent({ ...state.event, tables: nextTables });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });
  },

  toggleGuestCheckIn: (guestId) => {
    set((state) => {
      const exists = state.checkedInGuestIds.includes(guestId);
      const nextCheckedIn = exists
        ? state.checkedInGuestIds.filter((id) => id !== guestId)
        : [...state.checkedInGuestIds, guestId];
      persistLiveState(state.event, state.planHistory, nextCheckedIn);
      return { checkedInGuestIds: nextCheckedIn };
    });
  },

  simulateLateRsvp: async () => {
    const state = get();
    const { newGuests, newConstraints } = createLateRsvpBatch(state.event.guests);
    const lockPreset = SOLVER_PRESETS.wedding_night_lock;

    set((prev) => {
      const nextConfig: SolverConfig = {
        ...prev.event.config,
        ...lockPreset,
        preset: 'wedding_night_lock',
        mode: 'incremental_repair',
        weights: {
          ...prev.event.config.weights,
          ...(lockPreset.weights ?? {}),
        },
      };
      return {
        event: {
          ...prev.event,
          guests: [...prev.event.guests, ...newGuests],
          constraints: [...prev.event.constraints, ...newConstraints],
          config: nextConfig,
        },
      };
    });

    await get().runSolve('+12 Late RSVPs', 'incremental_repair');

    set((prev) => {
      const diffMoves = prev.event.currentPlan.diff?.movedGuests ?? [];
      const fallbackMoves: MoveRecord[] =
        diffMoves.length > 0
          ? diffMoves
          : newGuests.map((g) => ({
              guestId: g.id,
              guestName: g.name,
              fromTableId: null,
              toTableId: prev.event.currentPlan.assignments[g.id] ?? null,
            }));

      const startedAt = Date.now();
      const durationMs = 3200;
      if (fallbackMoves.length > 0) {
        scheduleMoveAnimationClear(startedAt, durationMs, set, get);
      }

      return {
        openDrawer: 'diff',
        moveDiffOverlayActive: true,
        moveDiffCompareMode: 'after',
        activeMoveAnimation:
          fallbackMoves.length > 0
            ? { moves: fallbackMoves, startedAt, durationMs }
            : prev.activeMoveAnimation,
      };
    });
  },

  importCsvGuests: (csvText) => {
    const parsed = parseMessyGuestCsv(csvText);
    if (parsed.guests.length === 0) {
      return parsed;
    }

    set((state) => {
      const existingIds = new Set(state.event.guests.map((g) => g.id));
      let seq = state.event.guests.length + 1;
      const dedupedGuests: Guest[] = parsed.guests.map((g) => {
        let id = g.id;
        while (existingIds.has(id)) {
          id = `csv-guest-${String(seq++).padStart(3, '0')}`;
        }
        existingIds.add(id);
        return { ...g, id };
      });

      const nextAssignments = { ...state.event.currentPlan.assignments };
      for (const g of dedupedGuests) {
        if (g.isLocked && g.lockedTableId) {
          nextAssignments[g.id] = g.lockedTableId;
        }
      }

      const updated = reEvaluateEvent(
        {
          ...state.event,
          guests: [...state.event.guests, ...dedupedGuests],
        },
        nextAssignments,
      );

      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });

    return parsed;
  },

  addGuest: (guest) => {
    set((state) => {
      const existingIds = new Set(state.event.guests.map((g) => g.id));
      let idx = state.event.guests.length + 1;
      let id = `guest-custom-${idx}`;
      while (existingIds.has(id)) {
        idx += 1;
        id = `guest-custom-${idx}`;
      }

      const created: Guest = { ...guest, id };
      const nextAssignments = { ...state.event.currentPlan.assignments };
      if (created.isLocked && created.lockedTableId) {
        nextAssignments[created.id] = created.lockedTableId;
      }

      const updated = reEvaluateEvent(
        {
          ...state.event,
          guests: [...state.event.guests, created],
        },
        nextAssignments,
      );

      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });
  },

  addConstraint: (c) => {
    set((state) => {
      const id = `const-${Date.now().toString(36)}-${state.event.constraints.length + 1}`;
      const nextConstraint: Constraint = { ...c, id };
      const updated = reEvaluateEvent({
        ...state.event,
        constraints: [...state.event.constraints, nextConstraint],
      });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });
  },

  removeConstraint: (id) => {
    set((state) => {
      const nextConstraints = state.event.constraints.filter((c) => c.id !== id);
      const updated = reEvaluateEvent({
        ...state.event,
        constraints: nextConstraints,
      });
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);
      return { event: updated, isDirty: true };
    });
  },

  submitNlRule: async (prompt) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    lastNlPrompt = trimmed;
    nlResolvedSelections = {};

    set({ nlLoading: true, lastError: null });
    const eventState = get().event;

    const applyNlResolution = (data: NlRuleResponse) => {
      set((prev) => {
        const staged = createStagedRuleFromResponse(data, prev.event.guests);
        if (!staged) {
          return { nlResponse: data, nlLoading: false };
        }
        const alreadyStaged = prev.stagedNlRules.some((r) => isSameStagedRule(r, staged));
        return {
          nlResponse: data,
          nlLoading: false,
          stagedNlRules: alreadyStaged ? prev.stagedNlRules : [...prev.stagedNlRules, staged],
        };
      });
    };

    if (RAW_API_URL) {
      try {
        const res = await fetch(
          `${RAW_API_URL}/events/${encodeURIComponent(eventState.eventId)}/nl-rules`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              prompt: trimmed,
              eventState,
            }),
          },
        );
        if (res.ok) {
          const data = (await res.json()) as NlRuleResponse;
          applyNlResolution(data);
          return;
        }
      } catch {
        // Fallback cleanly to deterministic browser NL parser
      }
    }

    const localResponse = parseNlRuleLocally(trimmed, eventState);
    applyNlResolution(localResponse);
  },

  resolveNlDisambiguation: async (term, guestId) => {
    nlResolvedSelections = {
      ...nlResolvedSelections,
      [term]: guestId,
    };

    const prompt = lastNlPrompt;
    if (!prompt) return;

    set({ nlLoading: true });
    const eventState = get().event;

    const applyNlResolution = (data: NlRuleResponse) => {
      set((prev) => {
        const staged = createStagedRuleFromResponse(data, prev.event.guests);
        if (!staged) {
          return { nlResponse: data, nlLoading: false };
        }
        const alreadyStaged = prev.stagedNlRules.some((r) => isSameStagedRule(r, staged));
        return {
          nlResponse: data,
          nlLoading: false,
          stagedNlRules: alreadyStaged ? prev.stagedNlRules : [...prev.stagedNlRules, staged],
        };
      });
    };

    if (RAW_API_URL) {
      try {
        const res = await fetch(
          `${RAW_API_URL}/events/${encodeURIComponent(eventState.eventId)}/nl-rules`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              prompt,
              eventState,
              resolvedSelections: nlResolvedSelections,
            }),
          },
        );
        if (res.ok) {
          const data = (await res.json()) as NlRuleResponse;
          applyNlResolution(data);
          return;
        }
      } catch {
        // Fallback cleanly to local resolution
      }
    }

    const localResponse = parseNlRuleLocally(prompt, eventState, nlResolvedSelections);
    applyNlResolution(localResponse);
  },

  applyProposedNlRule: () => {
    const state = get();
    const resp = state.nlResponse;
    if (!resp || resp.status !== 'proposed') return;

    if (resp.proposedConstraint) {
      state.addConstraint(resp.proposedConstraint);
    } else if (resp.proposedTableLock) {
      const { tableId, action } = resp.proposedTableLock;
      const shouldFreeze = action === 'freeze';
      set((prev) => {
        const nextTables = prev.event.tables.map((t) =>
          t.id === tableId ? { ...t, isFrozen: shouldFreeze } : t,
        );
        const updated = reEvaluateEvent({ ...prev.event, tables: nextTables });
        persistLiveState(updated, prev.planHistory, prev.checkedInGuestIds);
        return {
          event: updated,
          highlightedTableId: tableId,
          isDirty: true,
        };
      });
    }

    lastNlPrompt = '';
    nlResolvedSelections = {};
    set((prev) => ({
      nlResponse: null,
      isDirty: true,
      stagedNlRules: prev.stagedNlRules.filter((r) => !matchesNlResponse(r, resp)),
    }));
  },

  clearNlResponse: () => {
    lastNlPrompt = '';
    nlResolvedSelections = {};
    set({ nlResponse: null });
  },

  restoreVersion: (version) => {
    let targetEventId: string | null = null;
    set((state) => {
      const snap = state.planHistory.find((p) => p.version === version);
      if (!snap) return state;

      const updated = reEvaluateEvent(
        {
          ...state.event,
          activeVersion: snap.version,
          currentPlan: snap,
        },
        snap.assignments,
        snap.assignments,
      );
      targetEventId = updated.eventId;
      persistLiveState(updated, state.planHistory, state.checkedInGuestIds);

      return {
        event: updated,
        activeMoveAnimation: null,
        lastHeaterOutage: null,
        moveDiffCompareMode: 'after',
        lastError: null,
        isDirty: false,
        lastAppliedConfig: cloneSolverConfig(updated.config),
      };
    });

    if (RAW_API_URL && targetEventId) {
      void fetch(
        `${RAW_API_URL}/events/${encodeURIComponent(targetEventId)}/restore/${version}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        },
      ).catch(() => {
        // Graceful local fallback on network/API error
      });
    }
  },

  resetDemo: () => {
    const fresh = buildInitialState();
    lastNlPrompt = '';
    nlResolvedSelections = {};
    clearPersistedLiveState();
    set({
      event: fresh.event,
      planHistory: fresh.planHistory,
      checkedInGuestIds: [],
      selectedTableId: null,
      selectedGuestId: null,
      highlightedTableId: null,
      isSolving: false,
      lastError: null,
      activeMoveAnimation: null,
      lastHeaterOutage: null,
      openDrawer: 'none',
      nlResponse: null,
      nlLoading: false,
      heatmapMode: 'off',
      moveDiffOverlayActive: false,
      moveDiffCompareMode: 'after',
      cameraFocusRequest: null,
      lastAppliedConfig: cloneSolverConfig(fresh.event.config),
      isDirty: false,
      lastApplyFeedback: null,
      stagedNlRules: [],
    });
  },
  });
}

type VenueBoundStore = UseBoundStore<StoreApi<VenueStoreState>>;
const STORE_SINGLETON_KEY = Symbol.for('vyauna.useVenueStore');
const STORAGE_LISTENER_KEY = Symbol.for('vyauna.venueStorageListener');
const storeGlobal = globalThis as Record<symbol, unknown>;

function createOrReuseVenueStore(): VenueBoundStore {
  const existing = storeGlobal[STORE_SINGLETON_KEY] as VenueBoundStore | undefined;
  if (existing) {
    // Preserve one shared store instance across Vite HMR updates while refreshing actions.
    const currentState = existing.getState();
    const creator = buildVenueStateCreator({
      event: currentState.event,
      planHistory: currentState.planHistory,
      checkedInGuestIds: currentState.checkedInGuestIds,
    });
    const freshTemplate = creator(
      existing.setState as Parameters<StateCreator<VenueStoreState>>[0],
      existing.getState,
      existing as Parameters<StateCreator<VenueStoreState>>[2],
    );
    const freshActions: Partial<VenueStoreState> = {};
    for (const [key, value] of Object.entries(freshTemplate)) {
      if (typeof value === 'function') {
        (freshActions as Record<string, unknown>)[key] = value;
      }
    }
    existing.setState(freshActions);
    return existing;
  }

  const created = create<VenueStoreState>()(buildVenueStateCreator(resolveInitialVenueSlice()));
  storeGlobal[STORE_SINGLETON_KEY] = created;
  return created;
}

export const useVenueStore: VenueBoundStore = createOrReuseVenueStore();

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const prevListener = storeGlobal[STORAGE_LISTENER_KEY] as ((ev: StorageEvent) => void) | undefined;
  if (prevListener && typeof window.removeEventListener === 'function') {
    window.removeEventListener('storage', prevListener);
  }

  const handleStorage = (ev: StorageEvent) => {
    if (ev.key === PANEL_COLLAPSED_STORAGE_KEY) {
      useVenueStore.setState({
        panelCollapsed: loadBooleanPreference(PANEL_COLLAPSED_STORAGE_KEY, false),
      });
      return;
    }
    if (ev.key === LEGEND_OPEN_STORAGE_KEY) {
      useVenueStore.setState({
        legendOpen: loadBooleanPreference(LEGEND_OPEN_STORAGE_KEY, true),
      });
      return;
    }
    if (ev.key !== LIVE_STORAGE_KEY) return;
    if (ev.newValue === null) {
      const fresh = buildInitialState();
      useVenueStore.setState({
        event: fresh.event,
        planHistory: fresh.planHistory,
        checkedInGuestIds: [],
        activeMoveAnimation: null,
        lastHeaterOutage: null,
        lastError: null,
      });
      return;
    }
    const synced = parsePersistedLiveState(ev.newValue);
    if (synced) {
      useVenueStore.setState({
        event: synced.event,
        planHistory: synced.planHistory,
        checkedInGuestIds: synced.checkedInGuestIds,
      });
    }
  };

  storeGlobal[STORAGE_LISTENER_KEY] = handleStorage;
  window.addEventListener('storage', handleStorage);
}

const hotMeta = (import.meta as unknown as {
  hot?: {
    dispose: (cb: () => void) => void;
    accept: () => void;
  };
}).hot;

if (hotMeta) {
  hotMeta.dispose(() => {
    if (moveAnimTimer) {
      clearTimeout(moveAnimTimer);
      moveAnimTimer = null;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      const listener = storeGlobal[STORAGE_LISTENER_KEY] as ((ev: StorageEvent) => void) | undefined;
      if (listener) {
        window.removeEventListener('storage', listener);
        delete storeGlobal[STORAGE_LISTENER_KEY];
      }
    }
  });
  hotMeta.accept();
}
