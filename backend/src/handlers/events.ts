import {
  DescribeExecutionCommand,
  SFNClient,
  StartExecutionCommand,
} from '@aws-sdk/client-sfn';
import {
  createWinterShaadiSeed,
  withFreshThermals,
  type EventState,
  type PlanSnapshot,
  type SolverConfig,
} from '@shaadi/core-solver';
import type {
  APIGatewayProxyEvent,
  APIGatewayProxyEventV2,
  APIGatewayProxyResult,
} from 'aws-lambda';
import {
  DynamoVenueRepository,
  ItemSizeLimitError,
  NotFoundError,
  OptimisticLockError,
  type VenueRepository,
} from '../lib/dynamo.js';
import { selectBestHandler } from './selectBest.js';
import { solverWorkerHandler } from './solverWorker.js';
import { validatePlanHandler } from './validatePlan.js';

export const CORS_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export type ApiGatewayEvent = APIGatewayProxyEvent | APIGatewayProxyEventV2;

export interface EventsHandlerOptions {
  sfnClient?: SFNClient;
  stateMachineArn?: string;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
}

class BadRequestError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

function jsonResponse(
  statusCode: number,
  body: unknown,
): APIGatewayProxyResult {
  return {
    statusCode,
    headers: CORS_HEADERS,
    body: statusCode === 204 ? '' : JSON.stringify(body),
  };
}

function extractRequestMeta(event: ApiGatewayEvent): {
  method: string;
  path: string;
  eventId?: string;
  version?: string;
  bodyText: string | null;
} {
  if ('requestContext' in event && 'http' in event.requestContext) {
    const v2 = event as APIGatewayProxyEventV2;
    const rawBody =
      v2.body && v2.isBase64Encoded
        ? Buffer.from(v2.body, 'base64').toString('utf8')
        : (v2.body ?? null);
    return {
      method: v2.requestContext.http.method.toUpperCase(),
      path: v2.rawPath || v2.requestContext.http.path,
      eventId: v2.pathParameters?.eventId,
      version: v2.pathParameters?.version,
      bodyText: rawBody,
    };
  }

  const v1 = event as APIGatewayProxyEvent;
  const rawBody =
    v1.body && v1.isBase64Encoded
      ? Buffer.from(v1.body, 'base64').toString('utf8')
      : (v1.body ?? null);
  return {
    method: (v1.httpMethod || 'GET').toUpperCase(),
    path: v1.path || v1.resource || '/',
    eventId: v1.pathParameters?.eventId,
    version: v1.pathParameters?.version,
    bodyText: rawBody,
  };
}

function parseJsonBody<T>(bodyText: string | null, required = false): T | undefined {
  if (!bodyText || bodyText.trim() === '') {
    if (required) {
      throw new BadRequestError('Request body is required.');
    }
    return undefined;
  }
  try {
    return JSON.parse(bodyText) as T;
  } catch {
    throw new BadRequestError('Invalid JSON request body.');
  }
}

function parseRoute(
  path: string,
  pathParamEventId?: string,
  pathParamVersion?: string,
): {
  eventId: string;
  subResource: 'event' | 'plans' | 'solve' | 'restore';
  versionParam?: string;
} | null {
  const cleanPath = path.split('?')[0]?.replace(/\/+$/, '') ?? '';
  const restoreMatch = cleanPath.match(/\/events\/([^/]+)\/restore\/([^/]+)$/);
  if (restoreMatch) {
    const eventId = decodeURIComponent(pathParamEventId ?? restoreMatch[1]!);
    const versionParam = decodeURIComponent(pathParamVersion ?? restoreMatch[2]!);
    return { eventId, subResource: 'restore', versionParam };
  }

  const match = cleanPath.match(/\/events\/([^/]+)(?:\/(plans|solve))?$/);
  if (match) {
    const eventId = decodeURIComponent(pathParamEventId ?? match[1]!);
    const sub = match[2];
    if (sub === 'plans' || sub === 'solve') {
      return { eventId, subResource: sub };
    }
    return { eventId, subResource: 'event' };
  }
  if (pathParamEventId) {
    return { eventId: pathParamEventId, subResource: 'event' };
  }
  return null;
}

async function getOrAutoSeedEvent(
  repo: VenueRepository,
  eventId: string,
): Promise<EventState | null> {
  const existing = await repo.getEvent(eventId);
  if (existing) {
    return existing;
  }
  if (eventId === 'winter-shaadi-2026') {
    const seed = createWinterShaadiSeed(42);
    return repo.putEvent(seed);
  }
  return null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runStepFunctionsSolve(
  sfnClient: SFNClient,
  stateMachineArn: string,
  input: {
    eventId: string;
    expectedVersion: number;
    label?: string;
    config?: Partial<SolverConfig>;
  },
  pollIntervalMs: number,
  pollTimeoutMs: number,
): Promise<APIGatewayProxyResult> {
  const startRes = await sfnClient.send(
    new StartExecutionCommand({
      stateMachineArn,
      input: JSON.stringify(input),
    }),
  );

  const executionArn = startRes.executionArn;
  if (!executionArn) {
    throw new Error('Step Functions StartExecution did not return executionArn.');
  }

  const deadline = Date.now() + pollTimeoutMs;
  while (Date.now() < deadline) {
    const desc = await sfnClient.send(
      new DescribeExecutionCommand({ executionArn }),
    );
    if (desc.status === 'SUCCEEDED') {
      const parsed = desc.output ? (JSON.parse(desc.output) as Record<string, unknown>) : {};
      if (parsed.hasFatalError === true || parsed.status === 'VALIDATION_FAILED') {
        return jsonResponse(422, {
          error: 'Plan feasibility validation failed',
          ...parsed,
        });
      }
      return jsonResponse(200, parsed);
    }
    if (
      desc.status === 'FAILED' ||
      desc.status === 'TIMED_OUT' ||
      desc.status === 'ABORTED'
    ) {
      const details = `${desc.error ?? ''} ${desc.cause ?? ''}`;
      if (details.includes('OptimisticLockError')) {
        return jsonResponse(409, {
          error: 'Concurrent modification detected while committing plan.',
          code: 'OPTIMISTIC_LOCK_CONFLICT',
          expectedVersion: input.expectedVersion,
        });
      }
      throw new Error(
        `SolveStateMachine execution ${desc.status}: ${desc.error ?? 'Unknown'} ${desc.cause ?? ''}`.trim(),
      );
    }
    await delay(pollIntervalMs);
  }

  throw new Error('Timed out waiting for SolveStateMachine execution.');
}

/**
 * Factory creating the API Gateway handler for /events/{eventId} routes.
 * Supports Step Functions execution when STATE_MACHINE_ARN is set and falls
 * back to running the exact 3-stage local workflow when unset.
 */
export function createEventsHandler(
  repo: VenueRepository = new DynamoVenueRepository(),
  options: EventsHandlerOptions = {},
): (event: ApiGatewayEvent) => Promise<APIGatewayProxyResult> {
  let cachedSfnClient: SFNClient | undefined = options.sfnClient;

  return async (event: ApiGatewayEvent): Promise<APIGatewayProxyResult> => {
    try {
      const { method, path, eventId: paramEventId, version: paramVersion, bodyText } =
        extractRequestMeta(event);

      if (method === 'OPTIONS') {
        return jsonResponse(204, null);
      }

      const route = parseRoute(path, paramEventId, paramVersion);
      if (!route) {
        return jsonResponse(404, { error: `Unknown route: ${method} ${path}` });
      }

      const { eventId, subResource, versionParam } = route;

      if (method === 'GET' && subResource === 'event') {
        const state = await getOrAutoSeedEvent(repo, eventId);
        if (!state) {
          throw new NotFoundError(`Event "${eventId}" not found.`);
        }
        return jsonResponse(200, state);
      }

      if (method === 'PUT' && subResource === 'event') {
        const rawBody = parseJsonBody<
          | (EventState & { expectedVersion?: number })
          | { expectedVersion?: number; state?: EventState; eventState?: EventState }
        >(bodyText, true)!;

        const payloadState: EventState =
          'state' in rawBody && rawBody.state
            ? rawBody.state
            : 'eventState' in rawBody && rawBody.eventState
              ? rawBody.eventState
              : (rawBody as EventState);

        if (!payloadState || !Array.isArray(payloadState.guests) || !Array.isArray(payloadState.tables)) {
          throw new BadRequestError('PUT /events/{eventId} requires a valid EventState payload.');
        }

        const existing = await repo.getEvent(eventId);
        const explicitExpected =
          typeof rawBody.expectedVersion === 'number'
            ? rawBody.expectedVersion
            : typeof payloadState.activeVersion === 'number'
              ? payloadState.activeVersion
              : undefined;

        const expectedVersion = existing
          ? (explicitExpected ?? existing.activeVersion)
          : explicitExpected !== undefined && explicitExpected > 0
            ? explicitExpected
            : undefined;

        const normalized = withFreshThermals({
          ...payloadState,
          eventId,
        });

        const saved = await repo.putEvent(normalized, expectedVersion);
        return jsonResponse(200, saved);
      }

      if (method === 'GET' && subResource === 'plans') {
        const state = await getOrAutoSeedEvent(repo, eventId);
        if (!state) {
          throw new NotFoundError(`Event "${eventId}" not found.`);
        }
        const plans = await repo.listPlans(eventId);
        return jsonResponse(200, {
          eventId,
          activeVersion: state.activeVersion,
          plans,
        });
      }

      if (method === 'POST' && subResource === 'solve') {
        const state = await getOrAutoSeedEvent(repo, eventId);
        if (!state) {
          throw new NotFoundError(`Event "${eventId}" not found.`);
        }

        const body =
          parseJsonBody<{
            expectedVersion?: number;
            label?: string;
            config?: Partial<SolverConfig>;
          }>(bodyText, false) ?? {};

        const expectedVersion =
          typeof body.expectedVersion === 'number'
            ? body.expectedVersion
            : state.activeVersion;

        if (expectedVersion !== state.activeVersion) {
          throw new OptimisticLockError(
            `Optimistic lock conflict starting solve for "${eventId}": expected activeVersion=${expectedVersion}, actual=${state.activeVersion}.`,
            expectedVersion,
            state.activeVersion,
          );
        }

        const stateMachineArn =
          options.stateMachineArn ?? process.env.STATE_MACHINE_ARN;

        if (stateMachineArn && stateMachineArn.trim() !== '') {
          if (!cachedSfnClient) {
            cachedSfnClient = new SFNClient({});
          }
          return await runStepFunctionsSolve(
            cachedSfnClient,
            stateMachineArn,
            {
              eventId,
              expectedVersion,
              ...(body.label ? { label: body.label } : {}),
              ...(body.config ? { config: body.config } : {}),
            },
            options.pollIntervalMs ?? 150,
            options.pollTimeoutMs ?? 25_000,
          );
        }

        // Local 3-stage workflow fallback (ValidatePlan -> ParallelSolve -> SelectBestAndDiff)
        const validation = await validatePlanHandler(
          {
            eventId,
            expectedVersion,
            ...(body.label !== undefined ? { label: body.label } : {}),
            ...(body.config ? { config: body.config } : {}),
          },
          repo,
        );

        if (validation.hasFatalError) {
          return jsonResponse(422, {
            error: 'Plan feasibility validation failed',
            eventId: validation.eventId,
            activeVersion: validation.activeVersion,
            hasFatalError: true,
            violations: validation.violations,
          });
        }

        const candidates = await Promise.all(
          validation.seeds.map((seed) =>
            solverWorkerHandler(
              {
                eventId,
                activeVersion: validation.activeVersion,
                seed,
                config: validation.config,
              },
              repo,
            ),
          ),
        );

        const committed = await selectBestHandler(
          {
            eventId,
            expectedVersion: validation.activeVersion,
            label: validation.label,
            candidates,
            config: validation.config,
          },
          repo,
        );

        return jsonResponse(200, committed);
      }

      if (method === 'POST' && subResource === 'restore') {
        if (!versionParam || !/^\d+$/.test(versionParam)) {
          throw new BadRequestError(
            `Invalid restore version "${versionParam ?? ''}": must be a positive integer.`,
          );
        }
        const targetVersion = Number.parseInt(versionParam, 10);
        if (!Number.isSafeInteger(targetVersion) || targetVersion <= 0) {
          throw new BadRequestError(
            `Invalid restore version "${versionParam}": must be a positive integer.`,
          );
        }

        const state = await getOrAutoSeedEvent(repo, eventId);
        if (!state) {
          throw new NotFoundError(`Event "${eventId}" not found.`);
        }

        const body =
          parseJsonBody<{
            expectedVersion?: number;
          }>(bodyText, false) ?? {};

        if (
          body.expectedVersion !== undefined &&
          (typeof body.expectedVersion !== 'number' ||
            !Number.isFinite(body.expectedVersion))
        ) {
          throw new BadRequestError('expectedVersion must be a number.');
        }

        const expectedVersion =
          body.expectedVersion !== undefined
            ? body.expectedVersion
            : state.activeVersion;

        if (expectedVersion !== state.activeVersion) {
          throw new OptimisticLockError(
            `Optimistic lock conflict restoring plan v${targetVersion} for "${eventId}": expected activeVersion=${expectedVersion}, actual=${state.activeVersion}.`,
            expectedVersion,
            state.activeVersion,
          );
        }

        const plans = await repo.listPlans(eventId);
        const targetPlan = plans.find((p) => p.version === targetVersion);
        if (!targetPlan) {
          throw new NotFoundError(
            `Plan version v${targetVersion} not found for event "${eventId}".`,
          );
        }

        const nextVersion = state.activeVersion + 1;
        const restoredSnapshot: PlanSnapshot = {
          version: nextVersion,
          timestamp: new Date().toISOString(),
          label: `Restored from v${targetVersion}`,
          assignments: { ...targetPlan.assignments },
          unseatedGuestIds: [...targetPlan.unseatedGuestIds],
          score: { ...targetPlan.score },
          violations: [...targetPlan.violations],
          meta: { ...targetPlan.meta },
        };

        const committed = await repo.commitPlan({
          eventId,
          expectedVersion,
          snapshot: restoredSnapshot,
        });

        return jsonResponse(200, committed);
      }

      return jsonResponse(405, {
        error: `Method ${method} not allowed on ${path}`,
      });
    } catch (err) {
      if (err instanceof OptimisticLockError) {
        return jsonResponse(409, {
          error: err.message,
          code: 'OPTIMISTIC_LOCK_CONFLICT',
          expectedVersion: err.expectedVersion,
          actualVersion: err.actualVersion,
        });
      }
      if (err instanceof NotFoundError) {
        return jsonResponse(404, {
          error: err.message,
          code: 'NOT_FOUND',
        });
      }
      if (err instanceof ItemSizeLimitError) {
        return jsonResponse(413, {
          error: err.message,
          code: 'ITEM_SIZE_LIMIT',
          byteLength: err.byteLength,
          limitBytes: err.limitBytes,
        });
      }
      if (err instanceof BadRequestError) {
        return jsonResponse(400, {
          error: err.message,
          code: 'BAD_REQUEST',
        });
      }

      const message =
        err instanceof Error ? err.message : 'Internal server error';
      return jsonResponse(500, { error: message, code: 'INTERNAL_ERROR' });
    }
  };
}

export const handler = createEventsHandler();
