import {
  computeSolveDiff,
  evaluatePlan,
  withFreshThermals,
  type EventState,
  type PlanSnapshot,
  type SolverConfig,
} from '@shaadi/core-solver';
import {
  DynamoVenueRepository,
  NotFoundError,
  OptimisticLockError,
  type VenueRepository,
} from '../lib/dynamo.js';
import type { SolverWorkerOutput } from './solverWorker.js';

export interface SelectBestInput {
  eventId: string;
  expectedVersion: number;
  label?: string;
  candidates: SolverWorkerOutput[];
  config?: SolverConfig;
}

export interface SelectBestOutput {
  eventState: EventState;
  snapshot: PlanSnapshot;
}

const defaultRepo = new DynamoVenueRepository();

export function pickBestCandidate(
  candidates: SolverWorkerOutput[],
): SolverWorkerOutput {
  if (candidates.length === 0) {
    throw new Error('SelectBest received zero solver candidates.');
  }
  const sorted = [...candidates].sort((a, b) => {
    if (a.score.hardViolationCount !== b.score.hardViolationCount) {
      return a.score.hardViolationCount - b.score.hardViolationCount;
    }
    if (a.score.totalScore !== b.score.totalScore) {
      return b.score.totalScore - a.score.totalScore;
    }
    return a.seed - b.seed;
  });
  return sorted[0]!;
}

/**
 * Step Functions State 3: selects the best candidate, computes SolveDiff against
 * currentPlan, writes immutable PlanSnapshot, and advances activeVersion with
 * DynamoDB optimistic locking (409 on conflict).
 */
export async function selectBestHandler(
  input: SelectBestInput,
  repo: VenueRepository = defaultRepo,
): Promise<SelectBestOutput> {
  const winner = pickBestCandidate(input.candidates);

  const eventState = await repo.getEvent(input.eventId);
  if (!eventState) {
    throw new NotFoundError(`Event "${input.eventId}" not found.`);
  }

  if (eventState.activeVersion !== input.expectedVersion) {
    throw new OptimisticLockError(
      `Optimistic lock conflict in SelectBest for "${input.eventId}": expected activeVersion=${input.expectedVersion}, actual=${eventState.activeVersion}.`,
      input.expectedVersion,
      eventState.activeVersion,
    );
  }

  const nextConfig = input.config
    ? { ...input.config, weights: { ...input.config.weights } }
    : eventState.config;

  const evalState: EventState = withFreshThermals({
    ...eventState,
    config: nextConfig,
  });

  const prevAssignments = eventState.currentPlan?.assignments ?? {};
  const { score, violations } = evaluatePlan(
    evalState,
    winner.assignments,
    prevAssignments,
  );

  const prevScore =
    Object.keys(prevAssignments).length > 0
      ? (eventState.currentPlan?.score.totalScore ?? 0)
      : 0;

  const diff = computeSolveDiff(
    evalState.guests,
    evalState.tables,
    prevAssignments,
    winner.assignments,
    prevScore,
    score.totalScore,
  );

  const nextVersion = input.expectedVersion + 1;
  const totalDurationMs =
    Math.round(
      input.candidates.reduce((sum, c) => sum + c.durationMs, 0) * 100,
    ) / 100;
  const totalIterations = input.candidates.reduce(
    (sum, c) => sum + c.iterations,
    0,
  );

  const customLabel = input.label?.trim();
  const snapshot: PlanSnapshot = {
    version: nextVersion,
    timestamp: new Date().toISOString(),
    label: customLabel
      ? customLabel
      : `v${nextVersion} Solved (Seed ${winner.seed})`,
    assignments: winner.assignments,
    unseatedGuestIds: winner.unseatedGuestIds,
    score,
    violations,
    diff,
    meta: {
      durationMs: totalDurationMs,
      iterations: totalIterations,
      workersUsed: input.candidates.length,
      winningSeed: winner.seed,
    },
  };

  return repo.commitPlan({
    eventId: input.eventId,
    expectedVersion: input.expectedVersion,
    snapshot,
    ...(input.config ? { updatedState: { config: nextConfig } } : {}),
  });
}

export const handler = async (
  input: SelectBestInput,
): Promise<SelectBestOutput> => {
  return selectBestHandler(input);
};
