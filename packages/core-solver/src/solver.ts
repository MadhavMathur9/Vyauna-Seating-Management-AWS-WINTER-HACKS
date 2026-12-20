import type {
  Constraint,
  EventState,
  Guest,
  SolveResult,
  SolverConfig,
  Table,
} from './types.js';
import { computeSolveDiff, evaluatePlan, withFreshThermals } from './scoring.js';
import { tableDistance } from './thermal.js';
import { getEffectiveCapacity, validateEventFeasibility } from './validator.js';

const DEFAULT_MULTI_START_SEEDS = [101, 202, 303, 404, 505, 606] as const;

export function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function (): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface KeepApartEdge {
  other: number;
  minDist: number;
}

interface MustEdge {
  other: number;
  isCaregiver: boolean;
}

interface SolverProblem {
  state: EventState;
  config: SolverConfig;
  guests: Guest[];
  tables: Table[];
  nGuests: number;
  nTables: number;
  guestIdxById: Map<string, number>;
  tableIdxById: Map<string, number>;
  isWheelchair: Uint8Array;
  isElder: Uint8Array;
  isInfant: Uint8Array;
  isVip: Uint8Array;
  isPureVeg: Uint8Array;
  isLocked: Uint8Array;
  pinnedTable: Int32Array; // -1 if not pinned
  guestSide: Uint8Array; // 0=bride, 1=groom, 2=mutual
  guestFamily: Int32Array;
  familyMembers: number[][];
  prevTableOfGuest: Int32Array; // -1 if none
  tableCap: Int32Array;
  tableWcSlots: Int32Array;
  tableWarmth: Float64Array;
  tableNoise: Float64Array;
  tableDisabled: Uint8Array;
  tableFrozen: Uint8Array;
  tableEditable: Uint8Array;
  editableTables: number[];
  distMatrix: Float64Array; // nTables * nTables
  keepApart: KeepApartEdge[][];
  mustTogether: MustEdge[][];
  maxEditableCap: number;
}

class DSU {
  private parent: Int32Array;
  constructor(n: number) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      this.parent[i] = i;
    }
  }
  find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) {
      root = this.parent[root]!;
    }
    let cur = x;
    while (cur !== root) {
      const nxt = this.parent[cur]!;
      this.parent[cur] = root;
      cur = nxt;
    }
    return root;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) {
      this.parent[rb] = ra;
    }
  }
}

function buildProblem(
  rawState: EventState,
  modeOverride?: SolverConfig['mode'],
  previousAssignmentsOverride?: Record<string, string>
): { problem: SolverProblem; prevAssignments: Record<string, string> } {
  const freshState = withFreshThermals(rawState);
  const config: SolverConfig = modeOverride
    ? { ...freshState.config, mode: modeOverride }
    : freshState.config;
  const state: EventState = { ...freshState, config };
  const prevAssignments = previousAssignmentsOverride ?? state.currentPlan.assignments;

  const feasibility = validateEventFeasibility(state);
  const canonicalConstraints: Constraint[] = feasibility.canonicalConstraints;

  const guests = state.guests;
  const tables = state.tables;
  const nGuests = guests.length;
  const nTables = tables.length;

  const guestIdxById = new Map<string, number>();
  for (let i = 0; i < nGuests; i++) {
    guestIdxById.set(guests[i]!.id, i);
  }
  const tableIdxById = new Map<string, number>();
  for (let t = 0; t < nTables; t++) {
    tableIdxById.set(tables[t]!.id, t);
  }

  const tableCap = new Int32Array(nTables);
  const tableWcSlots = new Int32Array(nTables);
  const tableWarmth = new Float64Array(nTables);
  const tableNoise = new Float64Array(nTables);
  const tableDisabled = new Uint8Array(nTables);
  const tableFrozen = new Uint8Array(nTables);
  const tableEditable = new Uint8Array(nTables);
  const editableTables: number[] = [];
  let maxEditableCap = 0;

  for (let t = 0; t < nTables; t++) {
    const tbl = tables[t]!;
    tableCap[t] = Math.max(0, tbl.capacity);
    tableWcSlots[t] = Math.max(0, tbl.wheelchairSlots);
    tableWarmth[t] = Number.isFinite(tbl.warmthScore) ? tbl.warmthScore : 35;
    tableNoise[t] = Number.isFinite(tbl.noiseScore) ? tbl.noiseScore : 0;
    const disabled = tbl.isDisabled ? 1 : 0;
    const frozen = config.respectLocks && tbl.isFrozen ? 1 : 0;
    tableDisabled[t] = disabled;
    tableFrozen[t] = frozen;
    if (!disabled && !frozen) {
      tableEditable[t] = 1;
      editableTables.push(t);
      if (tbl.capacity > maxEditableCap) {
        maxEditableCap = tbl.capacity;
      }
    }
  }

  const distMatrix = new Float64Array(nTables * nTables);
  for (let i = 0; i < nTables; i++) {
    const ti = tables[i]!;
    for (let j = i + 1; j < nTables; j++) {
      const tj = tables[j]!;
      const d = tableDistance(ti, tj);
      distMatrix[i * nTables + j] = d;
      distMatrix[j * nTables + i] = d;
    }
  }

  const isWheelchair = new Uint8Array(nGuests);
  const isElder = new Uint8Array(nGuests);
  const isInfant = new Uint8Array(nGuests);
  const isVip = new Uint8Array(nGuests);
  const isPureVeg = new Uint8Array(nGuests);
  const isLocked = new Uint8Array(nGuests);
  const pinnedTable = new Int32Array(nGuests).fill(-1);
  const guestSide = new Uint8Array(nGuests);
  const guestFamily = new Int32Array(nGuests);
  const prevTableOfGuest = new Int32Array(nGuests).fill(-1);

  const familyIdToIdx = new Map<string, number>();
  const familyMembers: number[][] = [];

  for (let i = 0; i < nGuests; i++) {
    const g = guests[i]!;
    if (g.tags.includes('wheelchair')) isWheelchair[i] = 1;
    if (g.ageGroup === 'elder' || g.tags.includes('elderly')) isElder[i] = 1;
    if (g.ageGroup === 'infant' || g.tags.includes('infant')) isInfant[i] = 1;
    if (g.tags.includes('vip')) isVip[i] = 1;
    if (g.tags.includes('pure_veg') || g.tags.includes('jain')) isPureVeg[i] = 1;
    guestSide[i] = g.side === 'bride' ? 0 : g.side === 'groom' ? 1 : 2;

    let famIdx = familyIdToIdx.get(g.familyId);
    if (famIdx === undefined) {
      famIdx = familyMembers.length;
      familyIdToIdx.set(g.familyId, famIdx);
      familyMembers.push([]);
    }
    guestFamily[i] = famIdx;
    familyMembers[famIdx]!.push(i);

    const prevTid = prevAssignments[g.id];
    if (prevTid !== undefined) {
      const pIdx = tableIdxById.get(prevTid);
      if (pIdx !== undefined) {
        prevTableOfGuest[i] = pIdx;
      }
    }

    if (config.respectLocks && g.isLocked && g.lockedTableId !== undefined) {
      const lIdx = tableIdxById.get(g.lockedTableId);
      if (lIdx !== undefined && !tableDisabled[lIdx]) {
        isLocked[i] = 1;
        pinnedTable[i] = lIdx;
      }
    }
  }

  // Pin occupants of frozen (and active) tables when respectLocks is ON
  if (config.respectLocks) {
    for (let i = 0; i < nGuests; i++) {
      const pIdx = prevTableOfGuest[i]!;
      if (pIdx >= 0 && tableFrozen[pIdx] && !tableDisabled[pIdx]) {
        isLocked[i] = 1;
        pinnedTable[i] = pIdx;
      }
    }
  }

  const keepApart: KeepApartEdge[][] = Array.from({ length: nGuests }, () => []);
  const mustTogether: MustEdge[][] = Array.from({ length: nGuests }, () => []);

  for (const c of canonicalConstraints) {
    const a = guestIdxById.get(c.guestAId);
    const b = guestIdxById.get(c.guestBId);
    if (a === undefined || b === undefined || a === b) continue;
    if (c.type === 'keep_apart') {
      const minDist = c.minTableDistance ?? 2.0;
      keepApart[a]!.push({ other: b, minDist });
      keepApart[b]!.push({ other: a, minDist });
    } else if (c.type === 'must_sit_together') {
      mustTogether[a]!.push({ other: b, isCaregiver: false });
      mustTogether[b]!.push({ other: a, isCaregiver: false });
    } else if (c.type === 'caregiver_pair') {
      mustTogether[a]!.push({ other: b, isCaregiver: true });
      mustTogether[b]!.push({ other: a, isCaregiver: true });
    }
  }

  return {
    problem: {
      state,
      config,
      guests,
      tables,
      nGuests,
      nTables,
      guestIdxById,
      tableIdxById,
      isWheelchair,
      isElder,
      isInfant,
      isVip,
      isPureVeg,
      isLocked,
      pinnedTable,
      guestSide,
      guestFamily,
      familyMembers,
      prevTableOfGuest,
      tableCap,
      tableWcSlots,
      tableWarmth,
      tableNoise,
      tableDisabled,
      tableFrozen,
      tableEditable,
      editableTables,
      distMatrix,
      keepApart,
      mustTogether,
      maxEditableCap,
    },
    prevAssignments,
  };
}

interface SolverState {
  guestTable: Int32Array; // -1 if unseated
  tableMembers: number[][];
  tableWcCount: Int32Array;
  unseated: number[];
}

function createEmptySolverState(p: SolverProblem): SolverState {
  return {
    guestTable: new Int32Array(p.nGuests).fill(-1),
    tableMembers: Array.from({ length: p.nTables }, () => []),
    tableWcCount: new Int32Array(p.nTables),
    unseated: [],
  };
}

function effectiveCapNum(p: SolverProblem, tableIdx: number, wcCount: number): number {
  const raw = p.tableCap[tableIdx]!;
  if (!p.config.wheelchairSpaceBuffer) return raw;
  return Math.max(0, raw - wcCount);
}

function canPlaceGuestOnTable(
  p: SolverProblem,
  s: SolverState,
  g: number,
  t: number
): boolean {
  if (p.tableDisabled[t]) return false;
  const isWc = p.isWheelchair[g]!;
  const newWc = s.tableWcCount[t]! + isWc;
  if (newWc > p.tableWcSlots[t]!) return false;
  const newCount = s.tableMembers[t]!.length + 1;
  if (newCount > effectiveCapNum(p, t, newWc)) return false;

  const kaList = p.keepApart[g]!;
  for (let i = 0; i < kaList.length; i++) {
    const edge = kaList[i]!;
    const otherT = s.guestTable[edge.other]!;
    if (otherT < 0) continue;
    if (otherT === t) return false;
    if (p.config.proximityKeepApart) {
      const dist = p.distMatrix[t * p.nTables + otherT]!;
      if (dist < edge.minDist) return false;
    }
  }
  return true;
}

function canPlaceBlockOnTable(
  p: SolverProblem,
  s: SolverState,
  block: number[],
  t: number
): boolean {
  if (!p.tableEditable[t]) return false;
  let blockWc = 0;
  for (let i = 0; i < block.length; i++) {
    blockWc += p.isWheelchair[block[i]!]!;
  }
  const newWc = s.tableWcCount[t]! + blockWc;
  if (newWc > p.tableWcSlots[t]!) return false;
  const newCount = s.tableMembers[t]!.length + block.length;
  if (newCount > effectiveCapNum(p, t, newWc)) return false;

  for (let i = 0; i < block.length; i++) {
    const g = block[i]!;
    const kaList = p.keepApart[g]!;
    for (let k = 0; k < kaList.length; k++) {
      const edge = kaList[k]!;
      const otherT = s.guestTable[edge.other]!;
      if (otherT < 0) continue;
      if (otherT === t) return false;
      if (p.config.proximityKeepApart) {
        const dist = p.distMatrix[t * p.nTables + otherT]!;
        if (dist < edge.minDist) return false;
      }
    }
  }
  return true;
}

function assignGuest(p: SolverProblem, s: SolverState, g: number, t: number): void {
  const prevT = s.guestTable[g]!;
  if (prevT === t) return;
  if (prevT >= 0) {
    const arr = s.tableMembers[prevT]!;
    const idx = arr.indexOf(g);
    if (idx !== -1) {
      arr[idx] = arr[arr.length - 1]!;
      arr.pop();
    }
    s.tableWcCount[prevT] = s.tableWcCount[prevT]! - p.isWheelchair[g]!;
  }
  s.guestTable[g] = t;
  if (t >= 0) {
    s.tableMembers[t]!.push(g);
    s.tableWcCount[t] = s.tableWcCount[t]! + p.isWheelchair[g]!;
  }
}

function removeFromUnseated(s: SolverState, g: number): void {
  const idx = s.unseated.indexOf(g);
  if (idx !== -1) {
    s.unseated[idx] = s.unseated[s.unseated.length - 1]!;
    s.unseated.pop();
  }
}

function rebuildUnseatedList(p: SolverProblem, s: SolverState): void {
  s.unseated.length = 0;
  for (let i = 0; i < p.nGuests; i++) {
    if (s.guestTable[i]! < 0) {
      s.unseated.push(i);
    }
  }
}

function buildAtomicBlocks(
  p: SolverProblem,
  guestSubset: number[]
): number[][] {
  const inSubset = new Uint8Array(p.nGuests);
  for (const g of guestSubset) inSubset[g] = 1;

  const dsu = new DSU(p.nGuests);

  // Merge must_sit_together and caregiver_pair (when caregiverBinding is ON)
  for (const g of guestSubset) {
    const edges = p.mustTogether[g]!;
    for (const edge of edges) {
      if (!inSubset[edge.other]) continue;
      if (edge.isCaregiver && !p.config.caregiverBinding) continue;
      dsu.union(g, edge.other);
    }
  }

  // Merge same familyId if no keep_apart conflict between their components
  const hasKeepApartBetweenComponents = (ra: number, rb: number, allInFam: number[]): boolean => {
    const compA: number[] = [];
    const compB: number[] = [];
    for (const m of allInFam) {
      const rm = dsu.find(m);
      if (rm === ra) compA.push(m);
      else if (rm === rb) compB.push(m);
    }
    for (const a of compA) {
      for (const ka of p.keepApart[a]!) {
        if (compB.includes(ka.other)) return true;
      }
    }
    return false;
  };

  for (const fam of p.familyMembers) {
    const eligible = fam.filter((m) => inSubset[m]);
    if (eligible.length < 2) continue;
    for (let i = 1; i < eligible.length; i++) {
      const a = eligible[0]!;
      const b = eligible[i]!;
      const ra = dsu.find(a);
      const rb = dsu.find(b);
      if (ra !== rb && !hasKeepApartBetweenComponents(ra, rb, eligible)) {
        dsu.union(ra, rb);
      }
    }
  }

  const groupMap = new Map<number, number[]>();
  for (const g of guestSubset) {
    const root = dsu.find(g);
    let grp = groupMap.get(root);
    if (!grp) {
      grp = [];
      groupMap.set(root, grp);
    }
    grp.push(g);
  }
  return Array.from(groupMap.values());
}

function partitionOversizedBlock(
  p: SolverProblem,
  block: number[],
  targetMaxFit?: number
): number[][] {
  if (block.length <= 1) return [block];

  // Determine effective max capacity an editable table can hold for this block
  let maxFit = targetMaxFit ?? 0;
  if (!targetMaxFit) {
    for (const t of p.editableTables) {
      const cap = p.tableCap[t]!;
      const wcSlots = p.tableWcSlots[t]!;
      let blockWc = 0;
      for (const g of block) blockWc += p.isWheelchair[g]!;
      const usableWc = Math.min(blockWc, wcSlots);
      const eff = p.config.wheelchairSpaceBuffer ? Math.max(0, cap - usableWc) : cap;
      if (eff > maxFit) maxFit = eff;
    }
  }
  if (maxFit <= 1) maxFit = Math.max(2, p.maxEditableCap);

  // Check if block fits as-is in at least one editable table (considering wheelchair count & buffer)
  let totalWc = 0;
  for (const g of block) totalWc += p.isWheelchair[g]!;
  let fitsWhole = false;
  if (!targetMaxFit) {
    for (const t of p.editableTables) {
      if (totalWc <= p.tableWcSlots[t]!) {
        const eff = effectiveCapNum(p, t, totalWc);
        if (block.length <= eff) {
          fitsWhole = true;
          break;
        }
      }
    }
  } else {
    fitsWhole = block.length <= targetMaxFit;
  }

  if (fitsWhole) return [block];

  // Partition into k balanced sub-blocks
  const k = Math.max(2, Math.ceil(block.length / Math.max(2, maxFit)));
  const minSize = p.config.noOrphanFamilySplits && block.length >= 2 ? 2 : 1;

  // Build sub-units that must stay together (caregiver_pair / must_sit_together)
  const unitDsu = new DSU(block.length);
  const posInBlock = new Map<number, number>();
  for (let i = 0; i < block.length; i++) posInBlock.set(block[i]!, i);

  for (let i = 0; i < block.length; i++) {
    const g = block[i]!;
    for (const edge of p.mustTogether[g]!) {
      if (edge.isCaregiver && !p.config.caregiverBinding) continue;
      const otherPos = posInBlock.get(edge.other);
      if (otherPos !== undefined) {
        unitDsu.union(i, otherPos);
      }
    }
  }

  const unitsMap = new Map<number, number[]>();
  for (let i = 0; i < block.length; i++) {
    const r = unitDsu.find(i);
    let u = unitsMap.get(r);
    if (!u) {
      u = [];
      unitsMap.set(r, u);
    }
    u.push(block[i]!);
  }
  const units = Array.from(unitsMap.values()).sort((a, b) => b.length - a.length);

  // Target sizes for balanced split: e.g. 13 -> [7, 6], 11 -> [6, 5]
  const baseSize = Math.floor(block.length / k);
  const rem = block.length % k;
  const targetSizes: number[] = [];
  for (let i = 0; i < k; i++) {
    targetSizes.push(Math.max(minSize, baseSize + (i < rem ? 1 : 0)));
  }

  const bins: number[][] = Array.from({ length: k }, () => []);
  const binWcs = new Int32Array(k);

  for (const unit of units) {
    let unitWc = 0;
    for (const g of unit) unitWc += p.isWheelchair[g]!;

    let bestBin = 0;
    let bestScore = -1e9;
    for (let b = 0; b < k; b++) {
      const curLen = bins[b]!.length;
      const room = targetSizes[b]! - curLen;
      // Prefer bin with most remaining target room, balancing wheelchair guests across bins
      const score = room * 10 - binWcs[b]! * 15 - (curLen + unit.length > maxFit ? 500 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestBin = b;
      }
    }
    for (const g of unit) bins[bestBin]!.push(g);
    binWcs[bestBin] = binWcs[bestBin]! + unitWc;
  }

  // Ensure no orphan bins if noOrphanFamilySplits is ON and block.length >= 2
  const nonEmpty = bins.filter((b) => b.length > 0);
  if (p.config.noOrphanFamilySplits && block.length >= 2) {
    for (let i = 0; i < nonEmpty.length; i++) {
      if (nonEmpty[i]!.length === 1 && nonEmpty.length > 1) {
        const donor = nonEmpty.reduce((best, cur) =>
          cur.length > best.length ? cur : best
        );
        if (donor.length >= 3) {
          const moved = donor.pop()!;
          nonEmpty[i]!.push(moved);
        }
      }
    }
  }
  return nonEmpty;
}

function scoreTableForBlock(
  p: SolverProblem,
  s: SolverState,
  block: number[],
  t: number,
  rng: () => number
): number {
  const warmth = p.tableWarmth[t]!;
  const noise = p.tableNoise[t]!;
  const threshold = p.config.warmZoneThreshold;

  let elders = 0;
  let infants = 0;
  let blockWc = 0;
  let pureVegCount = 0;
  let brideCount = 0;
  let groomCount = 0;
  const famIds = new Set<number>();

  for (const g of block) {
    elders += p.isElder[g]!;
    infants += p.isInfant[g]!;
    blockWc += p.isWheelchair[g]!;
    pureVegCount += p.isPureVeg[g]!;
    if (p.guestSide[g] === 0) brideCount += 1;
    else if (p.guestSide[g] === 1) groomCount += 1;
    famIds.add(p.guestFamily[g]!);
  }

  let score = 0;
  const wTherm = p.config.weights.thermalPriority / 100;
  const wAcoust = p.config.weights.acousticComfort / 100;
  const wFam = p.config.weights.familyCohesion / 100;
  const wSide = p.config.weights.sideClustering / 100;

  if (elders + infants > 0) {
    const sens = elders + 0.7 * infants;
    if (warmth >= threshold) {
      score += wTherm * sens * (120 + (warmth - threshold) * 1.5);
    } else {
      score -= wTherm * sens * (140 + (threshold - warmth) * 3);
    }
    if (noise < 70) {
      score += wAcoust * sens * (70 - noise) * 0.6;
    } else {
      score -= wAcoust * sens * (80 + (noise - 70) * 2);
    }
  } else {
    // Non-sensitive blocks gently preserve warmest tables for elders
    if (warmth >= threshold) {
      score -= wTherm * 8;
    }
  }

  if (blockWc > 0) {
    // Prefer wheelchair-accessible tables with tightest matching wcSlots
    score += 25 - (p.tableWcSlots[t]! - blockWc) * 3;
  } else if (p.tableWcSlots[t]! > 0) {
    // Slightly preserve wheelchair tables if no wheelchair in block
    score -= 6;
  }

  // Family & must-together attraction
  const members = s.tableMembers[t]!;
  for (const m of members) {
    if (famIds.has(p.guestFamily[m]!)) {
      score += wFam * 60;
    }
    if (p.config.pureVegGrouping && pureVegCount > 0 && p.isPureVeg[m]) {
      score += 12;
    }
    if (brideCount > groomCount && p.guestSide[m] === 0) {
      score += wSide * 8;
    } else if (groomCount > brideCount && p.guestSide[m] === 1) {
      score += wSide * 8;
    }
  }

  // Also reward proximity to same-family members already seated nearby
  for (const famIdx of famIds) {
    for (const fm of p.familyMembers[famIdx]!) {
      const ft = s.guestTable[fm]!;
      if (ft >= 0 && ft !== t) {
        const d = p.distMatrix[t * p.nTables + ft]!;
        score += wFam * Math.max(0, 20 - d * 3);
      }
    }
  }

  // Best-fit packing preference (leave whole empty tables open for other large blocks)
  const newOcc = members.length + block.length;
  const effCap = effectiveCapNum(p, t, s.tableWcCount[t]! + blockWc);
  const leftover = Math.max(0, effCap - newOcc);
  score -= leftover * 1.5;

  // Deterministic seed jitter for multi-start diversity
  score += (rng() - 0.5) * 4;
  return score;
}

function packFreshGlobal(p: SolverProblem, rng: () => number): SolverState {
  const s = createEmptySolverState(p);

  // 1. Place locked/frozen pinned guests first
  const unlocked: number[] = [];
  for (let i = 0; i < p.nGuests; i++) {
    const pinT = p.pinnedTable[i]!;
    if (pinT >= 0 && !p.tableDisabled[pinT]) {
      assignGuest(p, s, i, pinT);
    } else {
      unlocked.push(i);
    }
  }

  // 2. Group unlocked guests into atomic blocks & partition oversized
  const rawBlocks = buildAtomicBlocks(p, unlocked);
  const blocks: number[][] = [];
  for (const b of rawBlocks) {
    const parts = partitionOversizedBlock(p, b);
    for (const part of parts) {
      blocks.push(part);
    }
  }

  // 3. Sort blocks by constraint tightness descending
  const blockTightness = (b: number[]): [number, number, number, number, number, number] => {
    let wc = 0;
    let elders = 0;
    let infants = 0;
    let kaDeg = 0;
    let minIdx = p.nGuests;
    for (const g of b) {
      wc += p.isWheelchair[g]!;
      elders += p.isElder[g]!;
      infants += p.isInfant[g]!;
      kaDeg += p.keepApart[g]!.length;
      if (g < minIdx) minIdx = g;
    }
    const elderKeepApart = elders > 0 && kaDeg > 0 ? elders + kaDeg : 0;
    return [wc, elderKeepApart, elders + infants, kaDeg, b.length, -minIdx];
  };

  blocks.sort((a, b) => {
    const ka = blockTightness(a);
    const kb = blockTightness(b);
    for (let i = 0; i < 6; i++) {
      if (kb[i]! !== ka[i]!) return kb[i]! - ka[i]!;
    }
    return 0;
  });

  // 4. Greedy placement; split further only if block cannot fit anywhere intact
  const placeBlockOrSplit = (block: number[]): void => {
    let bestT = -1;
    let bestScore = -1e12;
    for (const t of p.editableTables) {
      if (!canPlaceBlockOnTable(p, s, block, t)) continue;
      const sc = scoreTableForBlock(p, s, block, t, rng);
      if (sc > bestScore) {
        bestScore = sc;
        bestT = t;
      }
    }
    if (bestT >= 0) {
      for (const g of block) assignGuest(p, s, g, bestT);
      return;
    }

    // Could not place whole block; try splitting if >= 2 (respecting noOrphanFamilySplits)
    const minSub = p.config.noOrphanFamilySplits ? 2 : 1;
    if (block.length >= minSub * 2) {
      const half = Math.ceil(block.length / 2);
      const subBlocks = partitionOversizedBlock(p, block, Math.max(minSub, half));
      if (subBlocks.length > 1) {
        for (const sb of subBlocks) {
          placeBlockOrSplit(sb);
        }
        return;
      }
    }

    // If noOrphanFamilySplits is OFF, fall back to individual placement
    if (!p.config.noOrphanFamilySplits && block.length > 1) {
      for (const g of block) {
        let gBestT = -1;
        let gBestSc = -1e12;
        for (const t of p.editableTables) {
          if (!canPlaceGuestOnTable(p, s, g, t)) continue;
          const sc = scoreTableForBlock(p, s, [g], t, rng);
          if (sc > gBestSc) {
            gBestSc = sc;
            gBestT = t;
          }
        }
        if (gBestT >= 0) assignGuest(p, s, g, gBestT);
      }
    }
  };

  for (const block of blocks) {
    placeBlockOrSplit(block);
  }

  rebuildUnseatedList(p, s);
  return s;
}

function tryConsolidateAndPlace(
  p: SolverProblem,
  s: SolverState,
  block: number[],
  rng: () => number
): boolean {
  let blockWc = 0;
  for (const g of block) blockWc += p.isWheelchair[g]!;

  // Try direct placement first
  let bestDirectT = -1;
  let bestDirectScore = -1e12;
  for (const t of p.editableTables) {
    if (!canPlaceBlockOnTable(p, s, block, t)) continue;
    const sc = scoreTableForBlock(p, s, block, t, rng);
    if (sc > bestDirectScore) {
      bestDirectScore = sc;
      bestDirectT = t;
    }
  }
  if (bestDirectT >= 0) {
    for (const g of block) assignGuest(p, s, g, bestDirectT);
    return true;
  }

  // Targeted consolidation: evacuate minimal unlocked low-priority guests from one table t to other open seats
  let bestPlan: {
    targetT: number;
    moves: Array<{ guest: number; destT: number }>;
    score: number;
  } | null = null;

  for (const t of p.editableTables) {
    const newTotalWc = blockWc + s.tableWcCount[t]!;
    if (p.tableWcSlots[t]! < blockWc) continue;
    if (effectiveCapNum(p, t, blockWc) < block.length) continue;

    // Check keep_apart against guests staying or whole table
    let keepApartConflictWithFixed = false;
    for (const g of block) {
      for (const edge of p.keepApart[g]!) {
        const ot = s.guestTable[edge.other]!;
        if (ot < 0 || ot === t) continue;
        if (p.config.proximityKeepApart && p.distMatrix[t * p.nTables + ot]! < edge.minDist) {
          keepApartConflictWithFixed = true;
          break;
        }
      }
      if (keepApartConflictWithFixed) break;
    }
    if (keepApartConflictWithFixed) continue;

    const currentMembers = s.tableMembers[t]!;
    // Guests on t that must leave due to keep_apart with block
    const forcedOut: number[] = [];
    const optionalOut: number[] = [];
    let impossibleKeepApart = false;

    for (const m of currentMembers) {
      let conflictsBlock = false;
      for (const g of block) {
        for (const edge of p.keepApart[g]!) {
          if (edge.other === m) {
            conflictsBlock = true;
            break;
          }
        }
        if (conflictsBlock) break;
      }
      if (conflictsBlock) {
        if (p.isLocked[m]) {
          impossibleKeepApart = true;
          break;
        }
        forcedOut.push(m);
      } else if (!p.isLocked[m]) {
        optionalOut.push(m);
      }
    }
    if (impossibleKeepApart) continue;

    // Group optionalOut into atomic family sub-blocks on t when noOrphanFamilySplits is ON
    const optionalFams = new Map<number, number[]>();
    for (const m of optionalOut) {
      const f = p.guestFamily[m]!;
      let list = optionalFams.get(f);
      if (!list) {
        list = [];
        optionalFams.set(f, list);
      }
      list.push(m);
    }

    // Build candidate evacuation units (each unit preserves orphan-free invariant)
    const evacUnits: number[][] = [];
    if (p.config.noOrphanFamilySplits) {
      for (const [f, list] of optionalFams.entries()) {
        const totalOnT = currentMembers.filter((x) => p.guestFamily[x] === f).length;
        // Moving all unlocked members on t only leaves 0 or locked members
        if (list.length === totalOnT || totalOnT - list.length >= 2) {
          evacUnits.push(list);
        } else if (list.length >= 2) {
          // Leave at least 2 behind if possible
          evacUnits.push(list.slice(0, totalOnT - 2));
        }
      }
    } else {
      for (const m of optionalOut) evacUnits.push([m]);
    }

    evacUnits.sort((ua, ub) => {
      const scoreUnit = (u: number[]): number => {
        let sc = 0;
        for (const m of u) {
          sc += p.isWheelchair[m]! * 100 + p.isElder[m]! * 50 + p.isVip[m]! * 20;
        }
        return sc + u.length * 5;
      };
      return scoreUnit(ua) - scoreUnit(ub);
    });

    const remainingCountIfOnlyForced = currentMembers.length - forcedOut.length;
    let remainingWc = s.tableWcCount[t]!;
    for (const m of forcedOut) remainingWc -= p.isWheelchair[m]!;

    const neededSeats = block.length;
    const targetCap = effectiveCapNum(p, t, remainingWc + blockWc);
    const needEvacuate = Math.max(0, remainingCountIfOnlyForced + neededSeats - targetCap);
    if (needEvacuate > optionalOut.length) continue;

    // Select minimum units totaling >= needEvacuate guests
    const chosenUnits: number[][] = [];
    if (forcedOut.length > 0) chosenUnits.push(forcedOut);
    let optionalEvacCount = 0;
    for (const u of evacUnits) {
      if (optionalEvacCount >= needEvacuate) break;
      chosenUnits.push(u);
      optionalEvacCount += u.length;
    }
    if (optionalEvacCount < needEvacuate) continue;

    const toEvacuate = chosenUnits.flat();
    let wcAfter = s.tableWcCount[t]! + blockWc;
    for (const ev of toEvacuate) wcAfter -= p.isWheelchair[ev]!;
    if (wcAfter > p.tableWcSlots[t]!) continue;
    const countAfter = currentMembers.length - toEvacuate.length + block.length;
    if (countAfter > effectiveCapNum(p, t, wcAfter)) continue;

    // Find valid destinations on OTHER editable tables for each evacuated unit
    const virtualOcc = new Int32Array(p.nTables);
    const virtualWc = new Int32Array(p.nTables);
    for (let x = 0; x < p.nTables; x++) {
      virtualOcc[x] = s.tableMembers[x]!.length;
      virtualWc[x] = s.tableWcCount[x]!;
    }
    const moves: Array<{ guest: number; destT: number }> = [];
    let allPlaced = true;

    for (const unit of chosenUnits) {
      let unitWc = 0;
      for (const ev of unit) unitWc += p.isWheelchair[ev]!;
      const unitFam = p.guestFamily[unit[0]!]!;
      const unitFamSize = p.familyMembers[unitFam]!.length;

      let bestDest = -1;
      let bestDestScore = -1e9;
      for (const dest of p.editableTables) {
        if (dest === t) continue;
        const nWc = virtualWc[dest]! + unitWc;
        if (nWc > p.tableWcSlots[dest]!) continue;
        if (virtualOcc[dest]! + unit.length > effectiveCapNum(p, dest, nWc)) continue;

        // Avoid creating orphan on dest when noOrphanFamilySplits is ON
        if (p.config.noOrphanFamilySplits && unitFamSize >= 2 && unit.length === 1) {
          const sameFamOnDest = s.tableMembers[dest]!.some(
            (m) => p.guestFamily[m] === unitFam
          );
          if (!sameFamOnDest) continue;
        }

        let kaOk = true;
        for (const ev of unit) {
          for (const edge of p.keepApart[ev]!) {
            const ot = s.guestTable[edge.other]!;
            if (ot < 0 || ot === t) continue;
            if (ot === dest) {
              kaOk = false;
              break;
            }
            if (p.config.proximityKeepApart && p.distMatrix[dest * p.nTables + ot]! < edge.minDist) {
              kaOk = false;
              break;
            }
          }
          if (!kaOk) break;
        }
        if (!kaOk) continue;

        let sc = 0;
        for (const ev of unit) {
          if (p.isElder[ev] && p.tableWarmth[dest]! >= p.config.warmZoneThreshold) sc += 50;
          if (!p.isElder[ev] && p.tableWarmth[dest]! < p.config.warmZoneThreshold) sc += 10;
        }
        sc -= virtualOcc[dest]! * 0.5;
        if (sc > bestDestScore) {
          bestDestScore = sc;
          bestDest = dest;
        }
      }
      if (bestDest < 0) {
        allPlaced = false;
        break;
      }
      for (const ev of unit) {
        moves.push({ guest: ev, destT: bestDest });
      }
      virtualOcc[bestDest] = virtualOcc[bestDest]! + unit.length;
      virtualWc[bestDest] = virtualWc[bestDest]! + unitWc;
    }

    if (!allPlaced) continue;

    // Also verify none of block violates keep_apart with moved guests in their new destT
    let crossOk = true;
    for (const mv of moves) {
      for (const g of block) {
        for (const edge of p.keepApart[g]!) {
          if (edge.other === mv.guest) {
            if (p.config.proximityKeepApart && p.distMatrix[t * p.nTables + mv.destT]! < edge.minDist) {
              crossOk = false;
              break;
            }
          }
        }
        if (!crossOk) break;
      }
      if (!crossOk) break;
    }
    if (!crossOk) continue;

    const tableScore = scoreTableForBlock(p, s, block, t, rng) - moves.length * 120;
    if (!bestPlan || tableScore > bestPlan.score) {
      bestPlan = { targetT: t, moves, score: tableScore };
    }
  }

  if (bestPlan) {
    for (const mv of bestPlan.moves) {
      assignGuest(p, s, mv.guest, mv.destT);
    }
    for (const g of block) {
      assignGuest(p, s, g, bestPlan.targetT);
    }
    return true;
  }

  return false;
}

function rescueChilledElderBlocks(p: SolverProblem, s: SolverState): void {
  const threshold = p.config.warmZoneThreshold;
  const minSub = p.config.noOrphanFamilySplits ? 2 : 1;

  // Build candidate warm tables sorted warmest-first
  const warmTables = p.editableTables
    .filter((t) => p.tableWarmth[t]! >= threshold)
    .sort((a, b) => p.tableWarmth[b]! - p.tableWarmth[a]!);
  if (warmTables.length === 0) return;

  const coldTables = p.editableTables
    .filter((t) => p.tableWarmth[t]! < threshold)
    .sort((a, b) => p.tableWarmth[a]! - p.tableWarmth[b]!);

  const canSwapBlocks = (
    coldT: number,
    chilledBlock: number[],
    warmT: number,
    youngBlock: number[]
  ): boolean => {
    // Check post-swap wheelchair & effective capacity on both tables
    let cWc = 0;
    for (const g of chilledBlock) cWc += p.isWheelchair[g]!;
    let yWc = 0;
    for (const g of youngBlock) yWc += p.isWheelchair[g]!;

    const coldWcAfter = s.tableWcCount[coldT]! - cWc + yWc;
    const warmWcAfter = s.tableWcCount[warmT]! - yWc + cWc;
    if (coldWcAfter > p.tableWcSlots[coldT]! || warmWcAfter > p.tableWcSlots[warmT]!) {
      return false;
    }

    const coldCountAfter = s.tableMembers[coldT]!.length - chilledBlock.length + youngBlock.length;
    const warmCountAfter = s.tableMembers[warmT]!.length - youngBlock.length + chilledBlock.length;
    if (coldCountAfter > effectiveCapNum(p, coldT, coldWcAfter)) return false;
    if (warmCountAfter > effectiveCapNum(p, warmT, warmWcAfter)) return false;

    // Tentatively unseat both blocks to check keep_apart cleanly
    for (const g of chilledBlock) assignGuest(p, s, g, -1);
    for (const g of youngBlock) assignGuest(p, s, g, -1);

    let ok = true;
    for (const g of chilledBlock) {
      if (!canPlaceGuestOnTable(p, s, g, warmT)) {
        ok = false;
        break;
      }
      assignGuest(p, s, g, warmT);
    }
    if (ok) {
      for (const g of youngBlock) {
        if (!canPlaceGuestOnTable(p, s, g, coldT)) {
          ok = false;
          break;
        }
        assignGuest(p, s, g, coldT);
      }
    }

    if (!ok) {
      for (const g of chilledBlock) assignGuest(p, s, g, coldT);
      for (const g of youngBlock) assignGuest(p, s, g, warmT);
      return false;
    }
    return true;
  };

  for (const coldT of coldTables) {
    // Repeat until no more chilled elder/infant blocks on coldT can be rescued
    let progressed = true;
    while (progressed) {
      progressed = false;
      const members = s.tableMembers[coldT]!;
      // Group unlocked members on coldT by familyIdx
      const byFam = new Map<number, number[]>();
      for (const g of members) {
        if (p.isLocked[g]) continue;
        const f = p.guestFamily[g]!;
        let list = byFam.get(f);
        if (!list) {
          list = [];
          byFam.set(f, list);
        }
        list.push(g);
      }

      // Find a family group on coldT that contains at least one elder or infant
      const chilledCandidates: number[][] = [];
      for (const list of byFam.values()) {
        const sensitive = list.filter((g) => p.isElder[g] || p.isInfant[g]);
        if (sensitive.length === 0) continue;

        // Option A: whole family block on coldT
        chilledCandidates.push(list);

        // Option B: minimal orphan-free sub-block containing sensitive + their mustTogether partners
        if (list.length >= minSub * 2) {
          const subSet = new Set<number>(sensitive);
          // Include mustTogether/caregiver partners in list
          let added = true;
          while (added) {
            added = false;
            for (const g of Array.from(subSet)) {
              for (const edge of p.mustTogether[g]!) {
                if (edge.isCaregiver && !p.config.caregiverBinding) continue;
                if (list.includes(edge.other) && !subSet.has(edge.other)) {
                  subSet.add(edge.other);
                  added = true;
                }
              }
            }
          }
          // Pad to minSub if needed using adults from list
          for (const g of list) {
            if (subSet.size >= minSub) break;
            if (!subSet.has(g)) subSet.add(g);
          }
          const leftBehind = list.length - subSet.size;
          if (subSet.size >= minSub && (leftBehind === 0 || leftBehind >= minSub)) {
            if (subSet.size < list.length) {
              chilledCandidates.push(Array.from(subSet));
            }
          }
        }
      }

      // Prefer smaller/higher-elder-density candidates first to minimize churn, or full block if clean
      chilledCandidates.sort((a, b) => a.length - b.length);

      for (const chilledBlock of chilledCandidates) {
        // 1. Try moving directly into open seats on a warm table
        let moved = false;
        for (const warmT of warmTables) {
          if (canPlaceBlockOnTable(p, s, chilledBlock, warmT)) {
            for (const g of chilledBlock) assignGuest(p, s, g, warmT);
            moved = true;
            break;
          }
        }
        if (moved) {
          progressed = true;
          break;
        }

        // 2. Try swapping with a non-elder/non-infant unlocked family sub-block on a warm table
        for (const warmT of warmTables) {
          const warmMembers = s.tableMembers[warmT]!;
          const warmByFam = new Map<number, number[]>();
          for (const g of warmMembers) {
            if (p.isLocked[g]) continue;
            const f = p.guestFamily[g]!;
            let list = warmByFam.get(f);
            if (!list) {
              list = [];
              warmByFam.set(f, list);
            }
            list.push(g);
          }

          // Collect eligible young blocks on warmT (zero elders/infants, no orphan splits)
          const youngCandidates: number[][] = [];
          for (const list of warmByFam.values()) {
            if (list.some((g) => p.isElder[g] || p.isInfant[g])) continue;
            // Ensure moving whole `list` doesn't orphan a locked member on warmT
            const famOnWarm = warmMembers.filter((g) => p.guestFamily[g] === p.guestFamily[list[0]!]!).length;
            const left = famOnWarm - list.length;
            if (!p.config.noOrphanFamilySplits || left === 0 || left >= minSub) {
              youngCandidates.push(list);
            }
            // Also allow splitting off a non-sensitive sub-block of matching size if >= 2*minSub
            if (list.length >= minSub * 2 && chilledBlock.length < list.length) {
              const sub = list.slice(0, Math.max(minSub, chilledBlock.length));
              const subLeft = famOnWarm - sub.length;
              if (sub.length >= minSub && (subLeft === 0 || subLeft >= minSub)) {
                youngCandidates.push(sub);
              }
            }
          }

          youngCandidates.sort((a, b) => a.length - b.length);
          let swapped = false;
          for (const youngBlock of youngCandidates) {
            if (canSwapBlocks(coldT, chilledBlock, warmT, youngBlock)) {
              swapped = true;
              break;
            }
          }
          if (swapped) {
            moved = true;
            break;
          }
        }
        if (moved) {
          progressed = true;
          break;
        }
      }
    }
  }
}

function packIncrementalRepair(p: SolverProblem, rng: () => number): SolverState {
  const s = createEmptySolverState(p);

  // 1. Pin locked/frozen guests first
  for (let i = 0; i < p.nGuests; i++) {
    const pinT = p.pinnedTable[i]!;
    if (pinT >= 0 && !p.tableDisabled[pinT]) {
      assignGuest(p, s, i, pinT);
    }
  }

  // 2. Restore previous assignments for non-locked guests if still feasible
  for (let i = 0; i < p.nGuests; i++) {
    if (s.guestTable[i]! >= 0) continue;
    const prevT = p.prevTableOfGuest[i]!;
    if (prevT >= 0 && p.tableEditable[prevT]) {
      if (canPlaceGuestOnTable(p, s, i, prevT)) {
        assignGuest(p, s, i, prevT);
      }
    }
  }

  // 3. Collect all unseated guests (late RSVPs, disabled table occupants, newly displaced)
  const unseatedGuests: number[] = [];
  for (let i = 0; i < p.nGuests; i++) {
    if (s.guestTable[i]! < 0) unseatedGuests.push(i);
  }

  if (unseatedGuests.length > 0) {
    const rawBlocks = buildAtomicBlocks(p, unseatedGuests);
    const blocks: number[][] = [];
    for (const b of rawBlocks) {
      const parts = partitionOversizedBlock(p, b);
      for (const part of parts) blocks.push(part);
    }

    // Sort constrained blocks first
    blocks.sort((a, b) => {
      const wca = a.reduce((acc, g) => acc + p.isWheelchair[g]!, 0);
      const wcb = b.reduce((acc, g) => acc + p.isWheelchair[g]!, 0);
      if (wcb !== wca) return wcb - wca;
      const ea = a.reduce((acc, g) => acc + p.isElder[g]!, 0);
      const eb = b.reduce((acc, g) => acc + p.isElder[g]!, 0);
      if (eb !== ea) return eb - ea;
      return b.length - a.length;
    });

    const placeIncrementalBlock = (block: number[]): void => {
      if (tryConsolidateAndPlace(p, s, block, rng)) {
        return;
      }
      const minSub = p.config.noOrphanFamilySplits ? 2 : 1;
      if (block.length >= minSub * 2) {
        const half = Math.ceil(block.length / 2);
        const subs = partitionOversizedBlock(p, block, Math.max(minSub, half));
        if (subs.length > 1) {
          for (const sb of subs) {
            placeIncrementalBlock(sb);
          }
          return;
        }
      }
      if (!p.config.noOrphanFamilySplits && block.length > 1) {
        for (const g of block) {
          tryConsolidateAndPlace(p, s, [g], rng);
        }
      }
    };

    for (const block of blocks) {
      placeIncrementalBlock(block);
    }
  }

  // 4. In thermal-emergency or high-thermal repair modes, rescue chilled elders/infants onto warm tables
  if (p.config.preset === 'heater_emergency' || p.config.weights.thermalPriority >= 85) {
    rescueChilledElderBlocks(p, s);
  }

  rebuildUnseatedList(p, s);
  return s;
}

// Fast local cost evaluation for delta-SA
function tableLocalCost(p: SolverProblem, s: SolverState, t: number): number {
  if (t < 0 || p.tableDisabled[t]) return 0;
  const members = s.tableMembers[t]!;
  const warmth = p.tableWarmth[t]!;
  const noise = p.tableNoise[t]!;
  const threshold = p.config.warmZoneThreshold;

  const wTherm = p.config.weights.thermalPriority / 100;
  const wAcoust = p.config.weights.acousticComfort / 100;
  const wSide = p.config.weights.sideClustering / 100;
  const isRepair = p.config.mode === 'incremental_repair';
  const churnWeight = isRepair
    ? 45 * (p.config.weights.churnResistance / 100)
    : 0;

  let cost = 0;
  let brideCount = 0;
  let groomCount = 0;
  let vegCount = 0;
  let nonVegCount = 0;

  for (let i = 0; i < members.length; i++) {
    const g = members[i]!;
    const elder = p.isElder[g]!;
    const infant = p.isInfant[g]!;

    if (elder || infant) {
      const mult = elder ? 1.0 : 0.7;
      if (warmth < threshold) {
        cost += wTherm * mult * (280 + 7.0 * (threshold - warmth));
      } else {
        cost += wTherm * mult * (100 - warmth) * 0.25;
      }
      if (noise >= 70) {
        cost += wAcoust * mult * (65 + 2.0 * (noise - 70));
      } else {
        cost += wAcoust * mult * noise * 0.35;
      }
    }

    if (churnWeight > 0) {
      const prevT = p.prevTableOfGuest[g]!;
      if (prevT >= 0 && prevT !== t) {
        cost += churnWeight;
      }
    }

    const side = p.guestSide[g]!;
    if (side === 0) brideCount += 1;
    else if (side === 1) groomCount += 1;

    if (p.isPureVeg[g]) vegCount += 1;
    else nonVegCount += 1;
  }

  cost += wSide * 8 * Math.min(brideCount, groomCount);
  if (p.config.pureVegGrouping) {
    cost += 10 * Math.min(vegCount, nonVegCount);
  }

  return cost;
}

function familyLocalCost(p: SolverProblem, s: SolverState, famIdx: number): number {
  const members = p.familyMembers[famIdx]!;
  if (members.length < 2) return 0;

  const wFam = p.config.weights.familyCohesion / 100;
  const maxCap = Math.max(1, p.maxEditableCap);
  const minTablesNeeded = Math.ceil(members.length / maxCap);

  // Count members on each distinct table (small loop, typically 2..13)
  let distinctCount = 0;
  const seenTables: number[] = [];
  const seenCounts: number[] = [];
  let unseatedFam = 0;

  for (let i = 0; i < members.length; i++) {
    const t = s.guestTable[members[i]!]!;
    if (t < 0) {
      unseatedFam += 1;
      continue;
    }
    let found = -1;
    for (let j = 0; j < distinctCount; j++) {
      if (seenTables[j] === t) {
        found = j;
        break;
      }
    }
    if (found >= 0) {
      seenCounts[found] = seenCounts[found]! + 1;
    } else {
      seenTables.push(t);
      seenCounts.push(1);
      distinctCount += 1;
    }
  }

  let cost = 0;
  if (distinctCount > minTablesNeeded) {
    cost += wFam * 28 * (distinctCount - minTablesNeeded);
  }

  const seatedTotal = members.length - unseatedFam;
  if (seatedTotal >= 2) {
    for (let j = 0; j < distinctCount; j++) {
      if (seenCounts[j] === 1) {
        cost += p.config.noOrphanFamilySplits ? 20000 : wFam * 20;
      }
    }
  }

  if (distinctCount > 1 && distinctCount <= 6) {
    let spread = 0;
    for (let a = 0; a < distinctCount; a++) {
      for (let b = a + 1; b < distinctCount; b++) {
        spread += p.distMatrix[seenTables[a]! * p.nTables + seenTables[b]!]!;
      }
    }
    cost += wFam * 1.5 * spread;
  }

  return cost;
}

function unseatedGuestPenalty(p: SolverProblem, g: number): number {
  return (
    5000 +
    p.isWheelchair[g]! * 1200 +
    p.isElder[g]! * 800 +
    p.isInfant[g]! * 400
  );
}

function mustEdgesCostForGuests(
  p: SolverProblem,
  s: SolverState,
  guestsToCheck: number[]
): number {
  // Deduplicate edges touching guestsToCheck using simple pair key
  let cost = 0;
  const seenPairs = new Set<number>();
  for (let i = 0; i < guestsToCheck.length; i++) {
    const g = guestsToCheck[i]!;
    const tg = s.guestTable[g]!;
    const edges = p.mustTogether[g]!;
    for (let e = 0; e < edges.length; e++) {
      const edge = edges[e]!;
      if (edge.isCaregiver && !p.config.caregiverBinding) continue;
      const a = g < edge.other ? g : edge.other;
      const b = g < edge.other ? edge.other : g;
      const key = a * p.nGuests + b;
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);

      const to = s.guestTable[edge.other]!;
      if (tg < 0 || to < 0) {
        cost += 600;
      } else if (tg !== to) {
        cost += 750 + 20 * p.distMatrix[tg * p.nTables + to]!;
      }
    }
  }
  return cost;
}

function computeFullCost(p: SolverProblem, s: SolverState): number {
  let cost = 0;
  for (let t = 0; t < p.nTables; t++) {
    cost += tableLocalCost(p, s, t);
  }
  for (let f = 0; f < p.familyMembers.length; f++) {
    cost += familyLocalCost(p, s, f);
  }
  for (let g = 0; g < p.nGuests; g++) {
    if (s.guestTable[g]! < 0) {
      cost += unseatedGuestPenalty(p, g);
    }
    const tg = s.guestTable[g]!;
    const edges = p.mustTogether[g]!;
    for (let e = 0; e < edges.length; e++) {
      const edge = edges[e]!;
      if (g > edge.other) continue;
      if (edge.isCaregiver && !p.config.caregiverBinding) continue;
      const to = s.guestTable[edge.other]!;
      if (tg < 0 || to < 0) cost += 600;
      else if (tg !== to) cost += 750 + 20 * p.distMatrix[tg * p.nTables + to]!;
    }
  }
  return cost;
}

function runSimulatedAnnealing(
  p: SolverProblem,
  s: SolverState,
  rng: () => number,
  timeBudgetMs: number
): { state: SolverState; iterations: number } {
  const nEd = p.editableTables.length;
  if (p.nGuests === 0 || nEd === 0) {
    return { state: s, iterations: 0 };
  }

  // Collect unlocked guests that are either unseated or on editable tables
  const movableGuests: number[] = [];
  for (let g = 0; g < p.nGuests; g++) {
    if (p.isLocked[g]) continue;
    const t = s.guestTable[g]!;
    if (t < 0 || p.tableEditable[t]) {
      movableGuests.push(g);
    }
  }
  if (movableGuests.length === 0) {
    return { state: s, iterations: 0 };
  }

  const isRepair = p.config.mode === 'incremental_repair';
  // Deterministic iteration count so same seed + state runs identical iteration sequence;
  // wall-clock check every 250 iterations acts strictly as an upper time-budget ceiling.
  const maxIters = isRepair
    ? Math.min(35000, Math.max(3000, Math.floor(timeBudgetMs * 25)))
    : Math.min(60000, Math.max(4000, Math.floor(timeBudgetMs * 40)));

  const tStart = isRepair ? 15 : 70;
  const tEnd = isRepair ? 0.1 : 0.2;
  const logRatio = Math.log(tEnd / tStart);

  let currentCost = computeFullCost(p, s);
  let bestCost = currentCost;
  let bestGuestTable = new Int32Array(s.guestTable);

  const startMs = performance.now();
  let itersDone = 0;

  // Helper to evaluate local cost of a small set of tables, families, and guests
  const evalAffected = (
    tables: number[],
    families: number[],
    guests: number[]
  ): number => {
    let c = 0;
    for (let i = 0; i < tables.length; i++) {
      c += tableLocalCost(p, s, tables[i]!);
    }
    for (let i = 0; i < families.length; i++) {
      c += familyLocalCost(p, s, families[i]!);
    }
    c += mustEdgesCostForGuests(p, s, guests);
    for (let i = 0; i < guests.length; i++) {
      const g = guests[i]!;
      if (s.guestTable[g]! < 0) c += unseatedGuestPenalty(p, g);
    }
    return c;
  };

  for (let iter = 0; iter < maxIters; iter++) {
    if ((iter & 255) === 0 && iter > 0) {
      if (performance.now() - startMs >= timeBudgetMs) {
        break;
      }
    }
    itersDone = iter + 1;
    const T = tStart * Math.exp((logRatio * iter) / maxIters);

    const hasUnseated = s.unseated.length > 0;
    const r = rng();

    // Choose neighborhood move:
    // 1. Single-guest move to open seat (or seat unseated)
    // 2. Single-guest swap between two tables
    // 3. Atomic family-block move/swap between two tables
    // 4. 2-step ejection chain
    if (hasUnseated && r < 0.35) {
      // Try seating an unseated guest (or whole unseated family sub-block when noOrphanFamilySplits is ON)
      const u = s.unseated[Math.floor(rng() * s.unseated.length)]!;
      if (!p.isLocked[u]) {
        const fU = p.guestFamily[u]!;
        const unseatedSameFam = p.config.noOrphanFamilySplits
          ? s.unseated.filter((x) => !p.isLocked[x] && p.guestFamily[x] === fU)
          : [u];
        const blockToSeat =
          unseatedSameFam.length >= 2 && unseatedSameFam.length <= 4
            ? unseatedSameFam
            : [u];
        const t2 = p.editableTables[Math.floor(rng() * nEd)]!;
        if (canPlaceBlockOnTable(p, s, blockToSeat, t2)) {
          const before = evalAffected([t2], [fU], blockToSeat);
          for (const bg of blockToSeat) assignGuest(p, s, bg, t2);
          const after = evalAffected([t2], [fU], blockToSeat);
          const delta = after - before;
          if (delta <= 0 || rng() < Math.exp(-delta / T)) {
            for (const bg of blockToSeat) removeFromUnseated(s, bg);
            currentCost += delta;
            if (currentCost < bestCost) {
              bestCost = currentCost;
              bestGuestTable = new Int32Array(s.guestTable);
            }
          } else {
            for (const bg of blockToSeat) assignGuest(p, s, bg, -1);
          }
          continue;
        }
      }
    }

    if ((hasUnseated && r < 0.65) || (!hasUnseated && r < 0.14)) {
      // Move 4: 2-step ejection chain (shift v: t1 -> t2, then u: t0/unseated -> t1)
      let u = -1;
      let t0 = -1;
      if (hasUnseated) {
        u = s.unseated[Math.floor(rng() * s.unseated.length)]!;
      } else {
        u = movableGuests[Math.floor(rng() * movableGuests.length)]!;
        t0 = s.guestTable[u]!;
      }
      if (u >= 0 && !p.isLocked[u]) {
        const t1 = p.editableTables[Math.floor(rng() * nEd)]!;
        if (t1 !== t0 && s.tableMembers[t1]!.length > 0) {
          const m1 = s.tableMembers[t1]!;
          const v = m1[Math.floor(rng() * m1.length)]!;
          if (!p.isLocked[v]) {
            const t2 = p.editableTables[Math.floor(rng() * nEd)]!;
            if (t2 !== t1 && t2 !== t0 && canPlaceGuestOnTable(p, s, v, t2)) {
              // Temporarily execute v: t1 -> t2, check if u fits on t1
              const tablesSet = new Set<number>([t1, t2]);
              if (t0 >= 0) tablesSet.add(t0);
              const famsSet = new Set<number>([p.guestFamily[u]!, p.guestFamily[v]!]);
              const tList = Array.from(tablesSet);
              const fList = Array.from(famsSet);
              const gList = [u, v];

              const before = evalAffected(tList, fList, gList);
              assignGuest(p, s, v, t2);
              if (canPlaceGuestOnTable(p, s, u, t1)) {
                assignGuest(p, s, u, t1);
                const after = evalAffected(tList, fList, gList);
                const delta = after - before;
                if (delta <= 0 || rng() < Math.exp(-delta / T)) {
                  if (t0 < 0) removeFromUnseated(s, u);
                  currentCost += delta;
                  if (currentCost < bestCost) {
                    bestCost = currentCost;
                    bestGuestTable = new Int32Array(s.guestTable);
                  }
                } else {
                  assignGuest(p, s, u, t0);
                  assignGuest(p, s, v, t1);
                }
              } else {
                assignGuest(p, s, v, t1);
              }
            }
          }
        }
      }
      continue;
    }

    if (r < 0.48) {
      // Move 1: Single-guest move to open seat
      const g = movableGuests[Math.floor(rng() * movableGuests.length)]!;
      const t1 = s.guestTable[g]!;
      const t2 = p.editableTables[Math.floor(rng() * nEd)]!;
      if (t1 === t2) continue;
      if (!canPlaceGuestOnTable(p, s, g, t2)) continue;

      const tList = t1 >= 0 ? [t1, t2] : [t2];
      const fList = [p.guestFamily[g]!];
      const before = evalAffected(tList, fList, [g]);
      assignGuest(p, s, g, t2);
      const after = evalAffected(tList, fList, [g]);
      const delta = after - before;

      if (delta <= 0 || rng() < Math.exp(-delta / T)) {
        if (t1 < 0) removeFromUnseated(s, g);
        currentCost += delta;
        if (currentCost < bestCost) {
          bestCost = currentCost;
          bestGuestTable = new Int32Array(s.guestTable);
        }
      } else {
        assignGuest(p, s, g, t1);
      }
    } else if (r < 0.85 || nEd < 2) {
      // Move 2: Single-guest swap between two tables
      if (nEd < 2) continue;
      const t1 = p.editableTables[Math.floor(rng() * nEd)]!;
      const t2 = p.editableTables[Math.floor(rng() * nEd)]!;
      if (t1 === t2) continue;
      const m1 = s.tableMembers[t1]!;
      const m2 = s.tableMembers[t2]!;
      if (m1.length === 0 || m2.length === 0) continue;

      const g1 = m1[Math.floor(rng() * m1.length)]!;
      const g2 = m2[Math.floor(rng() * m2.length)]!;
      if (p.isLocked[g1] || p.isLocked[g2]) continue;

      // Check post-swap capacity & wheelchair slots
      const wc1After = s.tableWcCount[t1]! - p.isWheelchair[g1]! + p.isWheelchair[g2]!;
      const wc2After = s.tableWcCount[t2]! - p.isWheelchair[g2]! + p.isWheelchair[g1]!;
      if (wc1After > p.tableWcSlots[t1]! || wc2After > p.tableWcSlots[t2]!) continue;
      if (m1.length > effectiveCapNum(p, t1, wc1After)) continue;
      if (m2.length > effectiveCapNum(p, t2, wc2After)) continue;

      const tList = [t1, t2];
      const fList =
        p.guestFamily[g1]! === p.guestFamily[g2]!
          ? [p.guestFamily[g1]!]
          : [p.guestFamily[g1]!, p.guestFamily[g2]!];
      const before = evalAffected(tList, fList, [g1, g2]);

      // Swap tentatively
      assignGuest(p, s, g1, -1);
      assignGuest(p, s, g2, t1);
      const g1Ok = canPlaceGuestOnTable(p, s, g1, t2);
      // Also verify g2 on t1 keepApart
      let g2Ok = true;
      if (g1Ok) {
        const ka2 = p.keepApart[g2]!;
        for (let k = 0; k < ka2.length; k++) {
          const edge = ka2[k]!;
          const ot = edge.other === g1 ? t2 : s.guestTable[edge.other]!;
          if (ot < 0) continue;
          if (ot === t1 || (p.config.proximityKeepApart && p.distMatrix[t1 * p.nTables + ot]! < edge.minDist)) {
            g2Ok = false;
            break;
          }
        }
      }
      if (!g1Ok || !g2Ok) {
        assignGuest(p, s, g2, t2);
        assignGuest(p, s, g1, t1);
        continue;
      }
      assignGuest(p, s, g1, t2);

      const after = evalAffected(tList, fList, [g1, g2]);
      const delta = after - before;
      if (delta <= 0 || rng() < Math.exp(-delta / T)) {
        currentCost += delta;
        if (currentCost < bestCost) {
          bestCost = currentCost;
          bestGuestTable = new Int32Array(s.guestTable);
        }
      } else {
        assignGuest(p, s, g1, -1);
        assignGuest(p, s, g2, t2);
        assignGuest(p, s, g1, t1);
      }
    } else {
      // Move 3: Atomic family-block move/swap between two tables
      if (nEd < 2) continue;
      const t1 = p.editableTables[Math.floor(rng() * nEd)]!;
      const t2 = p.editableTables[Math.floor(rng() * nEd)]!;
      if (t1 === t2 || s.tableMembers[t1]!.length === 0) continue;

      const m1 = s.tableMembers[t1]!;
      const seedG = m1[Math.floor(rng() * m1.length)]!;
      const fam1 = p.guestFamily[seedG]!;
      const block1: number[] = [];
      for (const g of m1) {
        if (!p.isLocked[g] && p.guestFamily[g]! === fam1) {
          block1.push(g);
        }
      }
      if (block1.length < 2) continue;

      // Case A: Move whole block1 to open seats on t2
      if (canPlaceBlockOnTable(p, s, block1, t2)) {
        const before = evalAffected([t1, t2], [fam1], block1);
        for (const g of block1) assignGuest(p, s, g, t2);
        const after = evalAffected([t1, t2], [fam1], block1);
        const delta = after - before;
        if (delta <= 0 || rng() < Math.exp(-delta / T)) {
          currentCost += delta;
          if (currentCost < bestCost) {
            bestCost = currentCost;
            bestGuestTable = new Int32Array(s.guestTable);
          }
        } else {
          for (const g of block1) assignGuest(p, s, g, t1);
        }
        continue;
      }

      // Case B: Swap block1 with a same-sized unlocked family block (or subset) on t2
      const m2 = s.tableMembers[t2]!;
      const block2Candidates: number[] = [];
      if (m2.length > 0) {
        const seedG2 = m2[Math.floor(rng() * m2.length)]!;
        const fam2 = p.guestFamily[seedG2]!;
        for (const g of m2) {
          if (!p.isLocked[g] && p.guestFamily[g]! === fam2) {
            block2Candidates.push(g);
          }
        }
      }
      if (block2Candidates.length === 0 || block2Candidates.length > block1.length + 1) continue;

      const block2 = block2Candidates;
      const famsSet = new Set<number>([fam1]);
      for (const g of block2) famsSet.add(p.guestFamily[g]!);
      const fList = Array.from(famsSet);
      const allMoved = [...block1, ...block2];
      const before = evalAffected([t1, t2], fList, allMoved);

      for (const g of block1) assignGuest(p, s, g, -1);
      for (const g of block2) assignGuest(p, s, g, -1);

      let feasible = true;
      for (const g of block1) {
        if (!canPlaceGuestOnTable(p, s, g, t2)) {
          feasible = false;
          break;
        }
        assignGuest(p, s, g, t2);
      }
      if (feasible) {
        for (const g of block2) {
          if (!canPlaceGuestOnTable(p, s, g, t1)) {
            feasible = false;
            break;
          }
          assignGuest(p, s, g, t1);
        }
      }

      if (!feasible) {
        for (const g of block1) assignGuest(p, s, g, t1);
        for (const g of block2) assignGuest(p, s, g, t2);
        continue;
      }

      const after = evalAffected([t1, t2], fList, allMoved);
      const delta = after - before;
      if (delta <= 0 || rng() < Math.exp(-delta / T)) {
        currentCost += delta;
        if (currentCost < bestCost) {
          bestCost = currentCost;
          bestGuestTable = new Int32Array(s.guestTable);
        }
      } else {
        for (const g of block1) assignGuest(p, s, g, t1);
        for (const g of block2) assignGuest(p, s, g, t2);
      }
    }
  }

  // Restore best assignment discovered
  const restored = createEmptySolverState(p);
  for (let g = 0; g < p.nGuests; g++) {
    const t = bestGuestTable[g]!;
    if (t >= 0) {
      assignGuest(p, restored, g, t);
    }
  }
  rebuildUnseatedList(p, restored);
  return { state: restored, iterations: itersDone };
}

function solverStateToAssignments(
  p: SolverProblem,
  s: SolverState
): { assignments: Record<string, string>; unseatedGuestIds: string[] } {
  const assignments: Record<string, string> = {};
  const unseatedGuestIds: string[] = [];
  for (let g = 0; g < p.nGuests; g++) {
    const t = s.guestTable[g]!;
    const gid = p.guests[g]!.id;
    if (t >= 0) {
      assignments[gid] = p.tables[t]!.id;
    } else {
      unseatedGuestIds.push(gid);
    }
  }
  return { assignments, unseatedGuestIds };
}

export function solveSeating(
  state: EventState,
  options?: {
    seed?: number;
    mode?: SolverConfig['mode'];
    timeBudgetMs?: number;
    previousAssignments?: Record<string, string>;
  }
): SolveResult {
  const t0 = performance.now();
  const seed = options?.seed ?? 101;
  const rng = createMulberry32(seed);
  const { problem, prevAssignments } = buildProblem(
    state,
    options?.mode,
    options?.previousAssignments
  );

  const timeBudgetMs = Math.max(
    10,
    options?.timeBudgetMs ?? problem.config.timeBudgetMs
  );

  const initialState =
    problem.config.mode === 'incremental_repair'
      ? packIncrementalRepair(problem, rng)
      : packFreshGlobal(problem, rng);

  const { state: finalState, iterations } = runSimulatedAnnealing(
    problem,
    initialState,
    rng,
    timeBudgetMs
  );

  const { assignments, unseatedGuestIds } = solverStateToAssignments(
    problem,
    finalState
  );

  const { score, violations } = evaluatePlan(
    problem.state,
    assignments,
    prevAssignments
  );

  const prevEval =
    Object.keys(prevAssignments).length > 0
      ? evaluatePlan(problem.state, prevAssignments, prevAssignments).score.totalScore
      : 0;

  const diff = computeSolveDiff(
    problem.guests,
    problem.tables,
    prevAssignments,
    assignments,
    prevEval,
    score.totalScore
  );

  const durationMs = Math.round((performance.now() - t0) * 100) / 100;

  return {
    assignments,
    unseatedGuestIds,
    score,
    violations,
    diff,
    meta: {
      durationMs,
      iterations,
      workersUsed: 1,
      winningSeed: seed,
    },
  };
}

function isBetterResult(candidate: SolveResult, best: SolveResult): boolean {
  if (candidate.score.hardViolationCount !== best.score.hardViolationCount) {
    return candidate.score.hardViolationCount < best.score.hardViolationCount;
  }
  if (candidate.unseatedGuestIds.length !== best.unseatedGuestIds.length) {
    return candidate.unseatedGuestIds.length < best.unseatedGuestIds.length;
  }
  if (candidate.score.totalScore !== best.score.totalScore) {
    return candidate.score.totalScore > best.score.totalScore;
  }
  return candidate.score.eldersInWarmZone > best.score.eldersInWarmZone;
}

export function solveMultiStart(
  state: EventState,
  options?: { workers?: number; seeds?: number[] }
): SolveResult {
  const t0 = performance.now();
  const workerCount = Math.max(
    1,
    Math.min(6, options?.workers ?? state.config.parallelWorkers)
  );
  const baseSeeds = options?.seeds ?? [...DEFAULT_MULTI_START_SEEDS];
  const seeds = baseSeeds.slice(0, workerCount);
  if (seeds.length === 0) seeds.push(101);

  const totalBudget = Math.max(40, state.config.timeBudgetMs);
  const perWorkerBudget = Math.max(25, Math.floor((totalBudget * 0.9) / seeds.length));

  let bestResult: SolveResult | null = null;
  let totalIterations = 0;

  for (const seed of seeds) {
    const result = solveSeating(state, {
      seed,
      timeBudgetMs: perWorkerBudget,
    });
    totalIterations += result.meta.iterations;
    if (!bestResult || isBetterResult(result, bestResult)) {
      bestResult = result;
    }
  }

  const winner = bestResult!;
  const totalDurationMs = Math.round((performance.now() - t0) * 100) / 100;

  return {
    ...winner,
    meta: {
      durationMs: totalDurationMs,
      iterations: totalIterations,
      workersUsed: seeds.length,
      winningSeed: winner.meta.winningSeed,
    },
  };
}
