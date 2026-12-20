import { describe, expect, it } from 'vitest';
import { createLateRsvpBatch, createWinterShaadiSeed } from '../src/seed.js';
import { computeSolveDiff, evaluatePlan } from '../src/scoring.js';
import { createMulberry32, solveMultiStart, solveSeating } from '../src/solver.js';
import { recomputeVenueThermals, tableDistance } from '../src/thermal.js';
import { SOLVER_PRESETS, type EventState } from '../src/types.js';

function applyPreset(
  state: EventState,
  preset: Exclude<EventState['config']['preset'], 'custom'>
): EventState {
  return {
    ...state,
    config: {
      ...state.config,
      ...SOLVER_PRESETS[preset],
      weights: {
        ...state.config.weights,
        ...(SOLVER_PRESETS[preset].weights ?? {}),
      },
    },
  };
}

describe('Solver Benchmark & Determinism Suite', () => {
  it('1. Determinism: same seed + same EventState produces bit-identical assignments and totalScore across 5 runs', () => {
    const base = createWinterShaadiSeed(42);
    const runs = Array.from({ length: 5 }, () =>
      solveSeating(base, { seed: 202, timeBudgetMs: 800 })
    );

    const first = runs[0]!;
    for (let i = 1; i < runs.length; i++) {
      expect(runs[i]!.assignments).toEqual(first.assignments);
      expect(runs[i]!.unseatedGuestIds).toEqual(first.unseatedGuestIds);
      expect(runs[i]!.score.totalScore).toBe(first.score.totalScore);
      expect(runs[i]!.score.eldersInWarmZone).toBe(first.score.eldersInWarmZone);
      expect(runs[i]!.meta.iterations).toBe(first.meta.iterations);
    }

    // Multi-start determinism across 5 runs as well
    const multiRuns = Array.from({ length: 5 }, () =>
      solveMultiStart(base, { workers: 4 })
    );
    for (let i = 1; i < multiRuns.length; i++) {
      expect(multiRuns[i]!.assignments).toEqual(multiRuns[0]!.assignments);
      expect(multiRuns[i]!.score.totalScore).toBe(multiRuns[0]!.score.totalScore);
      expect(multiRuns[i]!.meta.winningSeed).toBe(multiRuns[0]!.meta.winningSeed);
    }
  });

  it('PRNG Mulberry32 is deterministic and never outside [0, 1)', () => {
    const a = createMulberry32(101);
    const b = createMulberry32(101);
    for (let i = 0; i < 100; i++) {
      const va = a();
      const vb = b();
      expect(va).toBe(vb);
      expect(va).toBeGreaterThanOrEqual(0);
      expect(va).toBeLessThan(1);
    }
  });

  it('2. 400-Guest Cold Benchmark: completes in < 1,800ms, 0 hard violations, >= 90% elders in warm zone, 100% wheelchair/keep-apart compliance', () => {
    const seedState = createWinterShaadiSeed(42);
    expect(seedState.guests.length).toBe(400);

    const t0 = performance.now();
    const result = solveMultiStart(seedState, { workers: 4 });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(1800);
    expect(result.meta.durationMs).toBeLessThan(1800);
    expect(result.unseatedGuestIds).toEqual([]);
    expect(Object.keys(result.assignments).length).toBe(400);
    expect(result.score.hardViolationCount).toBe(0);

    const elderRatio =
      result.score.eldersInWarmZone / Math.max(1, result.score.totalElders);
    expect(elderRatio).toBeGreaterThanOrEqual(0.9);

    // Verify 100% wheelchair and keep_apart compliance explicitly
    const wcViolations = result.violations.filter((v) => v.code === 'WHEELCHAIR_LIMIT');
    const kaViolations = result.violations.filter((v) => v.code === 'KEEP_APART_BROKEN');
    expect(wcViolations).toHaveLength(0);
    expect(kaViolations).toHaveLength(0);

    // Verify throughput >= 25,000 iterations/sec on single-worker SA
    const single = solveSeating(seedState, { seed: 101, timeBudgetMs: 1000 });
    expect(single.score.hardViolationCount).toBe(0);
    const itersPerSec =
      (single.meta.iterations / Math.max(1, single.meta.durationMs)) * 1000;
    expect(itersPerSec).toBeGreaterThanOrEqual(25000);
  });

  it('3. Minimal-Churn Late RSVP: adding 12-person batch solves in < 1,200ms, seats all 12, 0 hard violations, >= 96% stability (<= 16 moved)', () => {
    const base = createWinterShaadiSeed(42);
    const initialSolve = solveMultiStart(base, { workers: 4 });
    expect(initialSolve.score.hardViolationCount).toBe(0);

    const { newGuests, newConstraints } = createLateRsvpBatch(base.guests);
    expect(newGuests).toHaveLength(12);

    const updatedState = applyPreset(
      {
        ...base,
        activeVersion: 2,
        guests: [...base.guests, ...newGuests],
        constraints: [...base.constraints, ...newConstraints],
        currentPlan: {
          ...base.currentPlan,
          version: 1,
          assignments: initialSolve.assignments,
          unseatedGuestIds: initialSolve.unseatedGuestIds,
          score: initialSolve.score,
          violations: initialSolve.violations,
        },
      },
      'wedding_night_lock'
    );

    const t0 = performance.now();
    const repairResult = solveSeating(updatedState, {
      seed: 101,
      mode: 'incremental_repair',
      timeBudgetMs: 1000,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(1200);
    expect(repairResult.unseatedGuestIds).toEqual([]);
    expect(Object.keys(repairResult.assignments).length).toBe(412);
    expect(repairResult.score.hardViolationCount).toBe(0);

    for (const g of newGuests) {
      expect(repairResult.assignments[g.id]).toBeDefined();
    }

    const existingGuestsMoved = repairResult.diff.movedGuests.filter(
      (m) => m.fromTableId !== null
    );
    expect(existingGuestsMoved.length).toBeLessThanOrEqual(16);
    expect(repairResult.diff.stabilityPercentage).toBeGreaterThanOrEqual(96);
    expect(repairResult.score.stabilityScore).toBeGreaterThanOrEqual(96);

    // Check keep_apart distance on newly added keep_apart constraint
    const tableMap = new Map(updatedState.tables.map((t) => [t.id, t]));
    for (const c of newConstraints) {
      if (c.type === 'keep_apart') {
        const tA = tableMap.get(repairResult.assignments[c.guestAId]!);
        const tB = tableMap.get(repairResult.assignments[c.guestBId]!);
        expect(tA).toBeDefined();
        expect(tB).toBeDefined();
        expect(tableDistance(tA!, tB!)).toBeGreaterThanOrEqual(
          c.minTableDistance ?? 2.0
        );
      }
    }
  });

  it('4. Heater Outage Repair: turning off 2 active heaters drops warmth immediately; heater_emergency repair moves affected elders to warm tables with 0 hard violations', () => {
    const base = createWinterShaadiSeed(42);
    const initialSolve = solveMultiStart(base, { workers: 4 });
    expect(initialSolve.score.hardViolationCount).toBe(0);

    // Turn off 2 active heaters (heater-1 and heater-3 on West/North-West)
    const outageHeaters = base.heaters.map((h, idx) =>
      idx === 0 || idx === 2 ? { ...h, isActive: false } : h
    );
    const chilledTables = recomputeVenueThermals(
      base.tables,
      outageHeaters,
      base.draughtZones,
      base.djZone
    );

    const droppedTables = chilledTables.filter((ct, idx) => {
      const orig = base.tables[idx]!;
      return ct.warmthScore < orig.warmthScore;
    });
    expect(droppedTables.length).toBeGreaterThan(0);

    const outageState = applyPreset(
      {
        ...base,
        heaters: outageHeaters,
        tables: chilledTables,
        currentPlan: {
          ...base.currentPlan,
          version: 1,
          assignments: initialSolve.assignments,
          unseatedGuestIds: initialSolve.unseatedGuestIds,
          score: initialSolve.score,
          violations: initialSolve.violations,
        },
      },
      'heater_emergency'
    );

    const preRepairEval = evaluatePlan(outageState, initialSolve.assignments);
    const repaired = solveSeating(outageState, {
      seed: 101,
      mode: 'incremental_repair',
      timeBudgetMs: 1000,
    });

    expect(repaired.score.hardViolationCount).toBe(0);
    expect(repaired.unseatedGuestIds).toEqual([]);
    expect(repaired.score.eldersInWarmZone).toBeGreaterThan(
      preRepairEval.score.eldersInWarmZone
    );
    expect(
      repaired.score.eldersInWarmZone / Math.max(1, repaired.score.totalElders)
    ).toBeGreaterThanOrEqual(0.9);
    expect(repaired.score.thermalScore).toBeGreaterThan(
      preRepairEval.score.thermalScore
    );

    const diff = computeSolveDiff(
      outageState.guests,
      outageState.tables,
      initialSolve.assignments,
      repaired.assignments,
      preRepairEval.score.totalScore,
      repaired.score.totalScore
    );
    expect(diff.unseatedGuestIds).toEqual([]);
    expect(diff.stabilityPercentage).toBeGreaterThanOrEqual(75);
  });
});
