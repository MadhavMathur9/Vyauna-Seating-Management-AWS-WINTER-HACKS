import {
  solveSeating,
  withFreshThermals,
  type EventState,
  type ScoreBreakdown,
  type SolverConfig,
} from '@shaadi/core-solver';
import {
  DynamoVenueRepository,
  NotFoundError,
  OptimisticLockError,
  type VenueRepository,
} from '../lib/dynamo.js';

export const SFN_PAYLOAD_LIMIT_BYTES = 256 * 1024;

export interface SolverWorkerInput {
  eventId: string;
  activeVersion: number;
  seed: number;
  config: SolverConfig;
}

export interface SolverWorkerOutput {
  seed: number;
  score: ScoreBreakdown;
  durationMs: number;
  iterations: number;
  assignments: Record<string, string>;
  unseatedGuestIds: string[];
}

const defaultRepo = new DynamoVenueRepository();

/**
 * Step Functions State 2 Map Worker: loads EventState from repo, solves for one seed,
 * and returns a compact payload strictly under the 256 KB Step Functions limit.
 */
export async function solverWorkerHandler(
  input: SolverWorkerInput,
  repo: VenueRepository = defaultRepo,
): Promise<SolverWorkerOutput> {
  const state = await repo.getEvent(input.eventId);
  if (!state) {
    throw new NotFoundError(`Event "${input.eventId}" not found.`);
  }

  if (
    input.activeVersion !== undefined &&
    input.activeVersion !== state.activeVersion
  ) {
    throw new OptimisticLockError(
      `Optimistic lock conflict in SolverWorker for "${input.eventId}": expected activeVersion=${input.activeVersion}, actual=${state.activeVersion}.`,
      input.activeVersion,
      state.activeVersion,
    );
  }

  const workerState: EventState = withFreshThermals({
    ...state,
    config: {
      ...input.config,
      weights: { ...input.config.weights },
    },
  });

  const result = solveSeating(workerState, {
    seed: input.seed,
    mode: input.config.mode,
    timeBudgetMs: input.config.timeBudgetMs,
  });

  const output: SolverWorkerOutput = {
    seed: input.seed,
    score: result.score,
    durationMs: result.meta.durationMs,
    iterations: result.meta.iterations,
    assignments: result.assignments,
    unseatedGuestIds: result.unseatedGuestIds,
  };

  const payloadBytes = Buffer.byteLength(JSON.stringify(output), 'utf8');
  if (payloadBytes >= SFN_PAYLOAD_LIMIT_BYTES) {
    throw new Error(
      `SolverWorker output (${payloadBytes} bytes) exceeds Step Functions 256 KB payload limit.`,
    );
  }

  return output;
}

export const handler = async (
  input: SolverWorkerInput,
): Promise<SolverWorkerOutput> => {
  return solverWorkerHandler(input);
};
