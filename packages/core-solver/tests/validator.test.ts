import { describe, expect, it } from 'vitest';
import {
  canonicalizeConstraints,
  getEffectiveCapacity,
  validateAssignment,
  validateEventFeasibility,
} from '../src/validator.js';
import {
  DEFAULT_SOLVER_CONFIG,
  type Constraint,
  type EventState,
  type Guest,
  type SolverConfig,
  type Table,
} from '../src/types.js';

function makeGuest(id: string, overrides: Partial<Guest> = {}): Guest {
  return {
    id,
    name: `Guest ${id}`,
    familyId: `fam-${id}`,
    side: 'bride',
    tags: [],
    ageGroup: 'adult',
    isLocked: false,
    ...overrides,
  };
}

function makeTable(id: string, overrides: Partial<Table> = {}): Table {
  return {
    id,
    label: id.toUpperCase(),
    x: 0,
    y: 0,
    capacity: 10,
    wheelchairSlots: 2,
    isFrozen: false,
    warmthScore: 80,
    noiseScore: 30,
    zone: 'main',
    ...overrides,
  };
}

function makeState(overrides: Partial<EventState> = {}): EventState {
  return {
    eventId: 'evt-1',
    title: 'Winter Shaadi',
    activeVersion: 1,
    guests: [],
    tables: [],
    heaters: [],
    draughtZones: [],
    djZone: { x: 20, y: 20, radius: 8, intensity: 90 },
    constraints: [],
    config: { ...DEFAULT_SOLVER_CONFIG },
    currentPlan: {
      version: 1,
      timestamp: '2026-12-18T00:00:00Z',
      label: 'init',
      assignments: {},
      unseatedGuestIds: [],
      score: {
        totalScore: 100,
        thermalScore: 100,
        familyScore: 100,
        acousticScore: 100,
        stabilityScore: 100,
        eldersInWarmZone: 0,
        totalElders: 0,
        hardViolationCount: 0,
        softViolationCount: 0,
      },
      violations: [],
      meta: { durationMs: 0, iterations: 0, workersUsed: 1, winningSeed: 1 },
    },
    ...overrides,
  };
}

describe('validator.ts', () => {
  describe('canonicalizeConstraints', () => {
    it('normalizes [minId, maxId], deduplicates, drops self-loops, and flags direct contradictions', () => {
      const constraints: Constraint[] = [
        { id: 'c1', type: 'keep_apart', guestAId: 'g2', guestBId: 'g1', minTableDistance: 2 },
        { id: 'c2', type: 'keep_apart', guestAId: 'g1', guestBId: 'g2', minTableDistance: 3.5 },
        { id: 'c3', type: 'must_sit_together', guestAId: 'g3', guestBId: 'g3' }, // self-loop
        { id: 'c4', type: 'keep_apart', guestAId: 'g4', guestBId: 'g4' }, // impossible self-loop
        { id: 'c5', type: 'caregiver_pair', guestAId: 'g2', guestBId: 'g1' }, // contradicts keep_apart(g1,g2)
        { id: 'c6', type: 'must_sit_together', guestAId: 'g5', guestBId: 'g999' }, // unknown guest
      ];

      const valid = new Set(['g1', 'g2', 'g3', 'g4', 'g5']);
      const { canonical, violations } = canonicalizeConstraints(constraints, valid);

      expect(canonical).toHaveLength(2);
      const keepApart = canonical.find((c) => c.type === 'keep_apart');
      expect(keepApart).toMatchObject({
        guestAId: 'g1',
        guestBId: 'g2',
        minTableDistance: 3.5,
      });

      const caregiver = canonical.find((c) => c.type === 'caregiver_pair');
      expect(caregiver).toMatchObject({ guestAId: 'g1', guestBId: 'g2' });

      expect(violations.some((v) => v.severity === 'hard' && v.affectedGuestIds.includes('g4'))).toBe(
        true,
      );
      expect(
        violations.some(
          (v) =>
            v.severity === 'hard' &&
            v.code === 'TRANSITIVE_CYCLE' &&
            v.affectedGuestIds.includes('g1') &&
            v.affectedGuestIds.includes('g2'),
        ),
      ).toBe(true);
    });
  });

  describe('getEffectiveCapacity', () => {
    it('reduces capacity by wheelchairCount when wheelchairSpaceBuffer is ON and floors at 0', () => {
      const table = makeTable('t1', { capacity: 10 });
      const configOn: SolverConfig = { ...DEFAULT_SOLVER_CONFIG, wheelchairSpaceBuffer: true };
      const configOff: SolverConfig = { ...DEFAULT_SOLVER_CONFIG, wheelchairSpaceBuffer: false };

      expect(getEffectiveCapacity(table, 2, configOn)).toBe(8);
      expect(getEffectiveCapacity(table, 15, configOn)).toBe(0);
      expect(getEffectiveCapacity(table, 2, configOff)).toBe(10);
      expect(getEffectiveCapacity({ ...table, isDisabled: true }, 0, configOn)).toBe(0);
    });
  });

  describe('validateEventFeasibility', () => {
    it('detects transitive Must(A,B)+Must(B,C)+Apart(A,C) cycle via DSU with exact guest chain and hasFatalError=true', () => {
      const state = makeState({
        guests: [makeGuest('A'), makeGuest('B'), makeGuest('C')],
        tables: [makeTable('t1', { capacity: 10 })],
        constraints: [
          { id: 'c1', type: 'must_sit_together', guestAId: 'A', guestBId: 'B' },
          { id: 'c2', type: 'caregiver_pair', guestAId: 'B', guestBId: 'C' },
          { id: 'c3', type: 'keep_apart', guestAId: 'A', guestBId: 'C' },
        ],
      });

      const res = validateEventFeasibility(state);
      expect(res.hasFatalError).toBe(true);
      expect(res.isFeasible).toBe(false);
      const cycle = res.violations.find((v) => v.code === 'TRANSITIVE_CYCLE');
      expect(cycle).toBeDefined();
      expect(cycle!.severity).toBe('hard');
      expect(cycle!.affectedGuestIds).toEqual(['A', 'B', 'C']);
    });

    it('respects caregiverBinding=false in DSU transitive cycle check', () => {
      const state = makeState({
        guests: [makeGuest('A'), makeGuest('B'), makeGuest('C')],
        tables: [makeTable('t1', { capacity: 10 })],
        constraints: [
          { id: 'c1', type: 'must_sit_together', guestAId: 'A', guestBId: 'B' },
          { id: 'c2', type: 'caregiver_pair', guestAId: 'B', guestBId: 'C' },
          { id: 'c3', type: 'keep_apart', guestAId: 'A', guestBId: 'C' },
        ],
        config: { ...DEFAULT_SOLVER_CONFIG, caregiverBinding: false },
      });

      const res = validateEventFeasibility(state);
      expect(res.hasFatalError).toBe(false);
      expect(res.isFeasible).toBe(true);
    });

    it('detects global seat deficit and wheelchair slot exhaustion across active tables', () => {
      const guests = [
        makeGuest('g1', { tags: ['wheelchair'] }),
        makeGuest('g2', { tags: ['wheelchair'] }),
        makeGuest('g3', { tags: ['wheelchair'] }),
        makeGuest('g4'),
        makeGuest('g5'),
        makeGuest('g6'),
        makeGuest('g7'),
      ];
      const tables = [
        makeTable('t1', { capacity: 8, wheelchairSlots: 2 }),
        makeTable('t2', { capacity: 10, wheelchairSlots: 2, isDisabled: true }),
      ];

      const res = validateEventFeasibility(makeState({ guests, tables }));
      expect(res.hasFatalError).toBe(false);
      expect(res.isFeasible).toBe(false);
      expect(res.effectiveCapacities['t2']).toBe(0);
      expect(res.violations.some((v) => v.code === 'WHEELCHAIR_LIMIT')).toBe(true);
      // 8 nominal seats - 3 wheelchair buffer = 5 effective < 7 guests -> UNSEATED_OVERFLOW
      expect(res.violations.some((v) => v.code === 'UNSEATED_OVERFLOW')).toBe(true);
    });

    it('detects lock/freeze deadlock and suggests the lowest-priority frozen table to unfreeze', () => {
      const guests = [
        makeGuest('e1', { ageGroup: 'elder', tags: ['elderly'] }),
        makeGuest('e2', { ageGroup: 'elder', tags: ['elderly'] }),
        makeGuest('y1', { ageGroup: 'adult' }),
        makeGuest('y2', { ageGroup: 'adult' }),
        makeGuest('new1'),
        makeGuest('new2'),
        makeGuest('new3'),
      ];
      const tables = [
        makeTable('t-elder', { label: 'T-Elder', capacity: 4, isFrozen: true }),
        makeTable('t-young', { label: 'T-Young', capacity: 4, isFrozen: true }),
        makeTable('t-open', { label: 'T-Open', capacity: 1, isFrozen: false }),
      ];
      const state = makeState({
        guests,
        tables,
        currentPlan: {
          ...makeState().currentPlan,
          assignments: {
            e1: 't-elder',
            e2: 't-elder',
            y1: 't-young',
            y2: 't-young',
          },
        },
      });

      const res = validateEventFeasibility(state);
      expect(res.isFeasible).toBe(false);
      const lockViol = res.violations.find((v) => v.code === 'LOCK_VIOLATED');
      expect(lockViol).toBeDefined();
      expect(lockViol!.affectedTableIds).toContain('t-young');
      expect(lockViol!.suggestedFix).toContain('T-Young');
    });

    it('handles degenerate 0 guests, 0 heaters, 0 elders, all disabled tables without NaN', () => {
      const res = validateEventFeasibility(
        makeState({
          guests: [],
          tables: [makeTable('t1', { isDisabled: true })],
          heaters: [],
        }),
      );
      expect(res.isFeasible).toBe(true);
      expect(res.hasFatalError).toBe(false);
      expect(res.effectiveCapacities['t1']).toBe(0);
      expect(res.violations).toHaveLength(0);
    });
  });

  describe('validateAssignment', () => {
    it('detects disabled table occupants, capacity exceeded with wheelchair buffer, and wheelchair limit', () => {
      const guests = [
        makeGuest('g1', { tags: ['wheelchair'] }),
        makeGuest('g2', { tags: ['wheelchair'] }),
        makeGuest('g3'),
        makeGuest('g4'),
        makeGuest('g5'),
      ];
      const tables = [
        makeTable('t1', { capacity: 5, wheelchairSlots: 1 }),
        makeTable('t2', { capacity: 5, isDisabled: true }),
      ];
      const state = makeState({ guests, tables });
      // t1 has 4 occupants with 2 wheelchairs => effCap = 5 - 2 = 3 (< 4) and wc=2 > 1
      const violations = validateAssignment(state, {
        g1: 't1',
        g2: 't1',
        g3: 't1',
        g4: 't1',
        g5: 't2',
      });

      expect(violations.filter((v) => v.code === 'CAPACITY_EXCEEDED')).toHaveLength(2);
      expect(violations.some((v) => v.code === 'WHEELCHAIR_LIMIT')).toBe(true);
    });

    it('enforces proximityKeepApart distance >= minTableDistance and same-table keep_apart', () => {
      const guests = [makeGuest('g1'), makeGuest('g2'), makeGuest('g3')];
      const tables = [
        makeTable('t1', { x: 0, y: 0 }),
        makeTable('t2', { x: 1.5, y: 0 }), // dist 1.5 < 2.0
        makeTable('t3', { x: 5, y: 0 }),
      ];
      const state = makeState({
        guests,
        tables,
        constraints: [
          { id: 'c1', type: 'keep_apart', guestAId: 'g1', guestBId: 'g2', minTableDistance: 2.0 },
          { id: 'c2', type: 'keep_apart', guestAId: 'g2', guestBId: 'g3' },
        ],
      });

      const vNear = validateAssignment(state, { g1: 't1', g2: 't2', g3: 't3' });
      expect(vNear.some((v) => v.code === 'KEEP_APART_BROKEN')).toBe(true);

      // When proximityKeepApart is false, different tables (even 1.5 apart) are allowed
      const stateProximityOff = {
        ...state,
        config: { ...state.config, proximityKeepApart: false },
      };
      const vOff = validateAssignment(stateProximityOff, { g1: 't1', g2: 't2', g3: 't3' });
      expect(vOff.some((v) => v.code === 'KEEP_APART_BROKEN')).toBe(false);
    });

    it('enforces Guest.isLocked and Table.isFrozen vs previousAssignments when respectLocks is ON', () => {
      const guests = [
        makeGuest('g1', { isLocked: true, lockedTableId: 't1' }),
        makeGuest('g2'),
        makeGuest('g3'),
      ];
      const tables = [
        makeTable('t1', { isFrozen: false }),
        makeTable('t2', { isFrozen: true }),
      ];
      const state = makeState({ guests, tables });
      const prev = { g1: 't1', g2: 't2', g3: 't1' };
      const curr = { g1: 't2', g2: 't2', g3: 't1' }; // g1 moved off locked t1 AND added to frozen t2

      const violations = validateAssignment(state, curr, prev);
      const lockViolations = violations.filter((v) => v.code === 'LOCK_VIOLATED');
      expect(lockViolations).toHaveLength(2);
    });

    it('detects ORPHAN_SPLIT only when noOrphanFamilySplits is ON and family size >= 2', () => {
      const guests = [
        makeGuest('f1', { familyId: 'sharma' }),
        makeGuest('f2', { familyId: 'sharma' }),
        makeGuest('f3', { familyId: 'sharma' }),
        makeGuest('solo', { familyId: 'solo-fam' }),
      ];
      const tables = [makeTable('t1'), makeTable('t2')];
      const state = makeState({ guests, tables });

      // sharma split 2 + 1 across t1 and t2; solo alone on t2 (family size 1 -> not orphan)
      const violations = validateAssignment(state, {
        f1: 't1',
        f2: 't1',
        f3: 't2',
        solo: 't2',
      });
      const orphans = violations.filter((v) => v.code === 'ORPHAN_SPLIT');
      expect(orphans).toHaveLength(1);
      expect(orphans[0]!.affectedGuestIds).toEqual(['f3']);
      expect(orphans[0]!.affectedTableIds).toEqual(['t2']);
    });

    it('detects COLD_ELDER (elder or infant below warmZoneThreshold), LOUD_ELDER (noise >= 70), and UNSEATED_OVERFLOW', () => {
      const guests = [
        makeGuest('e1', { ageGroup: 'elder', tags: ['elderly'] }),
        makeGuest('i1', { ageGroup: 'infant', tags: ['infant'] }),
        makeGuest('a1', { ageGroup: 'adult' }),
        makeGuest('u1'),
        makeGuest('u2'),
      ];
      const tables = [
        makeTable('t1', { warmthScore: 55, noiseScore: 75 }), // cold & loud
      ];
      const state = makeState({ guests, tables });

      const violations = validateAssignment(state, {
        e1: 't1',
        i1: 't1',
        a1: 't1',
        u2: 'missing-table',
      });

      expect(violations.filter((v) => v.code === 'COLD_ELDER')).toHaveLength(2);
      expect(violations.filter((v) => v.code === 'LOUD_ELDER')).toHaveLength(1);
      const overflow = violations.find((v) => v.code === 'UNSEATED_OVERFLOW');
      expect(overflow).toBeDefined();
      expect(overflow!.affectedGuestIds).toEqual(['u1', 'u2']);
    });
  });
});
