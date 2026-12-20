import type {
  EventState,
  Guest,
  MoveRecord,
  ScoreBreakdown,
  SolveDiff,
  Table,
  Violation,
} from './types.js';
import { recomputeVenueThermals } from './thermal.js';
import { validateAssignment } from './validator.js';

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function isElderGuest(guest: Guest): boolean {
  return guest.ageGroup === 'elder' || guest.tags.includes('elderly');
}

function isInfantGuest(guest: Guest): boolean {
  return guest.ageGroup === 'infant' || guest.tags.includes('infant');
}

export function withFreshThermals(state: EventState): EventState {
  const needsRecompute =
    state.heaters.length > 0 ||
    state.draughtZones.length > 0 ||
    state.tables.some(
      (t) => !Number.isFinite(t.warmthScore) || !Number.isFinite(t.noiseScore)
    );
  if (!needsRecompute) {
    return state;
  }
  return {
    ...state,
    tables: recomputeVenueThermals(
      state.tables,
      state.heaters,
      state.draughtZones,
      state.djZone
    ),
  };
}

export function evaluatePlan(
  state: EventState,
  assignments: Record<string, string>,
  previousAssignments?: Record<string, string>
): { score: ScoreBreakdown; violations: Violation[] } {
  const evalState = withFreshThermals(state);
  const prev = previousAssignments ?? evalState.currentPlan.assignments;
  const violations = validateAssignment(evalState, assignments, prev);

  const tableById = new Map<string, Table>();
  let maxActiveCapacity = 0;
  for (const table of evalState.tables) {
    tableById.set(table.id, table);
    if (!table.isDisabled && table.capacity > maxActiveCapacity) {
      maxActiveCapacity = table.capacity;
    }
  }

  const threshold = evalState.config.warmZoneThreshold;
  let totalElders = 0;
  let eldersInWarmZone = 0;

  let thermalWeightedSum = 0;
  let thermalWeightTotal = 0;
  let acousticWeightedSum = 0;
  let acousticWeightTotal = 0;

  const familyGroups = new Map<string, Guest[]>();
  const guestById = new Map<string, Guest>();
  const tableSideCounts = new Map<string, { bride: number; groom: number }>();

  for (const guest of evalState.guests) {
    guestById.set(guest.id, guest);
    const famList = familyGroups.get(guest.familyId);
    if (famList) {
      famList.push(guest);
    } else {
      familyGroups.set(guest.familyId, [guest]);
    }

    const assignedTableId = assignments[guest.id];
    const table = assignedTableId !== undefined ? tableById.get(assignedTableId) : undefined;
    const isSeatedActive = table !== undefined && !table.isDisabled;

    const elder = isElderGuest(guest);
    const infant = isInfantGuest(guest);

    if (elder) {
      totalElders += 1;
      if (isSeatedActive && table.warmthScore >= threshold) {
        eldersInWarmZone += 1;
      }
    }

    if (elder || infant) {
      const tWeight = elder ? 1.0 : 0.8;
      const aWeight = elder ? 1.0 : 0.6;
      thermalWeightTotal += tWeight;
      acousticWeightTotal += aWeight;

      if (isSeatedActive) {
        const warmth = table.warmthScore;
        const tScore =
          warmth >= threshold
            ? 85 + 15 * ((warmth - threshold) / Math.max(1, 100 - threshold))
            : Math.max(0, 60 * (warmth / Math.max(1, threshold)));
        thermalWeightedSum += tWeight * tScore;

        const noise = table.noiseScore;
        const aScore =
          noise >= 70
            ? Math.max(0, (100 - noise) * 0.5)
            : clamp(100 - noise * 0.6, 0, 100);
        acousticWeightedSum += aWeight * aScore;
      }
    }

    if (isSeatedActive && (guest.side === 'bride' || guest.side === 'groom')) {
      let counts = tableSideCounts.get(table.id);
      if (!counts) {
        counts = { bride: 0, groom: 0 };
        tableSideCounts.set(table.id, counts);
      }
      if (guest.side === 'bride') {
        counts.bride += 1;
      } else {
        counts.groom += 1;
      }
    }
  }

  const thermalScore =
    thermalWeightTotal === 0
      ? 100
      : clamp(round2(thermalWeightedSum / Math.max(1e-9, thermalWeightTotal)), 0, 100);

  const acousticScore =
    acousticWeightTotal === 0
      ? 100
      : clamp(round2(acousticWeightedSum / Math.max(1e-9, acousticWeightTotal)), 0, 100);

  let familyScoreSum = 0;
  let familyEvalCount = 0;

  for (const members of familyGroups.values()) {
    if (members.length < 2) continue;
    familyEvalCount += 1;

    const countsByTable = new Map<string, number>();
    let seatedCount = 0;
    for (const m of members) {
      const tid = assignments[m.id];
      const t = tid !== undefined ? tableById.get(tid) : undefined;
      if (t && !t.isDisabled) {
        seatedCount += 1;
        countsByTable.set(t.id, (countsByTable.get(t.id) ?? 0) + 1);
      }
    }

    let maxOnTable = 0;
    let orphanCount = 0;
    for (const c of countsByTable.values()) {
      if (c > maxOnTable) maxOnTable = c;
      if (c === 1 && seatedCount >= 2) orphanCount += 1;
    }

    const idealMax =
      maxActiveCapacity > 0
        ? Math.min(members.length, maxActiveCapacity)
        : members.length;
    const concentration = Math.min(1, maxOnTable / Math.max(1, idealMax));
    const seatedRatio = seatedCount / Math.max(1, members.length);
    let famScore = concentration * seatedRatio * 100;

    if (evalState.config.noOrphanFamilySplits && orphanCount > 0) {
      famScore = Math.max(0, famScore - orphanCount * 20);
    }
    familyScoreSum += famScore;
  }

  for (const constraint of evalState.constraints) {
    if (
      constraint.type === 'must_sit_together' ||
      (constraint.type === 'caregiver_pair' && evalState.config.caregiverBinding)
    ) {
      if (!guestById.has(constraint.guestAId) || !guestById.has(constraint.guestBId)) {
        continue;
      }
      familyEvalCount += 1;
      const tA = assignments[constraint.guestAId];
      const tB = assignments[constraint.guestBId];
      const tableA = tA !== undefined ? tableById.get(tA) : undefined;
      const tableB = tB !== undefined ? tableById.get(tB) : undefined;
      if (tableA && !tableA.isDisabled && tableB && tableA.id === tableB.id) {
        familyScoreSum += 100;
      }
    }
  }

  const familyScore =
    familyEvalCount === 0
      ? 100
      : clamp(round2(familyScoreSum / Math.max(1, familyEvalCount)), 0, 100);

  const prevEntries = Object.entries(prev).filter(([gid]) => guestById.has(gid));
  let stabilityScore = 100;
  if (prevEntries.length > 0) {
    let unchanged = 0;
    for (const [gid, tid] of prevEntries) {
      if (assignments[gid] === tid) {
        unchanged += 1;
      }
    }
    stabilityScore = clamp(
      Math.round((unchanged / Math.max(1, prevEntries.length)) * 1000) / 10,
      0,
      100
    );
  }

  let sideSum = 0;
  let sideTableCount = 0;
  for (const counts of tableSideCounts.values()) {
    const totalSide = counts.bride + counts.groom;
    if (totalSide < 2) continue;
    sideTableCount += 1;
    const minority = Math.min(counts.bride, counts.groom);
    const purity = 1 - minority / (totalSide / 2);
    sideSum += clamp(purity * 100, 0, 100);
  }
  const sideScore =
    sideTableCount === 0 ? 100 : clamp(round2(sideSum / sideTableCount), 0, 100);

  let hardViolationCount = 0;
  let softViolationCount = 0;
  for (const v of violations) {
    if (v.severity === 'hard') {
      hardViolationCount += 1;
    } else {
      softViolationCount += 1;
    }
  }

  const w = evalState.config.weights;
  const wTherm = Math.max(0, w.thermalPriority);
  const wFam = Math.max(0, w.familyCohesion);
  const wAcoust = Math.max(0, w.acousticComfort);
  const wStab = prevEntries.length > 0 ? Math.max(0, w.churnResistance) : 0;
  const wSide = Math.max(0, w.sideClustering);
  const wTotal = Math.max(1, wTherm + wFam + wAcoust + wStab + wSide);

  const weightedBase =
    (wTherm * thermalScore +
      wFam * familyScore +
      wAcoust * acousticScore +
      wStab * stabilityScore +
      wSide * sideScore) /
    wTotal;

  const penalty = hardViolationCount * 15 + softViolationCount * 1.5;
  const totalScore = clamp(round2(weightedBase - penalty), 0, 100);

  return {
    score: {
      totalScore,
      thermalScore,
      familyScore,
      acousticScore,
      stabilityScore,
      eldersInWarmZone,
      totalElders,
      hardViolationCount,
      softViolationCount,
    },
    violations,
  };
}

export function computeSolveDiff(
  guests: Guest[],
  tables: Table[],
  prevAssignments: Record<string, string>,
  nextAssignments: Record<string, string>,
  prevScore: number,
  nextScore: number
): SolveDiff {
  const addedGuestIds: string[] = [];
  const movedGuests: MoveRecord[] = [];
  const unseatedGuestIds: string[] = [];
  const guestIdSet = new Set<string>();

  for (const guest of guests) {
    guestIdSet.add(guest.id);
    const fromTableId = prevAssignments[guest.id] ?? null;
    const toTableId = nextAssignments[guest.id] ?? null;

    if (fromTableId === null && toTableId !== null) {
      addedGuestIds.push(guest.id);
    }
    if (toTableId === null) {
      unseatedGuestIds.push(guest.id);
    }
    if (fromTableId !== toTableId) {
      movedGuests.push({
        guestId: guest.id,
        guestName: guest.name,
        fromTableId,
        toTableId,
      });
    }
  }

  const prevEntries = Object.entries(prevAssignments).filter(([gid]) =>
    guestIdSet.has(gid)
  );
  let stabilityPercentage = 100;
  if (prevEntries.length > 0) {
    let unchanged = 0;
    for (const [gid, prevTid] of prevEntries) {
      if (nextAssignments[gid] === prevTid) {
        unchanged += 1;
      }
    }
    stabilityPercentage = clamp(
      Math.round((unchanged / Math.max(1, prevEntries.length)) * 1000) / 10,
      0,
      100
    );
  }

  const prevTableGuests = new Map<string, Set<string>>();
  const nextTableGuests = new Map<string, Set<string>>();
  for (const [gid, tid] of Object.entries(prevAssignments)) {
    let set = prevTableGuests.get(tid);
    if (!set) {
      set = new Set<string>();
      prevTableGuests.set(tid, set);
    }
    set.add(gid);
  }
  for (const [gid, tid] of Object.entries(nextAssignments)) {
    let set = nextTableGuests.get(tid);
    if (!set) {
      set = new Set<string>();
      nextTableGuests.set(tid, set);
    }
    set.add(gid);
  }

  let tablesUnaffected = 0;
  for (const table of tables) {
    const pSet = prevTableGuests.get(table.id);
    const nSet = nextTableGuests.get(table.id);
    const pSize = pSet?.size ?? 0;
    const nSize = nSet?.size ?? 0;
    if (pSize !== nSize) continue;
    if (pSize === 0) {
      tablesUnaffected += 1;
      continue;
    }
    let identical = true;
    if (pSet && nSet) {
      for (const gid of pSet) {
        if (!nSet.has(gid)) {
          identical = false;
          break;
        }
      }
    }
    if (identical) {
      tablesUnaffected += 1;
    }
  }

  const safePrev = Number.isFinite(prevScore) ? prevScore : 0;
  const safeNext = Number.isFinite(nextScore) ? nextScore : 0;

  return {
    addedGuestIds,
    movedGuests,
    unseatedGuestIds,
    stabilityPercentage,
    tablesUnaffected,
    totalTables: tables.length,
    scoreDelta: round2(safeNext - safePrev),
  };
}
