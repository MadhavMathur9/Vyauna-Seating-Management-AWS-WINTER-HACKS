import { DEFAULT_SOLVER_CONFIG, type SolverConfig } from '@shaadi/core-solver';

export const BACKEND_VERSION = '1.0.0';

export function getDefaultSolverConfig(): SolverConfig {
  return DEFAULT_SOLVER_CONFIG;
}

export {
  DYNAMO_ITEM_LIMIT_BYTES,
  DynamoVenueRepository,
  InMemoryVenueRepository,
  ItemSizeLimitError,
  NotFoundError,
  OptimisticLockError,
  assertUnderDynamoItemLimit,
  formatPlanSortKey,
  type CommitPlanInput,
  type DynamoVenueRepositoryOptions,
  type VenueRepository,
} from './lib/dynamo.js';

export {
  CORS_HEADERS,
  createEventsHandler,
  handler as eventsHandler,
  type ApiGatewayEvent,
  type EventsHandlerOptions,
} from './handlers/events.js';

export {
  DETERMINISTIC_WORKER_SEEDS,
  handler as validatePlanLambdaHandler,
  validatePlanHandler,
  type ValidatePlanInput,
  type ValidatePlanOutput,
} from './handlers/validatePlan.js';

export {
  SFN_PAYLOAD_LIMIT_BYTES,
  handler as solverWorkerLambdaHandler,
  solverWorkerHandler,
  type SolverWorkerInput,
  type SolverWorkerOutput,
} from './handlers/solverWorker.js';

export {
  handler as selectBestLambdaHandler,
  pickBestCandidate,
  selectBestHandler,
  type SelectBestInput,
  type SelectBestOutput,
} from './handlers/selectBest.js';

export {
  DEFAULT_NL_TIMEOUT_MS,
  createNlRuleTools,
  createNlRulesHandler,
  createStrandsNlAgent,
  handler as nlRulesHandler,
  parseNaturalLanguageRule,
  parseRuleLocally,
  searchGuestsByNameOrAlias,
  type NlAgentRunner,
  type NlAgentRunnerInput,
  type NlRuleToolsBundle,
  type NlRulesHandlerOptions,
  type ParseNlRuleInput,
} from './handlers/nlRules.js';
