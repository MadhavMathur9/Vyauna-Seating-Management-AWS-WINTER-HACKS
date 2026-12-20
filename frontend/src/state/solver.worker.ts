import { solveMultiStart, type EventState, type SolveResult, type SolverConfig } from '@shaadi/core-solver';

export interface SolverWorkerRequest {
  id: number;
  state: EventState;
  modeOverride?: SolverConfig['mode'];
}

export interface SolverWorkerResponse {
  id: number;
  result?: SolveResult;
  error?: string;
}

const DEFAULT_SEEDS = [101, 202, 303, 404, 505, 606];

export function executeMultiStartSolve(
  state: EventState,
  modeOverride?: SolverConfig['mode'],
): SolveResult {
  const effectiveConfig: SolverConfig = modeOverride
    ? { ...state.config, mode: modeOverride }
    : state.config;
  const effectiveState: EventState = {
    ...state,
    config: effectiveConfig,
  };

  const workers = effectiveConfig.parallelWorkers;
  const seeds = effectiveConfig.deterministicSeeds
    ? DEFAULT_SEEDS.slice(0, workers)
    : Array.from({ length: workers }, (_, idx) => {
        const base = Date.now() % 100_000;
        return base + (idx + 1) * 137;
      });

  return solveMultiStart(effectiveState, { workers, seeds });
}

if (typeof self !== 'undefined' && typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function') {
  self.onmessage = (event: MessageEvent<SolverWorkerRequest>) => {
    const { id, state, modeOverride } = event.data;
    try {
      const result = executeMultiStartSolve(state, modeOverride);
      const response: SolverWorkerResponse = { id, result };
      self.postMessage(response);
    } catch (err) {
      const response: SolverWorkerResponse = {
        id,
        error: err instanceof Error ? err.message : 'Solver worker failed',
      };
      self.postMessage(response);
    }
  };
}
