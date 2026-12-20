export type GuestTag = 'elderly' | 'wheelchair' | 'infant' | 'vip' | 'kid' | 'pure_veg' | 'jain';
export type WeddingSide = 'bride' | 'groom' | 'mutual';
export type ConstraintType = 'keep_apart' | 'must_sit_together' | 'caregiver_pair';

export interface Guest {
  id: string;
  name: string;
  aliases?: string[];          // e.g. ["Dadi", "Kamla Nani"] for NL & Usher search
  familyId: string;            // Atomic grouping key
  side: WeddingSide;
  tags: GuestTag[];
  ageGroup: 'elder' | 'adult' | 'child' | 'infant';
  isLocked: boolean;           // Guest stays at current table; open seats remain usable
  lockedTableId?: string;
}

export interface Table {
  id: string;
  label: string;               // e.g. "T-01"
  x: number;                   // Logical grid X (0..24)
  y: number;                   // Logical grid Y (0..18)
  capacity: number;            // Nominal seats (typically 8 or 10)
  wheelchairSlots: number;     // Max wheelchair guests (0..2)
  isFrozen: boolean;           // Zero additions or removals allowed
  isDisabled?: boolean;        // Wet lawn / removed mid-evening
  // Dynamically computed by thermal.ts:
  warmthScore: number;         // 0..100
  noiseScore: number;          // 0..100 (proximity to DJ)
  zone: string;
}

export interface Heater {
  id: string;
  label: string;
  x: number;
  y: number;
  power: number;               // Heat radius/intensity (default 100)
  isActive: boolean;           // Toggle false to simulate gas outage
}

export interface DraughtZone {
  id: string;
  label: string;               // e.g. "South Entrance Gate"
  x: number;
  y: number;
  radius: number;
  intensity: number;           // 0..100 cold penalty
  isActive: boolean;
}

export interface DjZone {
  x: number;
  y: number;
  radius: number;
  intensity: number;
}

export interface Constraint {
  id: string;
  type: ConstraintType;
  guestAId: string;
  guestBId: string;
  minTableDistance?: number;   // Used when proximityKeepApart is ON (default 2.0 grid units)
  reason?: string;
}

export interface SolverConfig {
  preset: 'winter_comfort' | 'wedding_night_lock' | 'family_unity' | 'heater_emergency' | 'custom';
  mode: 'incremental_repair' | 'fresh_global';
  // Hard constraint toggles
  wheelchairSpaceBuffer: boolean;   // Each wheelchair reduces effective table capacity by 1
  proximityKeepApart: boolean;      // Enforce minTableDistance on floor grid, not just != tableId
  noOrphanFamilySplits: boolean;    // Min split block size = 2 (e.g. 11 -> 6+5, never 10+1)
  caregiverBinding: boolean;        // Treat caregiver_pair as unbreakable atomic block
  respectLocks: boolean;            // Enforce Guest.isLocked & Table.isFrozen
  pureVegGrouping: boolean;         // Soft/hard preference for veg/Jain tables
  // Soft objective weights (0..100)
  weights: {
    thermalPriority: number;        // Elders & infants in warm zones
    churnResistance: number;        // Penalty per moved guest (previousTableId !== newTableId)
    familyCohesion: number;         // Keep familyId on same or adjacent tables
    acousticComfort: number;        // Keep elders away from DJ
    sideClustering: number;         // Gentle bride/groom neighborhood grouping
  };
  warmZoneThreshold: number;        // 50..85 (default 70)
  // Execution controls
  parallelWorkers: 2 | 4 | 6;
  deterministicSeeds: boolean;
  timeBudgetMs: number;             // Strict per-worker cap (default 1500ms)
}

export interface Violation {
  id: string;
  severity: 'hard' | 'soft';
  code:
    | 'CAPACITY_EXCEEDED'
    | 'WHEELCHAIR_LIMIT'
    | 'KEEP_APART_BROKEN'
    | 'LOCK_VIOLATED'
    | 'TRANSITIVE_CYCLE'
    | 'COLD_ELDER'
    | 'LOUD_ELDER'
    | 'ORPHAN_SPLIT'
    | 'UNSEATED_OVERFLOW'
    | 'SPARSE_TABLE';
  message: string;
  affectedGuestIds: string[];
  affectedTableIds: string[];
  suggestedFix?: string;
}

export interface ScoreBreakdown {
  totalScore: number;               // 0..100 normalized
  thermalScore: number;
  familyScore: number;
  acousticScore: number;
  stabilityScore: number;           // % of previously seated guests unchanged
  eldersInWarmZone: number;
  totalElders: number;
  hardViolationCount: number;
  softViolationCount: number;
}

export interface MoveRecord {
  guestId: string;
  guestName: string;
  fromTableId: string | null;       // null = newly added RSVP
  toTableId: string | null;         // null = moved to unseated tray
}

export interface SolveDiff {
  addedGuestIds: string[];
  movedGuests: MoveRecord[];
  unseatedGuestIds: string[];
  stabilityPercentage: number;      // e.g. 99.2
  tablesUnaffected: number;
  totalTables: number;
  scoreDelta: number;
}

export interface PlanSnapshot {
  version: number;
  timestamp: string;
  label: string;                    // e.g. "v2 +12 Late RSVPs"
  assignments: Record<string, string>; // guestId -> tableId (compact for DynamoDB/SFN)
  unseatedGuestIds: string[];
  score: ScoreBreakdown;
  violations: Violation[];
  diff?: SolveDiff;
  meta: {
    durationMs: number;
    iterations: number;
    workersUsed: number;
    winningSeed: number;
  };
}

export interface EventState {
  eventId: string;
  title: string;
  activeVersion: number;            // Optimistic locking key
  guests: Guest[];
  tables: Table[];
  heaters: Heater[];
  draughtZones: DraughtZone[];
  djZone: DjZone;
  constraints: Constraint[];
  config: SolverConfig;
  currentPlan: PlanSnapshot;
}

// Shared contract additions

export interface SolveResult {
  assignments: Record<string, string>;
  unseatedGuestIds: string[];
  score: ScoreBreakdown;
  violations: Violation[];
  diff: SolveDiff;
  meta: PlanSnapshot['meta'];
}

export interface ValidationResult {
  isFeasible: boolean;
  hasFatalError: boolean;
  violations: Violation[];
  canonicalConstraints: Constraint[];
  effectiveCapacities: Record<string, number>;
}

export interface CsvImportResult {
  guests: Guest[];
  warnings: string[];
  expandedCount: number;
}

export interface NlRuleCandidate {
  guestId: string;
  name: string;
  familyId: string;
  side: WeddingSide;
  aliases?: string[];
}

export interface NlRuleResponse {
  status: 'proposed' | 'disambiguation_needed' | 'unrecognized' | 'error';
  message: string;
  proposedConstraint?: Omit<Constraint, 'id'>;
  proposedTableLock?: {
    tableId: string;
    tableLabel: string;
    action: 'freeze' | 'unfreeze';
  };
  candidates?: Array<{
    term: string;
    matches: NlRuleCandidate[];
  }>;
  fallbackUsed?: boolean;
}

export const DEFAULT_SOLVER_CONFIG: SolverConfig = {
  preset: 'winter_comfort',
  mode: 'fresh_global',
  wheelchairSpaceBuffer: true,
  proximityKeepApart: true,
  noOrphanFamilySplits: true,
  caregiverBinding: true,
  respectLocks: true,
  pureVegGrouping: true,
  weights: {
    thermalPriority: 85,
    churnResistance: 50,
    familyCohesion: 75,
    acousticComfort: 70,
    sideClustering: 40,
  },
  warmZoneThreshold: 70,
  parallelWorkers: 4,
  deterministicSeeds: true,
  timeBudgetMs: 1500,
};

export const SOLVER_PRESETS: Record<Exclude<SolverConfig['preset'], 'custom'>, Partial<SolverConfig>> = {
  winter_comfort: {
    preset: 'winter_comfort',
    mode: 'fresh_global',
    wheelchairSpaceBuffer: true,
    proximityKeepApart: true,
    noOrphanFamilySplits: true,
    caregiverBinding: true,
    respectLocks: true,
    pureVegGrouping: true,
    weights: {
      thermalPriority: 90,
      churnResistance: 45,
      familyCohesion: 75,
      acousticComfort: 75,
      sideClustering: 40,
    },
    warmZoneThreshold: 70,
  },
  wedding_night_lock: {
    preset: 'wedding_night_lock',
    mode: 'incremental_repair',
    wheelchairSpaceBuffer: true,
    proximityKeepApart: true,
    noOrphanFamilySplits: true,
    caregiverBinding: true,
    respectLocks: true,
    pureVegGrouping: true,
    weights: {
      thermalPriority: 75,
      churnResistance: 95,
      familyCohesion: 65,
      acousticComfort: 60,
      sideClustering: 30,
    },
    warmZoneThreshold: 68,
  },
  family_unity: {
    preset: 'family_unity',
    mode: 'fresh_global',
    wheelchairSpaceBuffer: true,
    proximityKeepApart: true,
    noOrphanFamilySplits: true,
    caregiverBinding: true,
    respectLocks: true,
    pureVegGrouping: true,
    weights: {
      thermalPriority: 70,
      churnResistance: 40,
      familyCohesion: 95,
      acousticComfort: 65,
      sideClustering: 75,
    },
    warmZoneThreshold: 65,
  },
  heater_emergency: {
    preset: 'heater_emergency',
    mode: 'incremental_repair',
    wheelchairSpaceBuffer: true,
    proximityKeepApart: true,
    noOrphanFamilySplits: true,
    caregiverBinding: true,
    respectLocks: true,
    pureVegGrouping: false,
    weights: {
      thermalPriority: 100,
      churnResistance: 80,
      familyCohesion: 55,
      acousticComfort: 50,
      sideClustering: 20,
    },
    warmZoneThreshold: 72,
  },
};
