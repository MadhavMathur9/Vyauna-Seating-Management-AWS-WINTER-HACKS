import type { DjZone, DraughtZone, Heater, Table } from './types.js';

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

/**
 * Euclidean distance between two 2D coordinates on the venue grid.
 */
export function tableDistance(
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dist = Math.hypot(dx, dy);
  return Number.isFinite(dist) ? dist : 0;
}

/**
 * Computes thermal warmth (0..100) and DJ acoustic noise (0..100) for a single table
 * using the venue spatial falloff formulas.
 */
export function computeTableEnvironment(
  table: Table,
  heaters: Heater[],
  draughtZones: DraughtZone[],
  djZone: DjZone,
): { warmthScore: number; noiseScore: number } {
  let heaterBoost = 0;
  for (const heater of heaters) {
    if (!heater.isActive) {
      continue;
    }
    const dist = tableDistance(table, heater);
    heaterBoost += heater.power / (1 + dist * dist * 0.18);
  }

  let draughtPenalty = 0;
  for (const draught of draughtZones) {
    if (!draught.isActive || draught.radius <= 0) {
      continue;
    }
    const dist = tableDistance(table, draught);
    if (dist < draught.radius) {
      draughtPenalty += draught.intensity * (1 - dist / draught.radius);
    }
  }

  const warmthScore = clamp(Math.round(35 + heaterBoost - draughtPenalty), 0, 100);

  const djDist = tableDistance(table, djZone);
  const safeDjRadius = Math.max(1, djZone.radius);
  const rawNoise = djZone.intensity * Math.max(0, 1 - djDist / safeDjRadius);
  const noiseScore = clamp(Math.round(rawNoise), 0, 100);

  return { warmthScore, noiseScore };
}

/**
 * Purely recomputes warmthScore and noiseScore for all tables in the venue.
 */
export function recomputeVenueThermals(
  tables: Table[],
  heaters: Heater[],
  draughtZones: DraughtZone[],
  djZone: DjZone,
): Table[] {
  return tables.map((table) => {
    const { warmthScore, noiseScore } = computeTableEnvironment(
      table,
      heaters,
      draughtZones,
      djZone,
    );
    return {
      ...table,
      warmthScore,
      noiseScore,
    };
  });
}
