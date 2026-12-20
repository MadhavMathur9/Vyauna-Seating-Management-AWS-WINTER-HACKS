import { tableDistance } from './thermal.js';
import type {
  Constraint,
  EventState,
  Guest,
  SolverConfig,
  Table,
  ValidationResult,
  Violation,
} from './types.js';

class DisjointSetUnion {
  private readonly parent = new Map<string, string>();
  private readonly rank = new Map<string, number>();

  find(x: string): string {
    let p = this.parent.get(x);
    if (p === undefined) {
      this.parent.set(x, x);
      this.rank.set(x, 0);
      return x;
    }
    if (p !== x) {
      p = this.find(p);
      this.parent.set(x, p);
    }
    return p;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) {
      return;
    }
    const rankA = this.rank.get(ra) ?? 0;
    const rankB = this.rank.get(rb) ?? 0;
    if (rankA < rankB) {
      this.parent.set(ra, rb);
    } else if (rankA > rankB) {
      this.parent.set(rb, ra);
    } else {
      this.parent.set(rb, ra);
      this.rank.set(ra, rankA + 1);
    }
  }

  connected(a: string, b: string): boolean {
    return this.find(a) === this.find(b);
  }
}

function pairKey(a: string, b: string): string {
  return a <= b ? `${a}\0${b}` : `${b}\0${a}`;
}

function isElderOrInfant(guest: Guest): boolean {
  return (
    guest.ageGroup === 'elder' ||
    guest.ageGroup === 'infant' ||
    guest.tags.includes('elderly') ||
    guest.tags.includes('infant')
  );
}

function isElder(guest: Guest): boolean {
  return guest.ageGroup === 'elder' || guest.tags.includes('elderly');
}

function findShortestChain(
  startId: string,
  targetId: string,
  adj: Map<string, Set<string>>,
): string[] {
  if (startId === targetId) {
    return [startId];
  }
  const visited = new Set<string>([startId]);
  const parent = new Map<string, string>();
  const queue: string[] = [startId];
  let head = 0;

  while (head < queue.length) {
    const curr = queue[head++]!;
    const neighbors = adj.get(curr);
    if (!neighbors) {
      continue;
    }
    for (const next of neighbors) {
      if (visited.has(next)) {
        continue;
      }
      visited.add(next);
      parent.set(next, curr);
      if (next === targetId) {
        const path: string[] = [targetId];
        let step = targetId;
        while (parent.has(step)) {
          step = parent.get(step)!;
          path.push(step);
        }
        path.reverse();
        return path;
      }
      queue.push(next);
    }
  }

  return [startId, targetId];
}

/**
 * Normalizes guest pairs to [minId, maxId], deduplicates identical constraints,
 * drops self-loops, and flags direct binding vs keep_apart contradictions.
 */
export function canonicalizeConstraints(
  constraints: Constraint[],
  validGuestIds?: Set<string>,
): { canonical: Constraint[]; violations: Violation[] } {
  const dedupMap = new Map<string, Constraint>();
  const violations: Violation[] = [];
  const pairTypes = new Map<
    string,
    { minId: string; maxId: string; hasBinding: boolean; hasKeepApart: boolean; bindingNames: string[] }
  >();

  for (const c of constraints) {
    if (
      validGuestIds &&
      (!validGuestIds.has(c.guestAId) || !validGuestIds.has(c.guestBId))
    ) {
      continue;
    }

    if (c.guestAId === c.guestBId) {
      const isKeepApart = c.type === 'keep_apart';
      violations.push({
        id: `self-loop-${c.id}`,
        severity: isKeepApart ? 'hard' : 'soft',
        code: 'TRANSITIVE_CYCLE',
        message: isKeepApart
          ? `Impossible self-loop keep_apart constraint on guest ${c.guestAId}.`
          : `Dropped redundant self-loop ${c.type} constraint on guest ${c.guestAId}.`,
        affectedGuestIds: [c.guestAId],
        affectedTableIds: [],
        suggestedFix: `Remove self-loop constraint ${c.id}.`,
      });
      continue;
    }

    const [minId, maxId] =
      c.guestAId <= c.guestBId
        ? [c.guestAId, c.guestBId]
        : [c.guestBId, c.guestAId];

    const dedupKey = `${minId}\0${maxId}\0${c.type}`;
    const existing = dedupMap.get(dedupKey);
    if (existing) {
      if (
        c.type === 'keep_apart' &&
        c.minTableDistance !== undefined &&
        (existing.minTableDistance === undefined ||
          c.minTableDistance > existing.minTableDistance)
      ) {
        existing.minTableDistance = c.minTableDistance;
      }
      if (!existing.reason && c.reason) {
        existing.reason = c.reason;
      }
    } else {
      dedupMap.set(dedupKey, {
        ...c,
        guestAId: minId,
        guestBId: maxId,
      });
    }

    const pKey = `${minId}\0${maxId}`;
    let entry = pairTypes.get(pKey);
    if (!entry) {
      entry = {
        minId,
        maxId,
        hasBinding: false,
        hasKeepApart: false,
        bindingNames: [],
      };
      pairTypes.set(pKey, entry);
    }
    if (c.type === 'keep_apart') {
      entry.hasKeepApart = true;
    } else {
      entry.hasBinding = true;
      if (!entry.bindingNames.includes(c.type)) {
        entry.bindingNames.push(c.type);
      }
    }
  }

  for (const entry of pairTypes.values()) {
    if (entry.hasBinding && entry.hasKeepApart) {
      violations.push({
        id: `direct-contradiction-${entry.minId}-${entry.maxId}`,
        severity: 'hard',
        code: 'TRANSITIVE_CYCLE',
        message: `Direct constraint contradiction between ${entry.minId} and ${entry.maxId}: ${entry.bindingNames.join('/')} conflicts with keep_apart.`,
        affectedGuestIds: [entry.minId, entry.maxId],
        affectedTableIds: [],
        suggestedFix: `Remove either ${entry.bindingNames.join('/')} or keep_apart between ${entry.minId} and ${entry.maxId}.`,
      });
    }
  }

  return {
    canonical: Array.from(dedupMap.values()),
    violations,
  };
}

/**
 * Computes effective seat capacity for a table after applying wheelchairSpaceBuffer.
 */
export function getEffectiveCapacity(
  table: Table,
  wheelchairCount: number,
  config: SolverConfig,
): number {
  if (table.isDisabled) {
    return 0;
  }
  const baseCapacity = Number.isFinite(table.capacity) ? Math.max(0, table.capacity) : 0;
  const safeWheelchairCount = Number.isFinite(wheelchairCount)
    ? Math.max(0, wheelchairCount)
    : 0;
  const reduction = config.wheelchairSpaceBuffer ? safeWheelchairCount : 0;
  return Math.max(0, baseCapacity - reduction);
}

function detectTransitiveCycles(
  canonical: Constraint[],
  config: SolverConfig,
  guestById: Map<string, Guest>,
  alreadyFlaggedDirectPairs: Set<string>,
): Violation[] {
  const dsu = new DisjointSetUnion();
  const adj = new Map<string, Set<string>>();

  const addEdge = (a: string, b: string): void => {
    dsu.union(a, b);
    let setA = adj.get(a);
    if (!setA) {
      setA = new Set<string>();
      adj.set(a, setA);
    }
    setA.add(b);
    let setB = adj.get(b);
    if (!setB) {
      setB = new Set<string>();
      adj.set(b, setB);
    }
    setB.add(a);
  };

  for (const c of canonical) {
    if (
      c.type === 'must_sit_together' ||
      (c.type === 'caregiver_pair' && config.caregiverBinding)
    ) {
      addEdge(c.guestAId, c.guestBId);
    }
  }

  const violations: Violation[] = [];
  for (const c of canonical) {
    if (c.type !== 'keep_apart') {
      continue;
    }
    if (!dsu.connected(c.guestAId, c.guestBId)) {
      continue;
    }
    const chain = findShortestChain(c.guestAId, c.guestBId, adj);
    const key = pairKey(c.guestAId, c.guestBId);
    if (chain.length <= 2 && alreadyFlaggedDirectPairs.has(key)) {
      continue;
    }
    const chainNames = chain.map((id) => guestById.get(id)?.name ?? id);
    const nameA = guestById.get(c.guestAId)?.name ?? c.guestAId;
    const nameB = guestById.get(c.guestBId)?.name ?? c.guestBId;
    violations.push({
      id: `transitive-cycle-${c.guestAId}-${c.guestBId}`,
      severity: 'hard',
      code: 'TRANSITIVE_CYCLE',
      message: `Transitive constraint cycle: ${chainNames.join(' -> ')} must sit together, contradicting keep_apart between ${nameA} and ${nameB}.`,
      affectedGuestIds: chain,
      affectedTableIds: [],
      suggestedFix: `Break the binding chain (${chainNames.join(' <-> ')}) or remove keep_apart between ${nameA} and ${nameB}.`,
    });
  }

  return violations;
}

/**
 * Performs upfront feasibility checks before running the solver:
 * constraint canonicalization, DSU transitive cycle detection, global seat & wheelchair
 * capacity deficits, and lock/freeze deadlocks.
 */
export function validateEventFeasibility(state: EventState): ValidationResult {
  const guests = state.guests ?? [];
  const tables = state.tables ?? [];
  const constraints = state.constraints ?? [];
  const config = state.config;

  const guestById = new Map<string, Guest>(guests.map((g) => [g.id, g]));
  const tableById = new Map<string, Table>(tables.map((t) => [t.id, t]));
  const validGuestIds = new Set<string>(guests.map((g) => g.id));

  const { canonical, violations: canonViolations } = canonicalizeConstraints(
    constraints,
    validGuestIds,
  );

  const directPairs = new Set<string>();
  for (const v of canonViolations) {
    if (v.severity === 'hard' && v.affectedGuestIds.length === 2) {
      directPairs.add(pairKey(v.affectedGuestIds[0]!, v.affectedGuestIds[1]!));
    }
  }

  const transitiveViolations = detectTransitiveCycles(
    canonical,
    config,
    guestById,
    directPairs,
  );

  const violations: Violation[] = [...canonViolations, ...transitiveViolations];
  const hasFatalError = violations.some(
    (v) => v.severity === 'hard' && v.code === 'TRANSITIVE_CYCLE',
  );

  const currentAssignments = state.currentPlan?.assignments ?? {};
  const hasExistingAssignments = Object.keys(currentAssignments).length > 0;

  const effectiveCapacities: Record<string, number> = {};
  for (const table of tables) {
    let wcCount = 0;
    if (hasExistingAssignments) {
      for (const guest of guests) {
        if (
          currentAssignments[guest.id] === table.id &&
          guest.tags.includes('wheelchair')
        ) {
          wcCount++;
        }
      }
    } else if (config.respectLocks) {
      for (const guest of guests) {
        if (
          guest.isLocked &&
          guest.lockedTableId === table.id &&
          guest.tags.includes('wheelchair')
        ) {
          wcCount++;
        }
      }
    }
    effectiveCapacities[table.id] = getEffectiveCapacity(table, wcCount, config);
  }

  const activeTables = tables.filter((t) => !t.isDisabled);
  const activeTableById = new Map<string, Table>(
    activeTables.map((t) => [t.id, t]),
  );

  const wheelchairGuests = guests.filter((g) => g.tags.includes('wheelchair'));
  const totalWheelchairSlots = activeTables.reduce(
    (sum, t) => sum + Math.max(0, t.wheelchairSlots),
    0,
  );

  if (wheelchairGuests.length > totalWheelchairSlots) {
    const deficit = wheelchairGuests.length - totalWheelchairSlots;
    violations.push({
      id: 'feasibility-wheelchair-exhaustion',
      severity: 'hard',
      code: 'WHEELCHAIR_LIMIT',
      message: `Wheelchair slot exhaustion: ${wheelchairGuests.length} wheelchair guest(s) require slots, but active tables provide only ${totalWheelchairSlots} slot(s) (deficit: ${deficit}).`,
      affectedGuestIds: wheelchairGuests.map((g) => g.id),
      affectedTableIds: activeTables.map((t) => t.id),
      suggestedFix: `Add at least ${deficit} wheelchair slot(s) to active tables.`,
    });
  }

  const totalNominalCapacity = activeTables.reduce(
    (sum, t) => sum + Math.max(0, t.capacity),
    0,
  );
  const totalEffectiveGlobalCapacity = Math.max(
    0,
    totalNominalCapacity -
      (config.wheelchairSpaceBuffer
        ? Math.min(wheelchairGuests.length, totalNominalCapacity)
        : 0),
  );

  if (guests.length > totalEffectiveGlobalCapacity) {
    const deficit = guests.length - totalEffectiveGlobalCapacity;
    violations.push({
      id: 'feasibility-global-seat-deficit',
      severity: 'hard',
      code: 'UNSEATED_OVERFLOW',
      message: `Global seat deficit: ${guests.length} guests exceed effective venue capacity of ${totalEffectiveGlobalCapacity} seats (deficit: ${deficit}).`,
      affectedGuestIds: [],
      affectedTableIds: activeTables.map((t) => t.id),
      suggestedFix: `Add ${deficit} seat(s) or re-enable disabled tables; overflow guests will remain unseated.`,
    });
  }

  if (config.respectLocks) {
    for (const guest of guests) {
      if (!guest.isLocked) {
        continue;
      }
      const targetId = guest.lockedTableId;
      const targetTable = targetId ? tableById.get(targetId) : undefined;
      if (!targetId || !targetTable || targetTable.isDisabled) {
        violations.push({
          id: `feasibility-lock-invalid-${guest.id}`,
          severity: 'hard',
          code: 'LOCK_VIOLATED',
          message: `Guest ${guest.name} is locked to ${targetId ?? 'no table'}, which is missing or disabled.`,
          affectedGuestIds: [guest.id],
          affectedTableIds: targetId ? [targetId] : [],
          suggestedFix: `Unlock guest ${guest.name} or assign them to an active table.`,
        });
        continue;
      }
      if (targetTable.isFrozen && currentAssignments[guest.id] !== targetTable.id) {
        violations.push({
          id: `feasibility-lock-frozen-conflict-${guest.id}`,
          severity: 'hard',
          code: 'LOCK_VIOLATED',
          message: `Guest ${guest.name} is locked to frozen table ${targetTable.label}, which does not allow new additions.`,
          affectedGuestIds: [guest.id],
          affectedTableIds: [targetTable.id],
          suggestedFix: `Unfreeze table ${targetTable.label} (${targetTable.id}) or unlock guest ${guest.name}.`,
        });
      }
    }

    for (const table of activeTables) {
      const lockedOnTable = guests.filter(
        (g) => g.isLocked && g.lockedTableId === table.id,
      );
      if (lockedOnTable.length === 0) {
        continue;
      }
      const lockedWc = lockedOnTable.filter((g) =>
        g.tags.includes('wheelchair'),
      ).length;
      const effCap = getEffectiveCapacity(table, lockedWc, config);
      if (lockedOnTable.length > effCap || lockedWc > table.wheelchairSlots) {
        violations.push({
          id: `feasibility-lock-table-overflow-${table.id}`,
          severity: 'hard',
          code: 'LOCK_VIOLATED',
          message: `Locked guests on table ${table.label} (${lockedOnTable.length} guests, ${lockedWc} wheelchair) exceed capacity (${effCap} seats, ${table.wheelchairSlots} wheelchair slots).`,
          affectedGuestIds: lockedOnTable.map((g) => g.id),
          affectedTableIds: [table.id],
          suggestedFix: `Unlock guest(s) on table ${table.label} (${table.id}) or disable respectLocks.`,
        });
      }
    }

    for (const c of canonical) {
      if (c.type !== 'keep_apart') {
        continue;
      }
      const gA = guestById.get(c.guestAId);
      const gB = guestById.get(c.guestBId);
      if (
        !gA?.isLocked ||
        !gB?.isLocked ||
        !gA.lockedTableId ||
        !gB.lockedTableId
      ) {
        continue;
      }
      const tA = activeTableById.get(gA.lockedTableId);
      const tB = activeTableById.get(gB.lockedTableId);
      if (!tA || !tB) {
        continue;
      }
      const minDist = c.minTableDistance ?? 2.0;
      const tooClose =
        tA.id === tB.id ||
        (config.proximityKeepApart && tableDistance(tA, tB) < minDist);
      if (tooClose) {
        violations.push({
          id: `feasibility-lock-keep-apart-${gA.id}-${gB.id}`,
          severity: 'hard',
          code: 'LOCK_VIOLATED',
          message: `Locked guests ${gA.name} and ${gB.name} violate keep_apart constraint on their locked tables (${tA.label}, ${tB.label}).`,
          affectedGuestIds: [gA.id, gB.id],
          affectedTableIds: tA.id === tB.id ? [tA.id] : [tA.id, tB.id],
          suggestedFix: `Unlock ${gA.name} or ${gB.name} so they can be separated.`,
        });
      }
    }

    const frozenTables = activeTables.filter((t) => t.isFrozen);
    if (frozenTables.length > 0) {
      const stuckOnFrozenIds = new Set<string>();
      for (const table of frozenTables) {
        for (const guest of guests) {
          if (currentAssignments[guest.id] === table.id) {
            stuckOnFrozenIds.add(guest.id);
          }
        }
      }

      const lockedToUnfrozenIds = new Set<string>();
      for (const guest of guests) {
        if (guest.isLocked && guest.lockedTableId) {
          const target = activeTableById.get(guest.lockedTableId);
          if (target && !target.isFrozen) {
            lockedToUnfrozenIds.add(guest.id);
          }
        }
      }

      const remainingGuests = guests.filter(
        (g) => !stuckOnFrozenIds.has(g.id) && !lockedToUnfrozenIds.has(g.id),
      );
      const remainingWcGuests = remainingGuests.filter((g) =>
        g.tags.includes('wheelchair'),
      );

      const unfrozenTables = activeTables.filter((t) => !t.isFrozen);
      let remainingSeatsOnUnfrozen = 0;
      let remainingWcSlotsOnUnfrozen = 0;

      for (const table of unfrozenTables) {
        const lockedOnT = guests.filter(
          (g) => lockedToUnfrozenIds.has(g.id) && g.lockedTableId === table.id,
        );
        const lockedWcOnT = lockedOnT.filter((g) =>
          g.tags.includes('wheelchair'),
        ).length;
        const effCap = getEffectiveCapacity(table, lockedWcOnT, config);
        remainingSeatsOnUnfrozen += Math.max(0, effCap - lockedOnT.length);
        remainingWcSlotsOnUnfrozen += Math.max(
          0,
          table.wheelchairSlots - lockedWcOnT,
        );
      }

      const effectiveSeatsForRemaining = Math.max(
        0,
        remainingSeatsOnUnfrozen -
          (config.wheelchairSpaceBuffer ? remainingWcGuests.length : 0),
      );

      const seatDeadlock = remainingGuests.length > effectiveSeatsForRemaining;
      const wcDeadlock = remainingWcGuests.length > remainingWcSlotsOnUnfrozen;

      if (seatDeadlock || wcDeadlock) {
        const scoredFrozen = frozenTables
          .map((table) => {
            const occupants = guests.filter(
              (g) => currentAssignments[g.id] === table.id,
            );
            const elderInfantCount = occupants.filter(isElderOrInfant).length;
            const wcCount = occupants.filter((g) =>
              g.tags.includes('wheelchair'),
            ).length;
            const vipCount = occupants.filter((g) =>
              g.tags.includes('vip'),
            ).length;
            const lockedCount = occupants.filter((g) => g.isLocked).length;
            const freeSeats = Math.max(
              0,
              getEffectiveCapacity(table, wcCount, config) - occupants.length,
            );
            const priorityScore =
              elderInfantCount * 100 +
              wcCount * 80 +
              vipCount * 50 +
              lockedCount * 30 -
              freeSeats * 10;
            return { table, priorityScore };
          })
          .sort(
            (a, b) =>
              a.priorityScore - b.priorityScore ||
              a.table.label.localeCompare(b.table.label),
          );

        const candidate = scoredFrozen[0]!.table;
        violations.push({
          id: 'feasibility-lock-deadlock',
          severity: 'hard',
          code: 'LOCK_VIOLATED',
          message: seatDeadlock
            ? `Lock deadlock: ${remainingGuests.length} remaining guest(s) cannot fit into ${effectiveSeatsForRemaining} unfrozen seat(s) while ${frozenTables.length} table(s) are frozen.`
            : `Wheelchair lock deadlock: ${remainingWcGuests.length} wheelchair guest(s) exceed ${remainingWcSlotsOnUnfrozen} unfrozen wheelchair slot(s) while ${frozenTables.length} table(s) are frozen.`,
          affectedGuestIds: remainingGuests.map((g) => g.id),
          affectedTableIds: [candidate.id],
          suggestedFix: `Unfreeze table ${candidate.label} (${candidate.id}) — lowest-priority table — or disable respectLocks.`,
        });
      }
    }
  }

  const isFeasible =
    !hasFatalError && !violations.some((v) => v.severity === 'hard');

  return {
    isFeasible,
    hasFatalError,
    violations,
    canonicalConstraints: canonical,
    effectiveCapacities,
  };
}

/**
 * Validates a concrete seating assignment map against all hard and soft rules.
 */
export function validateAssignment(
  state: EventState,
  assignments: Record<string, string>,
  previousAssignments?: Record<string, string>,
): Violation[] {
  const guests = state.guests ?? [];
  const tables = state.tables ?? [];
  const constraints = state.constraints ?? [];
  const config = state.config;

  const guestById = new Map<string, Guest>(guests.map((g) => [g.id, g]));
  const tableById = new Map<string, Table>(tables.map((t) => [t.id, t]));
  const validGuestIds = new Set<string>(guests.map((g) => g.id));

  const violations: Violation[] = [];

  // 1. Canonicalize & transitive cycles
  const { canonical, violations: canonViolations } = canonicalizeConstraints(
    constraints,
    validGuestIds,
  );
  const directPairs = new Set<string>();
  for (const v of canonViolations) {
    violations.push(v);
    if (v.severity === 'hard' && v.affectedGuestIds.length === 2) {
      directPairs.add(pairKey(v.affectedGuestIds[0]!, v.affectedGuestIds[1]!));
    }
  }
  violations.push(
    ...detectTransitiveCycles(canonical, config, guestById, directPairs),
  );

  // 2. Partition guests into table occupants vs unseated/missing-table overflow
  const tableOccupants = new Map<string, Guest[]>();
  const unseatedGuests: Guest[] = [];

  for (const guest of guests) {
    const tableId = assignments[guest.id];
    if (!tableId || !tableById.has(tableId)) {
      unseatedGuests.push(guest);
      continue;
    }
    let list = tableOccupants.get(tableId);
    if (!list) {
      list = [];
      tableOccupants.set(tableId, list);
    }
    list.push(guest);
  }

  if (unseatedGuests.length > 0) {
    violations.push({
      id: 'assignment-unseated-overflow',
      severity: 'hard',
      code: 'UNSEATED_OVERFLOW',
      message: `${unseatedGuests.length} guest(s) are unseated or assigned to a non-existent table.`,
      affectedGuestIds: unseatedGuests.map((g) => g.id),
      affectedTableIds: [],
      suggestedFix: `Assign the ${unseatedGuests.length} unseated guest(s) to active tables with available capacity.`,
    });
  }

  // 3. Per-table checks: disabled occupants, capacity, wheelchair limit, thermal & acoustic
  for (const table of tables) {
    const occupants = tableOccupants.get(table.id) ?? [];
    if (table.isDisabled) {
      if (occupants.length > 0) {
        violations.push({
          id: `disabled-table-occupied-${table.id}`,
          severity: 'hard',
          code: 'CAPACITY_EXCEEDED',
          message: `Disabled table ${table.label} (${table.id}) still has ${occupants.length} occupant(s).`,
          affectedGuestIds: occupants.map((g) => g.id),
          affectedTableIds: [table.id],
          suggestedFix: `Move all guests off disabled table ${table.label} (${table.id}).`,
        });
      }
      continue;
    }

    const wheelchairGuests = occupants.filter((g) =>
      g.tags.includes('wheelchair'),
    );
    const effCapacity = getEffectiveCapacity(
      table,
      wheelchairGuests.length,
      config,
    );

    if (occupants.length > effCapacity) {
      violations.push({
        id: `capacity-exceeded-${table.id}`,
        severity: 'hard',
        code: 'CAPACITY_EXCEEDED',
        message: `Table ${table.label} has ${occupants.length} guests, exceeding effective capacity of ${effCapacity}.`,
        affectedGuestIds: occupants.map((g) => g.id),
        affectedTableIds: [table.id],
        suggestedFix: `Move ${occupants.length - effCapacity} guest(s) from table ${table.label}.`,
      });
    }

    if (wheelchairGuests.length > table.wheelchairSlots) {
      violations.push({
        id: `wheelchair-limit-${table.id}`,
        severity: 'hard',
        code: 'WHEELCHAIR_LIMIT',
        message: `Table ${table.label} has ${wheelchairGuests.length} wheelchair guest(s), exceeding limit of ${table.wheelchairSlots}.`,
        affectedGuestIds: wheelchairGuests.map((g) => g.id),
        affectedTableIds: [table.id],
        suggestedFix: `Reassign ${wheelchairGuests.length - table.wheelchairSlots} wheelchair guest(s) from ${table.label} to a table with open wheelchair slots.`,
      });
    }

    for (const guest of occupants) {
      if (isElderOrInfant(guest) && table.warmthScore < config.warmZoneThreshold) {
        violations.push({
          id: `cold-elder-${guest.id}`,
          severity: 'soft',
          code: 'COLD_ELDER',
          message: `${guest.name} (${guest.ageGroup}) is at table ${table.label} with warmthScore ${table.warmthScore} < threshold ${config.warmZoneThreshold}.`,
          affectedGuestIds: [guest.id],
          affectedTableIds: [table.id],
          suggestedFix: `Move ${guest.name} closer to an active heater (warmth >= ${config.warmZoneThreshold}).`,
        });
      }

      if (isElder(guest) && table.noiseScore >= 70) {
        violations.push({
          id: `loud-elder-${guest.id}`,
          severity: 'soft',
          code: 'LOUD_ELDER',
          message: `Elder ${guest.name} is at table ${table.label} near the DJ (noiseScore ${table.noiseScore} >= 70).`,
          affectedGuestIds: [guest.id],
          affectedTableIds: [table.id],
          suggestedFix: `Move ${guest.name} to a quieter table farther from the DJ zone.`,
        });
      }
    }
  }

  // 4. Keep-apart checks (same table or Euclidean distance < minTableDistance)
  for (const c of canonical) {
    if (c.type !== 'keep_apart') {
      continue;
    }
    const tableAId = assignments[c.guestAId];
    const tableBId = assignments[c.guestBId];
    if (!tableAId || !tableBId) {
      continue;
    }
    const tableA = tableById.get(tableAId);
    const tableB = tableById.get(tableBId);
    if (!tableA || !tableB) {
      continue;
    }
    const nameA = guestById.get(c.guestAId)?.name ?? c.guestAId;
    const nameB = guestById.get(c.guestBId)?.name ?? c.guestBId;

    if (tableA.id === tableB.id) {
      violations.push({
        id: `keep-apart-same-table-${c.guestAId}-${c.guestBId}`,
        severity: 'hard',
        code: 'KEEP_APART_BROKEN',
        message: `${nameA} and ${nameB} are seated at the same table (${tableA.label}), violating keep_apart.`,
        affectedGuestIds: [c.guestAId, c.guestBId],
        affectedTableIds: [tableA.id],
        suggestedFix: `Move ${nameA} or ${nameB} to a table at least ${(c.minTableDistance ?? 2.0).toFixed(1)} units away.`,
      });
    } else if (config.proximityKeepApart) {
      const minDist = c.minTableDistance ?? 2.0;
      const dist = tableDistance(tableA, tableB);
      if (dist < minDist) {
        violations.push({
          id: `keep-apart-proximity-${c.guestAId}-${c.guestBId}`,
          severity: 'hard',
          code: 'KEEP_APART_BROKEN',
          message: `${nameA} (${tableA.label}) and ${nameB} (${tableB.label}) are only ${dist.toFixed(2)} units apart (< ${minDist.toFixed(2)} required).`,
          affectedGuestIds: [c.guestAId, c.guestBId],
          affectedTableIds: [tableA.id, tableB.id],
          suggestedFix: `Separate ${nameA} and ${nameB} to tables at least ${minDist.toFixed(1)} grid units apart.`,
        });
      }
    }
  }

  // 5. Lock & frozen table enforcement (when respectLocks is ON)
  if (config.respectLocks) {
    for (const guest of guests) {
      if (!guest.isLocked || !guest.lockedTableId) {
        continue;
      }
      const assignedTableId = assignments[guest.id];
      if (assignedTableId !== guest.lockedTableId) {
        violations.push({
          id: `lock-violated-guest-${guest.id}`,
          severity: 'hard',
          code: 'LOCK_VIOLATED',
          message: `Locked guest ${guest.name} must remain at table ${guest.lockedTableId}, but is assigned to ${assignedTableId ?? 'unseated'}.`,
          affectedGuestIds: [guest.id],
          affectedTableIds: assignedTableId
            ? [guest.lockedTableId, assignedTableId]
            : [guest.lockedTableId],
          suggestedFix: `Restore ${guest.name} to locked table ${guest.lockedTableId} or unlock the guest.`,
        });
      }
    }

    if (previousAssignments) {
      for (const table of tables) {
        if (!table.isFrozen) {
          continue;
        }
        const prevOccupants = new Set<string>();
        const currOccupants = new Set<string>();

        for (const [guestId, tId] of Object.entries(previousAssignments)) {
          if (tId === table.id && validGuestIds.has(guestId)) {
            prevOccupants.add(guestId);
          }
        }
        for (const [guestId, tId] of Object.entries(assignments)) {
          if (tId === table.id && validGuestIds.has(guestId)) {
            currOccupants.add(guestId);
          }
        }

        const changedGuestIds: string[] = [];
        for (const id of currOccupants) {
          if (!prevOccupants.has(id)) {
            changedGuestIds.push(id);
          }
        }
        for (const id of prevOccupants) {
          if (!currOccupants.has(id)) {
            changedGuestIds.push(id);
          }
        }

        if (changedGuestIds.length > 0) {
          violations.push({
            id: `lock-violated-frozen-table-${table.id}`,
            severity: 'hard',
            code: 'LOCK_VIOLATED',
            message: `Frozen table ${table.label} (${table.id}) was modified (${changedGuestIds.length} guest addition/removal).`,
            affectedGuestIds: changedGuestIds,
            affectedTableIds: [table.id],
            suggestedFix: `Revert changes to frozen table ${table.label} or unfreeze it.`,
          });
        }
      }
    }
  }

  // 6. Orphan family splits (when noOrphanFamilySplits is ON and family size >= 2)
  if (config.noOrphanFamilySplits) {
    const familyTotalSize = new Map<string, number>();
    for (const guest of guests) {
      if (!guest.familyId) {
        continue;
      }
      familyTotalSize.set(
        guest.familyId,
        (familyTotalSize.get(guest.familyId) ?? 0) + 1,
      );
    }

    const familyTableCounts = new Map<string, Map<string, Guest[]>>();
    for (const [tableId, occupants] of tableOccupants.entries()) {
      for (const guest of occupants) {
        if (!guest.familyId) {
          continue;
        }
        if ((familyTotalSize.get(guest.familyId) ?? 0) < 2) {
          continue;
        }
        let byTable = familyTableCounts.get(guest.familyId);
        if (!byTable) {
          byTable = new Map<string, Guest[]>();
          familyTableCounts.set(guest.familyId, byTable);
        }
        let list = byTable.get(tableId);
        if (!list) {
          list = [];
          byTable.set(tableId, list);
        }
        list.push(guest);
      }
    }

    for (const [familyId, byTable] of familyTableCounts.entries()) {
      for (const [tableId, members] of byTable.entries()) {
        if (members.length === 1) {
          const orphan = members[0]!;
          const tableLabel = tableById.get(tableId)?.label ?? tableId;
          violations.push({
            id: `orphan-split-${familyId}-${tableId}`,
            severity: 'hard',
            code: 'ORPHAN_SPLIT',
            message: `Orphan family split: ${orphan.name} (family ${familyId}) is seated alone at table ${tableLabel}.`,
            affectedGuestIds: [orphan.id],
            affectedTableIds: [tableId],
            suggestedFix: `Move ${orphan.name} to join other members of family ${familyId}, or pair at least 2 family members per table.`,
          });
        }
      }
    }
  }

  return violations;
}
