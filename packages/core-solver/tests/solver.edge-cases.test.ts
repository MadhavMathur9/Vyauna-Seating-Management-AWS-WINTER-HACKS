import { describe, expect, it } from 'vitest';
import { parseMessyGuestCsv } from '../src/csv.js';
import { computeSolveDiff, evaluatePlan } from '../src/scoring.js';
import { createWinterShaadiSeed } from '../src/seed.js';
import { solveMultiStart, solveSeating } from '../src/solver.js';
import { tableDistance } from '../src/thermal.js';
import {
  DEFAULT_SOLVER_CONFIG,
  type Constraint,
  type EventState,
  type Guest,
  type SolverConfig,
  type Table,
} from '../src/types.js';
import { validateEventFeasibility } from '../src/validator.js';

function makeTable(
  id: string,
  x: number,
  y: number,
  overrides: Partial<Table> = {}
): Table {
  return {
    id,
    label: id.toUpperCase(),
    x,
    y,
    capacity: 10,
    wheelchairSlots: 2,
    isFrozen: false,
    isDisabled: false,
    warmthScore: 80,
    noiseScore: 15,
    zone: 'Center',
    ...overrides,
  };
}

function makeGuest(
  id: string,
  familyId: string,
  overrides: Partial<Guest> = {}
): Guest {
  return {
    id,
    name: `Guest ${id}`,
    familyId,
    side: 'bride',
    tags: [],
    ageGroup: 'adult',
    isLocked: false,
    ...overrides,
  };
}

function makeState(
  guests: Guest[],
  tables: Table[],
  constraints: Constraint[] = [],
  configOverrides: Partial<SolverConfig> = {},
  prevAssignments: Record<string, string> = {}
): EventState {
  return {
    eventId: 'test-event',
    title: 'Test Shaadi',
    activeVersion: 1,
    guests,
    tables,
    heaters: [],
    draughtZones: [],
    djZone: { x: 25, y: 18, radius: 5, intensity: 0 },
    constraints,
    config: {
      ...DEFAULT_SOLVER_CONFIG,
      timeBudgetMs: 300,
      ...configOverrides,
    },
    currentPlan: {
      version: 0,
      timestamp: '2026-12-18T00:00:00Z',
      label: 'init',
      assignments: prevAssignments,
      unseatedGuestIds: [],
      score: {
        totalScore: 0,
        thermalScore: 0,
        familyScore: 0,
        acousticScore: 0,
        stabilityScore: 100,
        eldersInWarmZone: 0,
        totalElders: 0,
        hardViolationCount: 0,
        softViolationCount: 0,
      },
      violations: [],
      meta: { durationMs: 0, iterations: 0, workersUsed: 0, winningSeed: 0 },
    },
  };
}

describe('Solver Edge-Case Gauntlet (25+ tests)', () => {
  // (a) Global seat deficit
  it('(a) handles global seat deficit (408 guests / 400 seats -> 8 unseated, no crash)', () => {
    const tables: Table[] = Array.from({ length: 40 }, (_, i) =>
      makeTable(`t-${i + 1}`, (i % 8) * 3, Math.floor(i / 8) * 3, { capacity: 10 })
    );
    const guests: Guest[] = Array.from({ length: 408 }, (_, i) =>
      makeGuest(`g-${i + 1}`, `fam-${Math.floor(i / 4) + 1}`)
    );
    const state = makeState(guests, tables);
    const result = solveSeating(state, { seed: 101, timeBudgetMs: 400 });

    expect(Object.keys(result.assignments)).toHaveLength(400);
    expect(result.unseatedGuestIds).toHaveLength(8);
    expect(Number.isFinite(result.score.totalScore)).toBe(true);
    expect(result.violations.some((v) => v.code === 'UNSEATED_OVERFLOW')).toBe(true);
  });

  // (b) Wheelchair slot exhaustion
  it('(b) diagnoses wheelchair slot exhaustion with exact deficit and respects table limits', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 10, wheelchairSlots: 1 }),
      makeTable('t-2', 5, 0, { capacity: 10, wheelchairSlots: 1 }),
    ];
    const guests = [
      makeGuest('wc-1', 'f1', { tags: ['wheelchair'] }),
      makeGuest('wc-2', 'f2', { tags: ['wheelchair'] }),
      makeGuest('wc-3', 'f3', { tags: ['wheelchair'] }),
      makeGuest('wc-4', 'f4', { tags: ['wheelchair'] }),
      makeGuest('a-1', 'f1'),
      makeGuest('a-2', 'f2'),
    ];
    const state = makeState(guests, tables, [], { noOrphanFamilySplits: false });
    const feasibility = validateEventFeasibility(state);

    expect(feasibility.isFeasible).toBe(false);
    const wcDiag = feasibility.violations.find((v) => v.code === 'WHEELCHAIR_LIMIT');
    expect(wcDiag).toBeDefined();
    expect(wcDiag!.message).toContain('2');

    const result = solveSeating(state, { seed: 101 });
    // Solver never puts more wheelchairs than slots on a table
    const wcPerTable = new Map<string, number>();
    for (const g of guests) {
      const tid = result.assignments[g.id];
      if (tid && g.tags.includes('wheelchair')) {
        wcPerTable.set(tid, (wcPerTable.get(tid) ?? 0) + 1);
      }
    }
    expect(wcPerTable.get('t-1') ?? 0).toBeLessThanOrEqual(1);
    expect(wcPerTable.get('t-2') ?? 0).toBeLessThanOrEqual(1);
    expect(result.unseatedGuestIds.length).toBeGreaterThanOrEqual(2);
  });

  // (c) Wheelchair space buffer ON vs OFF
  it('(c) wheelchairSpaceBuffer ON reduces effective capacity by 1 per wheelchair', () => {
    const tables = [makeTable('t-1', 0, 0, { capacity: 4, wheelchairSlots: 2 })];
    const guests = [
      makeGuest('g-1', 'f1', { tags: ['wheelchair'] }),
      makeGuest('g-2', 'f1'),
      makeGuest('g-3', 'f1'),
      makeGuest('g-4', 'f1'),
    ];

    const bufferOn = solveSeating(
      makeState(guests, tables, [], {
        wheelchairSpaceBuffer: true,
        noOrphanFamilySplits: false,
      })
    );
    expect(Object.keys(bufferOn.assignments)).toHaveLength(3);
    expect(bufferOn.unseatedGuestIds).toHaveLength(1);

    const bufferOff = solveSeating(
      makeState(guests, tables, [], {
        wheelchairSpaceBuffer: false,
        noOrphanFamilySplits: false,
      })
    );
    expect(Object.keys(bufferOff.assignments)).toHaveLength(4);
    expect(bufferOff.unseatedGuestIds).toHaveLength(0);
    expect(bufferOff.score.hardViolationCount).toBe(0);
  });

  // (d) Indivisible family of 13 at 10-tops
  it('(d) partitions oversized family of 13 at 10-tops into balanced 7+6 split with zero orphans', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 10 }),
      makeTable('t-2', 3, 0, { capacity: 10 }),
    ];
    const guests = Array.from({ length: 13 }, (_, i) =>
      makeGuest(`fam13-${i + 1}`, 'big-family')
    );
    const state = makeState(guests, tables, [], { noOrphanFamilySplits: true });
    const result = solveSeating(state, { seed: 101 });

    expect(result.score.hardViolationCount).toBe(0);
    expect(result.unseatedGuestIds).toHaveLength(0);
    const countT1 = Object.values(result.assignments).filter((t) => t === 't-1').length;
    const countT2 = Object.values(result.assignments).filter((t) => t === 't-2').length;
    expect([countT1, countT2].sort((a, b) => a - b)).toEqual([6, 7]);
  });

  it('(d-extra) partitions family of 11 at 10-tops into balanced 6+5 split (never 10+1)', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 10 }),
      makeTable('t-2', 3, 0, { capacity: 10 }),
    ];
    const guests = Array.from({ length: 11 }, (_, i) =>
      makeGuest(`fam11-${i + 1}`, 'fam-11')
    );
    const result = solveSeating(
      makeState(guests, tables, [], { noOrphanFamilySplits: true })
    );
    expect(result.score.hardViolationCount).toBe(0);
    const c1 = Object.values(result.assignments).filter((t) => t === 't-1').length;
    const c2 = Object.values(result.assignments).filter((t) => t === 't-2').length;
    expect([c1, c2].sort((a, b) => a - b)).toEqual([5, 6]);
  });

  // (e) Transitive cycle Must(A,B)+Must(B,C)+Apart(A,C)
  it('(e) catches transitive cycle Must(A,B)+Must(B,C)+Apart(A,C) upfront and in solve result', () => {
    const tables = [
      makeTable('t-1', 0, 0),
      makeTable('t-2', 5, 0),
    ];
    const guests = [
      makeGuest('A', 'f1'),
      makeGuest('B', 'f1'),
      makeGuest('C', 'f2'),
    ];
    const constraints: Constraint[] = [
      { id: 'c1', type: 'must_sit_together', guestAId: 'A', guestBId: 'B' },
      { id: 'c2', type: 'must_sit_together', guestAId: 'B', guestBId: 'C' },
      { id: 'c3', type: 'keep_apart', guestAId: 'A', guestBId: 'C', minTableDistance: 2 },
    ];
    const state = makeState(guests, tables, constraints);
    const feasibility = validateEventFeasibility(state);
    expect(feasibility.hasFatalError).toBe(true);
    expect(feasibility.violations.some((v) => v.code === 'TRANSITIVE_CYCLE')).toBe(true);

    const result = solveSeating(state);
    expect(result.violations.some((v) => v.code === 'TRANSITIVE_CYCLE')).toBe(true);
    expect(result.score.hardViolationCount).toBeGreaterThan(0);
  });

  // (f) Proximity Keep-Apart enforces dist >= 2.0
  it('(f) enforces proximityKeepApart dist >= 2.0, not just different table', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 5 }),
      makeTable('t-2', 1.2, 0, { capacity: 5 }), // distance 1.2 < 2.0 from t-1!
      makeTable('t-3', 5.0, 0, { capacity: 5 }), // distance 5.0 >= 2.0 from t-1
    ];
    const guests = [
      makeGuest('rival-a', 'fa'),
      makeGuest('rival-b', 'fb'),
    ];
    const constraints: Constraint[] = [
      { id: 'ka-1', type: 'keep_apart', guestAId: 'rival-a', guestBId: 'rival-b', minTableDistance: 2.0 },
    ];

    const state = makeState(guests, tables, constraints, {
      proximityKeepApart: true,
      noOrphanFamilySplits: false,
    });
    const result = solveSeating(state, { seed: 101 });
    expect(result.score.hardViolationCount).toBe(0);

    const tableMap = new Map(tables.map((t) => [t.id, t]));
    const tA = tableMap.get(result.assignments['rival-a']!)!;
    const tB = tableMap.get(result.assignments['rival-b']!)!;
    expect(tA.id).not.toBe(tB.id);
    expect(tableDistance(tA, tB)).toBeGreaterThanOrEqual(2.0);
  });

  it('(f-extra) proximityKeepApart OFF allows adjacent tables within dist < 2.0 as long as different table', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 1 }),
      makeTable('t-2', 1.0, 0, { capacity: 1 }),
    ];
    const guests = [makeGuest('a', 'fa'), makeGuest('b', 'fb')];
    const constraints: Constraint[] = [
      { id: 'ka', type: 'keep_apart', guestAId: 'a', guestBId: 'b', minTableDistance: 2.0 },
    ];
    const result = solveSeating(
      makeState(guests, tables, constraints, {
        proximityKeepApart: false,
        noOrphanFamilySplits: false,
      })
    );
    expect(result.score.hardViolationCount).toBe(0);
    expect(result.assignments['a']).not.toBe(result.assignments['b']);
  });

  // (g) Over-locking deadlock
  it('(g) detects over-locking deadlock with suggested table unlock', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 2, isFrozen: true }),
      makeTable('t-2', 4, 0, { capacity: 2, isFrozen: false }),
    ];
    const guests = [
      makeGuest('g1', 'f1'),
      makeGuest('g2', 'f1'),
      makeGuest('g3', 'f2'),
      makeGuest('g4', 'f2'),
      makeGuest('g5', 'f2'),
    ];
    // t-1 is frozen with only 1 guest; 4 remaining guests cannot fit in t-2 (cap 2)
    const state = makeState(
      guests,
      tables,
      [],
      { respectLocks: true, noOrphanFamilySplits: false },
      { g1: 't-1' }
    );
    const feasibility = validateEventFeasibility(state);
    expect(feasibility.isFeasible).toBe(false);
    const lockViolation = feasibility.violations.find((v) => v.code === 'LOCK_VIOLATED');
    expect(lockViolation).toBeDefined();
    expect(lockViolation!.suggestedFix).toBeTruthy();
  });

  // (h) Guest Lock vs Table Freeze semantics
  it('(h) Guest Lock keeps guest pinned while open seats remain usable; Table Freeze rejects additions/removals', () => {
    const tables = [
      makeTable('t-locked-guest', 0, 0, { capacity: 4, isFrozen: false }),
      makeTable('t-frozen', 4, 0, { capacity: 4, isFrozen: true }),
      makeTable('t-open', 8, 0, { capacity: 4, isFrozen: false }),
    ];
    const guests = [
      makeGuest('pinned', 'f1', { isLocked: true, lockedTableId: 't-locked-guest' }),
      makeGuest('f1-b', 'f1'),
      makeGuest('frozen-occ', 'f2'),
      makeGuest('extra-1', 'f3'),
      makeGuest('extra-2', 'f3'),
    ];
    const state = makeState(
      guests,
      tables,
      [],
      { respectLocks: true, mode: 'fresh_global' },
      { 'frozen-occ': 't-frozen' }
    );
    const result = solveSeating(state, { seed: 101 });
    expect(result.score.hardViolationCount).toBe(0);
    // Pinned guest stays at t-locked-guest, and f1-b joins them in open seat!
    expect(result.assignments['pinned']).toBe('t-locked-guest');
    expect(result.assignments['f1-b']).toBe('t-locked-guest');
    // Frozen table keeps exact occupant and gets ZERO new additions
    const frozenOccupants = Object.entries(result.assignments)
      .filter(([, tid]) => tid === 't-frozen')
      .map(([gid]) => gid);
    expect(frozenOccupants).toEqual(['frozen-occ']);
  });

  it('(h-extra) respectLocks OFF allows moving locked guests and frozen tables', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 4, isFrozen: true, warmthScore: 30 }),
      makeTable('t-2', 4, 0, { capacity: 4, isFrozen: false, warmthScore: 90 }),
    ];
    const guests = [
      makeGuest('elder-1', 'f1', {
        ageGroup: 'elder',
        tags: ['elderly'],
        isLocked: true,
        lockedTableId: 't-1',
      }),
      makeGuest('elder-2', 'f1', { ageGroup: 'elder', tags: ['elderly'] }),
    ];
    const state = makeState(
      guests,
      tables,
      [],
      { respectLocks: false },
      { 'elder-1': 't-1' }
    );
    const result = solveSeating(state, { seed: 101 });
    expect(result.score.hardViolationCount).toBe(0);
    expect(result.assignments['elder-1']).toBe('t-2');
    expect(result.assignments['elder-2']).toBe('t-2');
  });

  // (i) Disabled table unseats occupants cleanly
  it('(i) disabled table unseats occupants cleanly in incremental_repair and reseats them on active tables', () => {
    const tables = [
      makeTable('t-wet', 0, 0, { capacity: 4, isDisabled: true }),
      makeTable('t-dry-1', 4, 0, { capacity: 4 }),
      makeTable('t-dry-2', 8, 0, { capacity: 4 }),
    ];
    const guests = [
      makeGuest('g1', 'f1'),
      makeGuest('g2', 'f1'),
      makeGuest('g3', 'f2'),
      makeGuest('g4', 'f2'),
    ];
    const prev = { g1: 't-wet', g2: 't-wet', g3: 't-dry-1', g4: 't-dry-1' };
    const state = makeState(
      guests,
      tables,
      [],
      { mode: 'incremental_repair' },
      prev
    );
    const result = solveSeating(state, { seed: 101 });

    expect(Object.values(result.assignments)).not.toContain('t-wet');
    expect(result.unseatedGuestIds).toEqual([]);
    expect(result.score.hardViolationCount).toBe(0);
    expect(['t-dry-1', 't-dry-2']).toContain(result.assignments['g1']);
    expect(result.assignments['g1']).toBe(result.assignments['g2']);
    expect(result.assignments['g3']).toBe('t-dry-1');
    expect(result.assignments['g4']).toBe('t-dry-1');
  });

  it('(i-extra) disabled table unseats occupants to unseatedGuestIds when remaining active tables are full', () => {
    const tables = [
      makeTable('t-wet', 0, 0, { capacity: 2, isDisabled: true }),
      makeTable('t-dry', 4, 0, { capacity: 2 }),
    ];
    const guests = [
      makeGuest('g1', 'f1'),
      makeGuest('g2', 'f1'),
      makeGuest('g3', 'f2'),
      makeGuest('g4', 'f2'),
    ];
    const prev = { g1: 't-wet', g2: 't-wet', g3: 't-dry', g4: 't-dry' };
    const result = solveSeating(
      makeState(guests, tables, [], { mode: 'incremental_repair' }, prev),
      { seed: 101 }
    );
    expect(Object.values(result.assignments)).not.toContain('t-wet');
    expect(result.assignments['g3']).toBe('t-dry');
    expect(result.assignments['g4']).toBe('t-dry');
    expect(result.unseatedGuestIds.sort()).toEqual(['g1', 'g2']);
  });

  // (j) Degenerate 0 guests / 0 heaters -> no NaN
  it('(j) degenerate 0 guests and 0 heaters produces finite scores with zero NaN', () => {
    const tables = [makeTable('t-1', 0, 0), makeTable('t-2', 4, 0)];
    const state = makeState([], tables);
    const result = solveSeating(state, { seed: 101 });

    expect(result.assignments).toEqual({});
    expect(result.unseatedGuestIds).toEqual([]);
    expect(Number.isNaN(result.score.totalScore)).toBe(false);
    expect(Number.isFinite(result.score.totalScore)).toBe(true);
    expect(Number.isFinite(result.score.thermalScore)).toBe(true);
    expect(Number.isFinite(result.score.familyScore)).toBe(true);
    expect(Number.isFinite(result.score.acousticScore)).toBe(true);
    expect(Number.isFinite(result.score.stabilityScore)).toBe(true);
    expect(Number.isFinite(result.diff.stabilityPercentage)).toBe(true);
    expect(Number.isFinite(result.diff.scoreDelta)).toBe(true);
  });

  it('(j-extra) zero active tables routes all guests cleanly to unseatedGuestIds without NaN', () => {
    const tables = [makeTable('t-1', 0, 0, { isDisabled: true })];
    const guests = [makeGuest('g1', 'f1'), makeGuest('g2', 'f1')];
    const result = solveSeating(makeState(guests, tables));
    expect(result.assignments).toEqual({});
    expect(result.unseatedGuestIds).toEqual(['g1', 'g2']);
    expect(Number.isFinite(result.score.totalScore)).toBe(true);
  });

  // (k) Messy CSV with "Sharma ji + 3", BOM, mixed booleans -> expands cleanly and solves
  it('(k) messy CSV with BOM, CRLF, mixed booleans, and "Sharma ji + 3" expands cleanly and solves with 0 hard violations', () => {
    const csv =
      '\uFEFFName,Family,Side,AgeGroup,Tags,Locked\r\n' +
      '"Sharma ji + 3",Sharma,groom,adult,"pure_veg,elderly",yes\r\n' +
      'Anita Verma + 1,Verma,bride,adult,vip,NO\r\n' +
      'Rohan Kapoor,Kapoor,mutual,adult,,0\r\n' +
      'Meera Kapoor,Kapoor,mutual,elder,elderly,false\r\n';

    const parsed = parseMessyGuestCsv(csv);
    expect(parsed.guests).toHaveLength(8);
    expect(parsed.expandedCount).toBe(4);

    const tables = [
      makeTable('t-1', 0, 0, { capacity: 10, warmthScore: 85 }),
      makeTable('t-2', 4, 0, { capacity: 10, warmthScore: 75 }),
    ];
    const state = makeState(parsed.guests, tables);
    const result = solveSeating(state, { seed: 101 });

    expect(result.score.hardViolationCount).toBe(0);
    expect(result.unseatedGuestIds).toEqual([]);
    expect(Object.keys(result.assignments)).toHaveLength(8);
  });

  // Additional targeted edge cases (bringing total well past 25+)
  it('caregiverBinding ON keeps wheelchair guest and caregiver on the exact same table', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 4, wheelchairSlots: 1, warmthScore: 85 }),
      makeTable('t-2', 4, 0, { capacity: 4, wheelchairSlots: 0, warmthScore: 95 }),
    ];
    const guests = [
      makeGuest('wc', 'f1', { tags: ['wheelchair'] }),
      makeGuest('cg', 'f2', { ageGroup: 'adult' }), // different familyId!
    ];
    const constraints: Constraint[] = [
      { id: 'cg-1', type: 'caregiver_pair', guestAId: 'wc', guestBId: 'cg' },
    ];
    const result = solveSeating(
      makeState(guests, tables, constraints, {
        caregiverBinding: true,
        noOrphanFamilySplits: false,
      })
    );
    expect(result.score.hardViolationCount).toBe(0);
    expect(result.assignments['wc']).toBe('t-1');
    expect(result.assignments['cg']).toBe('t-1');
  });

  it('caregiverBinding OFF allows caregiver to sit separately when wheelchair table is full', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 2, wheelchairSlots: 1 }),
      makeTable('t-2', 4, 0, { capacity: 2, wheelchairSlots: 0 }),
    ];
    const guests = [
      makeGuest('wc', 'f1', { tags: ['wheelchair'] }),
      makeGuest('cg', 'f2'),
    ];
    const constraints: Constraint[] = [
      { id: 'cg-1', type: 'caregiver_pair', guestAId: 'wc', guestBId: 'cg' },
    ];
    const result = solveSeating(
      makeState(guests, tables, constraints, {
        caregiverBinding: false,
        wheelchairSpaceBuffer: true, // t-1 effective cap = 1!
        noOrphanFamilySplits: false,
      })
    );
    expect(result.score.hardViolationCount).toBe(0);
    expect(result.assignments['wc']).toBe('t-1');
    expect(result.assignments['cg']).toBe('t-2');
  });

  it('elders avoid DJ noise zone when quieter warm tables are available', () => {
    const tables = [
      makeTable('t-loud', 22, 9, { capacity: 6, warmthScore: 85, noiseScore: 88 }),
      makeTable('t-quiet', 4, 5, { capacity: 6, warmthScore: 85, noiseScore: 10 }),
    ];
    const guests = [
      makeGuest('elder-1', 'f-eld', { ageGroup: 'elder', tags: ['elderly'] }),
      makeGuest('elder-2', 'f-eld', { ageGroup: 'elder', tags: ['elderly'] }),
      makeGuest('young-1', 'f-yng'),
      makeGuest('young-2', 'f-yng'),
    ];
    const result = solveSeating(makeState(guests, tables));
    expect(result.assignments['elder-1']).toBe('t-quiet');
    expect(result.assignments['elder-2']).toBe('t-quiet');
    expect(result.score.softViolationCount).toBe(0);
  });

  it('pureVegGrouping ON separates pure_veg guests from non-veg guests when space permits', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 4 }),
      makeTable('t-2', 4, 0, { capacity: 4 }),
    ];
    const guests = [
      makeGuest('v1', 'fv', { tags: ['pure_veg'] }),
      makeGuest('v2', 'fv', { tags: ['jain'] }),
      makeGuest('nv1', 'fnv'),
      makeGuest('nv2', 'fnv'),
    ];
    const result = solveSeating(
      makeState(guests, tables, [], { pureVegGrouping: true })
    );
    expect(result.score.hardViolationCount).toBe(0);
    expect(result.assignments['v1']).toBe(result.assignments['v2']);
    expect(result.assignments['nv1']).toBe(result.assignments['nv2']);
    expect(result.assignments['v1']).not.toBe(result.assignments['nv1']);
  });

  it('strictly obeys small timeBudgetMs ceiling', () => {
    const seedState = createWinterShaadiSeed(42);
    const t0 = performance.now();
    const result = solveSeating(seedState, { seed: 101, timeBudgetMs: 40 });
    const elapsed = performance.now() - t0;
    // Allow small overhead for initial constructive packing + final evaluation
    expect(elapsed).toBeLessThan(250);
    expect(Object.keys(result.assignments).length).toBe(400);
  });

  it('computeSolveDiff accurately tracks added, moved, unseated, stabilityPercentage, and tablesUnaffected', () => {
    const tables = [
      makeTable('t-1', 0, 0),
      makeTable('t-2', 4, 0),
      makeTable('t-3', 8, 0),
    ];
    const guests = [
      makeGuest('g1', 'f1'),
      makeGuest('g2', 'f1'),
      makeGuest('g3', 'f2'),
      makeGuest('g4', 'f2'),
      makeGuest('g5', 'f3'), // newly added
    ];
    const prev = { g1: 't-1', g2: 't-1', g3: 't-2', g4: 't-2' };
    const next = { g1: 't-1', g2: 't-1', g3: 't-3', g4: 't-2', g5: 't-3' };

    const diff = computeSolveDiff(guests, tables, prev, next, 72.5, 81.0);
    expect(diff.addedGuestIds).toEqual(['g5']);
    expect(diff.unseatedGuestIds).toEqual([]);
    expect(diff.stabilityPercentage).toBe(75); // 3 of 4 unchanged
    expect(diff.tablesUnaffected).toBe(1); // t-1 unaffected; t-2 & t-3 changed
    expect(diff.totalTables).toBe(3);
    expect(diff.scoreDelta).toBe(8.5);
    expect(diff.movedGuests).toHaveLength(2); // g3 (t-2->t-3) and g5 (null->t-3)
  });

  it('evaluatePlan handles zero-weight configs without NaN', () => {
    const tables = [makeTable('t-1', 0, 0)];
    const guests = [makeGuest('g1', 'f1')];
    const state = makeState(guests, tables, [], {
      weights: {
        thermalPriority: 0,
        churnResistance: 0,
        familyCohesion: 0,
        acousticComfort: 0,
        sideClustering: 0,
      },
    });
    const evaluated = evaluatePlan(state, { g1: 't-1' });
    expect(Number.isFinite(evaluated.score.totalScore)).toBe(true);
    expect(evaluated.score.hardViolationCount).toBe(0);
  });

  it('solveMultiStart respects workers=2 and workers=6 options', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 6, warmthScore: 85 }),
      makeTable('t-2', 4, 0, { capacity: 6, warmthScore: 60 }),
    ];
    const guests = [
      makeGuest('e1', 'f1', { ageGroup: 'elder', tags: ['elderly'] }),
      makeGuest('e2', 'f1', { ageGroup: 'elder', tags: ['elderly'] }),
      makeGuest('a1', 'f2'),
      makeGuest('a2', 'f2'),
    ];
    const r2 = solveMultiStart(makeState(guests, tables), { workers: 2 });
    expect(r2.meta.workersUsed).toBe(2);
    expect(r2.score.hardViolationCount).toBe(0);

    const r6 = solveMultiStart(makeState(guests, tables), { workers: 6 });
    expect(r6.meta.workersUsed).toBe(6);
    expect(r6.score.hardViolationCount).toBe(0);
  });

  it('multi-hop keep_apart conflict inside same familyId still separates feuding cousins', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 5 }),
      makeTable('t-2', 6, 0, { capacity: 5 }),
    ];
    const guests = [
      makeGuest('c1', 'shared-fam'),
      makeGuest('c2', 'shared-fam'),
      makeGuest('c3', 'shared-fam'),
      makeGuest('c4', 'shared-fam'),
    ];
    const constraints: Constraint[] = [
      { id: 'ka', type: 'keep_apart', guestAId: 'c1', guestBId: 'c3', minTableDistance: 2 },
    ];
    const result = solveSeating(makeState(guests, tables, constraints));
    expect(result.score.hardViolationCount).toBe(0);
    expect(result.assignments['c1']).not.toBe(result.assignments['c3']);
  });

  it('must_sit_together binds guests from different familyIds onto the same table', () => {
    const tables = [
      makeTable('t-1', 0, 0, { capacity: 4 }),
      makeTable('t-2', 5, 0, { capacity: 4 }),
    ];
    const guests = [
      makeGuest('a1', 'fam-a'),
      makeGuest('a2', 'fam-a'),
      makeGuest('b1', 'fam-b'),
      makeGuest('b2', 'fam-b'),
    ];
    const constraints: Constraint[] = [
      { id: 'mst', type: 'must_sit_together', guestAId: 'a1', guestBId: 'b1' },
    ];
    const result = solveSeating(
      makeState(guests, tables, constraints, { noOrphanFamilySplits: false })
    );
    expect(result.score.hardViolationCount).toBe(0);
    expect(result.assignments['a1']).toBe(result.assignments['b1']);
  });
});
