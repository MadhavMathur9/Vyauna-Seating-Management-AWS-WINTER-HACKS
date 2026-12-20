import {
  validateEventFeasibility,
  withFreshThermals,
  type EventState,
  type SolverConfig,
  type Violation,
} from '@shaadi/core-solver';
import {
  DynamoVenueRepository,
  NotFoundError,
  OptimisticLockError,
  type VenueRepository,
} from '../lib/dynamo.js';

export const DETERMINISTIC_WORKER_SEEDS = [101, 202, 303, 404, 505, 606] as const;

export interface ValidatePlanInput {
  eventId: string;
  expectedVersion?: number;
  label?: string;
  config?: Partial<SolverConfig>;
}

export interface ValidatePlanOutput {
  eventId: string;
  activeVersion: number;
  label: string;
  hasFatalError: boolean;
  violations: Violation[];
  seeds: number[];
  config: SolverConfig;
}

const defaultRepo = new DynamoVenueRepository();

function mergeSolverConfig(
  base: SolverConfig,
  override?: Partial<SolverConfig>,
): SolverConfig {
  if (!override) {
    return {
      ...base,
      weights: { ...base.weights },
    };
  }
  return {
    ...base,
    ...override,
    weights: {
      ...base.weights,
      ...(override.weights ?? {}),
    },
  };
}

function buildWorkerSeeds(config: SolverConfig): number[] {
  const workers = Math.max(1, Math.min(6, config.parallelWorkers ?? 4));
  if (config.deterministicSeeds) {
    return DETERMINISTIC_WORKER_SEEDS.slice(0, workers);
  }
  const base = Math.floor(Date.now() % 100_000) + 1;
  return Array.from({ length: workers }, (_, idx) => base + idx * 101);
}

/**
 * Step Functions State 1: loads EventState, runs upfront feasibility validation,
 * and returns compact { eventId, activeVersion, hasFatalError, violations, seeds, config }.
 */
export async function validatePlanHandler(
  input: ValidatePlanInput,
  repo: VenueRepository = defaultRepo,
): Promise<ValidatePlanOutput> {
  const state = await repo.getEvent(input.eventId);
  if (!state) {
    throw new NotFoundError(`Event "${input.eventId}" not found.`);
  }

  if (
    input.expectedVersion !== undefined &&
    input.expectedVersion !== state.activeVersion
  ) {
    throw new OptimisticLockError(
      `Optimistic lock conflict in ValidatePlan for "${input.eventId}": expected activeVersion=${input.expectedVersion}, actual=${state.activeVersion}.`,
      input.expectedVersion,
      state.activeVersion,
    );
  }

  const mergedConfig = mergeSolverConfig(state.config, input.config);
  const evalState: EventState = withFreshThermals({
    ...state,
    config: mergedConfig,
  });

  const validation = validateEventFeasibility(evalState);
  const seeds = buildWorkerSeeds(mergedConfig);

  return {
    eventId: state.eventId,
    activeVersion: state.activeVersion,
    label: input.label ?? '',
    hasFatalError: validation.hasFatalError,
    violations: validation.violations,
    seeds,
    config: mergedConfig,
  };
}

export const handler = async (
  input: ValidatePlanInput,
): Promise<ValidatePlanOutput> => {
  return validatePlanHandler(input);
};
