import { describe, expect, it } from 'vitest';
import {
  computeTableEnvironment,
  recomputeVenueThermals,
  tableDistance,
} from '../src/thermal.js';
import type { DjZone, DraughtZone, Heater, Table } from '../src/types.js';

function makeTable(overrides: Partial<Table> = {}): Table {
  return {
    id: 't1',
    label: 'T-01',
    x: 0,
    y: 0,
    capacity: 10,
    wheelchairSlots: 1,
    isFrozen: false,
    warmthScore: 0,
    noiseScore: 0,
    zone: 'central',
    ...overrides,
  };
}

describe('thermal.ts', () => {
  it('computes Euclidean tableDistance accurately', () => {
    expect(tableDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(tableDistance({ x: 2, y: 5 }, { x: 2, y: 5 })).toBe(0);
    expect(tableDistance({ x: -1, y: -1 }, { x: 2, y: 3 })).toBe(5);
  });

  it('computes exact warmthScore and noiseScore spatial falloff formulas', () => {
    const table = makeTable({ x: 4, y: 3 });
    const heaters: Heater[] = [
      { id: 'h1', label: 'H1', x: 4, y: 3, power: 60, isActive: true }, // dist=0 => +60
      { id: 'h2', label: 'H2', x: 4, y: 5, power: 40, isActive: true }, // dist=2 => 40/(1 + 4*0.18) = 40/1.72 = 23.2558...
      { id: 'h3', label: 'H3', x: 4, y: 3, power: 100, isActive: false }, // inactive => 0
    ];
    const draughts: DraughtZone[] = [
      {
        id: 'd1',
        label: 'Gate',
        x: 1,
        y: 3,
        radius: 6,
        intensity: 40,
        isActive: true,
      }, // dist=3 => 40 * (1 - 3/6) = 20
      {
        id: 'd2',
        label: 'Far Gate',
        x: 20,
        y: 20,
        radius: 5,
        intensity: 50,
        isActive: true,
      }, // outside radius => 0
      {
        id: 'd3',
        label: 'Closed Door',
        x: 4,
        y: 3,
        radius: 10,
        intensity: 90,
        isActive: false,
      }, // inactive => 0
    ];
    const dj: DjZone = { x: 4, y: 6, radius: 10, intensity: 100 }; // dist=3 => 100 * (1 - 3/10) = 70

    const env = computeTableEnvironment(table, heaters, draughts, dj);
    // 35 + 60 + 23.2558 - 20 = 98.2558 -> 98
    expect(env.warmthScore).toBe(98);
    expect(env.noiseScore).toBe(70);
  });

  it('clamps warmthScore and noiseScore to [0, 100]', () => {
    const hotTable = makeTable({ x: 0, y: 0 });
    const coldTable = makeTable({ x: 10, y: 10 });
    const heaters: Heater[] = [
      { id: 'h1', label: 'Blast', x: 0, y: 0, power: 200, isActive: true },
    ];
    const draughts: DraughtZone[] = [
      {
        id: 'd1',
        label: 'Arctic',
        x: 10,
        y: 10,
        radius: 5,
        intensity: 90,
        isActive: true,
      },
    ];
    const dj: DjZone = { x: 0, y: 0, radius: 5, intensity: 150 };

    const hotEnv = computeTableEnvironment(hotTable, heaters, draughts, dj);
    expect(hotEnv.warmthScore).toBe(100);
    expect(hotEnv.noiseScore).toBe(100);

    const coldEnv = computeTableEnvironment(coldTable, heaters, draughts, dj);
    expect(coldEnv.warmthScore).toBe(0);
    expect(coldEnv.noiseScore).toBe(0);
  });

  it('handles degenerate inputs (0 heaters, 0 draughts, 0 dj radius) without NaN', () => {
    const table = makeTable({ x: 0, y: 0 });
    const djZeroRadius: DjZone = { x: 0, y: 0, radius: 0, intensity: 80 };
    const draughtZeroRadius: DraughtZone[] = [
      { id: 'd0', label: 'Zero', x: 0, y: 0, radius: 0, intensity: 50, isActive: true },
    ];

    const env = computeTableEnvironment(table, [], draughtZeroRadius, djZeroRadius);
    expect(Number.isNaN(env.warmthScore)).toBe(false);
    expect(Number.isNaN(env.noiseScore)).toBe(false);
    expect(env.warmthScore).toBe(35);
    expect(env.noiseScore).toBe(80);
  });

  it('drops warmth immediately when a heater is toggled inactive via recomputeVenueThermals', () => {
    const tables = [
      makeTable({ id: 't1', label: 'T-01', x: 2, y: 2 }),
      makeTable({ id: 't2', label: 'T-02', x: 12, y: 12 }),
    ];
    const heaterOn: Heater[] = [
      { id: 'h1', label: 'H1', x: 2, y: 2, power: 55, isActive: true },
    ];
    const heaterOff: Heater[] = [{ ...heaterOn[0]!, isActive: false }];
    const dj: DjZone = { x: 20, y: 20, radius: 8, intensity: 90 };

    const warmTables = recomputeVenueThermals(tables, heaterOn, [], dj);
    expect(warmTables[0]!.warmthScore).toBe(90);
    expect(warmTables[1]!.warmthScore).toBeLessThan(40);
    // Input tables must not be mutated
    expect(tables[0]!.warmthScore).toBe(0);

    const outageTables = recomputeVenueThermals(warmTables, heaterOff, [], dj);
    expect(outageTables[0]!.warmthScore).toBe(35);
    expect(warmTables[0]!.warmthScore).toBe(90);
  });
});
