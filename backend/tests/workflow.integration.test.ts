import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWinterShaadiSeed } from '@shaadi/core-solver';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { createEventsHandler } from '../src/handlers/events.js';
import { selectBestHandler } from '../src/handlers/selectBest.js';
import { solverWorkerHandler } from '../src/handlers/solverWorker.js';
import { validatePlanHandler } from '../src/handlers/validatePlan.js';
import {
  DYNAMO_ITEM_LIMIT_BYTES,
  InMemoryVenueRepository,
  ItemSizeLimitError,
  OptimisticLockError,
  assertUnderDynamoItemLimit,
  formatPlanSortKey,
} from '../src/lib/dynamo.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = resolve(__dirname, '..');

function makeApiEvent(
  httpMethod: string,
  path: string,
  eventId?: string,
  body?: unknown,
): APIGatewayProxyEvent {
  return {
    httpMethod,
    path,
    resource: path,
    pathParameters: eventId ? { eventId } : null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    headers: { 'Content-Type': 'application/json' },
    multiValueHeaders: {},
    body: body !== undefined ? JSON.stringify(body) : null,
    isBase64Encoded: false,
    stageVariables: null,
    requestContext: {} as APIGatewayProxyEvent['requestContext'],
  };
}

describe('SAM template and Step Functions ASL validation', () => {
  it('parses and validates backend/template.yaml resources, CORS, tables, state machine, and 5 nodejs22.x Lambdas', () => {
    const rawYaml = readFileSync(resolve(backendRoot, 'template.yaml'), 'utf8');
    const template = YAML.parse(rawYaml) as Record<string, unknown>;

    expect(template.AWSTemplateFormatVersion).toBe('2010-09-09');
    expect(template.Transform).toBe('AWS::Serverless-2016-10-31');

    const resources = template.Resources as Record<
      string,
      { Type: string; Properties?: Record<string, unknown> }
    >;
    expect(resources).toBeDefined();

    // DynamoDB Tables
    const eventsTable = resources.EventsTable;
    expect(eventsTable?.Type).toBe('AWS::DynamoDB::Table');
    expect(eventsTable?.Properties?.KeySchema).toEqual([
      { AttributeName: 'eventId', KeyType: 'HASH' },
    ]);

    const plansTable = resources.PlansTable;
    expect(plansTable?.Type).toBe('AWS::DynamoDB::Table');
    expect(plansTable?.Properties?.KeySchema).toEqual([
      { AttributeName: 'eventId', KeyType: 'HASH' },
      { AttributeName: 'sk', KeyType: 'RANGE' },
    ]);

    // API Gateway CORS
    const api = resources.ShaadiApi;
    expect(api?.Type).toBe('AWS::Serverless::Api');
    expect(api?.Properties?.Cors).toEqual({
      AllowOrigin: "'*'",
      AllowMethods: "'GET,POST,PUT,OPTIONS'",
      AllowHeaders: "'Content-Type'",
    });

    // Step Functions StateMachine
    const sm = resources.SolveStateMachine;
    expect(sm?.Type).toBe('AWS::Serverless::StateMachine');
    expect(sm?.Properties?.DefinitionUri).toBe('statemachine/solve-workflow.asl.json');
    const subs = sm?.Properties?.DefinitionSubstitutions as Record<string, unknown>;
    expect(subs).toHaveProperty('ValidatePlanArn');
    expect(subs).toHaveProperty('SolverWorkerArn');
    expect(subs).toHaveProperty('SelectBestArn');

    // 5 Lambda Functions with nodejs22.x runtime
    const fnNames = [
      'EventsFunction',
      'ValidatePlanFunction',
      'SolverWorkerFunction',
      'SelectBestFunction',
      'NlRulesFunction',
    ] as const;

    for (const fnName of fnNames) {
      const fn = resources[fnName];
      expect(fn?.Type).toBe('AWS::Serverless::Function');
      expect(fn?.Properties?.Runtime).toBe('nodejs22.x');
    }

    // EventsFunction has states:DescribeExecution permission and RestorePlan API event
    const eventsFn = resources.EventsFunction;
    const eventsPolicies = eventsFn?.Properties?.Policies as Array<Record<string, unknown>>;
    const describePolicy = eventsPolicies.find((p) => 'Statement' in p)?.Statement as
      | Array<{ Effect: string; Action: string[]; Resource: unknown }>
      | undefined;
    expect(describePolicy).toBeDefined();
    expect(describePolicy?.[0]).toEqual({
      Effect: 'Allow',
      Action: ['states:DescribeExecution'],
      Resource: {
        'Fn::Sub':
          'arn:${AWS::Partition}:states:${AWS::Region}:${AWS::AccountId}:execution:${SolveStateMachine.Name}:*',
      },
    });

    const eventsApi = eventsFn?.Properties?.Events as Record<
      string,
      { Type: string; Properties: { Path: string; Method: string } }
    >;
    expect(eventsApi.RestorePlan).toBeDefined();
    expect(eventsApi.RestorePlan?.Type).toBe('Api');
    expect(eventsApi.RestorePlan?.Properties?.Path).toBe(
      '/events/{eventId}/restore/{version}',
    );
    expect(eventsApi.RestorePlan?.Properties?.Method).toBe('POST');
  });

  it('parses and validates backend/statemachine/solve-workflow.asl.json states and Map configuration', () => {
    const rawAsl = readFileSync(
      resolve(backendRoot, 'statemachine/solve-workflow.asl.json'),
      'utf8',
    );
    const asl = JSON.parse(rawAsl) as {
      StartAt: string;
      States: Record<string, Record<string, unknown>>;
    };

    expect(asl.StartAt).toBe('ValidatePlan');

    const states = asl.States;
    expect(Object.keys(states)).toEqual(
      expect.arrayContaining([
        'ValidatePlan',
        'CheckFeasibility',
        'FailValidation',
        'ParallelSolve',
        'SelectBestAndDiff',
      ]),
    );

    expect(states.ValidatePlan?.Type).toBe('Task');
    expect(states.ValidatePlan?.Resource).toBe('${ValidatePlanArn}');
    expect(states.ValidatePlan?.Next).toBe('CheckFeasibility');

    const choice = states.CheckFeasibility;
    expect(choice?.Type).toBe('Choice');
    expect(choice?.Default).toBe('ParallelSolve');
    expect(choice?.Choices).toEqual([
      {
        Variable: '$.hasFatalError',
        BooleanEquals: true,
        Next: 'FailValidation',
      },
    ]);

    const mapState = states.ParallelSolve;
    expect(mapState?.Type).toBe('Map');
    expect(mapState?.MaxConcurrency).toBe(6);
    expect(mapState?.ItemsPath).toBe('$.seeds');
    expect(mapState?.Next).toBe('SelectBestAndDiff');
    expect(mapState?.Parameters).toEqual({
      'eventId.$': '$.eventId',
      'activeVersion.$': '$.activeVersion',
      'seed.$': '$$.Map.Item.Value',
      'config.$': '$.config',
    });

    const iterator = mapState?.Iterator as {
      StartAt: string;
      States: Record<string, Record<string, unknown>>;
    };
    expect(iterator.StartAt).toBe('SolverWorker');
    expect(iterator.States.SolverWorker?.Resource).toBe('${SolverWorkerArn}');

    expect(states.SelectBestAndDiff?.Type).toBe('Task');
    expect(states.SelectBestAndDiff?.Resource).toBe('${SelectBestArn}');
    expect(states.SelectBestAndDiff?.Parameters).toEqual({
      'eventId.$': '$.eventId',
      'expectedVersion.$': '$.activeVersion',
      'label.$': '$.label',
      'candidates.$': '$.candidates',
      'config.$': '$.config',
    });
    expect(states.SelectBestAndDiff?.End).toBe(true);
  });
});

describe('3-stage workflow integration & DynamoDB optimistic locking', () => {
  it('runs ValidatePlan -> ParallelSolve (4 seeds) -> SelectBestAndDiff on 400-guest seed with compact payloads', async () => {
    const repo = new InMemoryVenueRepository();
    const seedState = createWinterShaadiSeed(42);
    seedState.config.parallelWorkers = 4;
    seedState.config.deterministicSeeds = true;
    seedState.config.timeBudgetMs = 400;
    await repo.putEvent(seedState);

    // Stage 1: ValidatePlan
    const validation = await validatePlanHandler(
      { eventId: 'winter-shaadi-2026', expectedVersion: 0 },
      repo,
    );

    expect(validation.hasFatalError).toBe(false);
    expect(validation.activeVersion).toBe(0);
    expect(validation.seeds).toEqual([101, 202, 303, 404]);

    // Stage 2: ParallelSolve (4 concurrent worker invocations)
    const candidates = await Promise.all(
      validation.seeds.map((seed) =>
        solverWorkerHandler(
          {
            eventId: validation.eventId,
            activeVersion: validation.activeVersion,
            seed,
            config: validation.config,
          },
          repo,
        ),
      ),
    );

    expect(candidates).toHaveLength(4);
    for (const candidate of candidates) {
      const bytes = Buffer.byteLength(JSON.stringify(candidate), 'utf8');
      expect(bytes).toBeLessThan(256 * 1024);
      expect(bytes).toBeLessThan(35_000);
      expect(
        Object.keys(candidate.assignments).length + candidate.unseatedGuestIds.length,
      ).toBe(400);
    }

    // Stage 3: SelectBestAndDiff
    const committed = await selectBestHandler(
      {
        eventId: 'winter-shaadi-2026',
        expectedVersion: 0,
        label: 'v1 Initial 4-Worker Solve',
        candidates,
      },
      repo,
    );

    expect(committed.eventState.activeVersion).toBe(1);
    expect(committed.snapshot.version).toBe(1);
    expect(Object.keys(committed.snapshot.assignments)).toHaveLength(400);
    expect(committed.snapshot.unseatedGuestIds).toHaveLength(0);
    expect(committed.snapshot.score.hardViolationCount).toBe(0);
    expect(committed.snapshot.meta.workersUsed).toBe(4);
    expect([101, 202, 303, 404]).toContain(committed.snapshot.meta.winningSeed);
    expect(committed.snapshot.diff).toBeDefined();
    expect(committed.snapshot.diff?.addedGuestIds).toHaveLength(400);

    const plans = await repo.listPlans('winter-shaadi-2026');
    expect(plans).toHaveLength(1);
    expect(plans[0]?.version).toBe(1);

    const fetchedV1 = await repo.getPlan('winter-shaadi-2026', 1);
    expect(fetchedV1?.label).toBe('v1 Initial 4-Worker Solve');
    expect(formatPlanSortKey(1)).toBe('version#000001');
  });

  it('rejects stale expectedVersion with OptimisticLockError and maps to HTTP 409', async () => {
    const repo = new InMemoryVenueRepository();
    const seedState = createWinterShaadiSeed(42);
    seedState.config.parallelWorkers = 2;
    seedState.config.timeBudgetMs = 200;
    await repo.putEvent(seedState);

    const validation = await validatePlanHandler(
      { eventId: 'winter-shaadi-2026', expectedVersion: 0 },
      repo,
    );
    const candidates = await Promise.all(
      validation.seeds.map((seed) =>
        solverWorkerHandler(
          {
            eventId: validation.eventId,
            activeVersion: validation.activeVersion,
            seed,
            config: validation.config,
          },
          repo,
        ),
      ),
    );

    // First commit succeeds -> version becomes 1
    await selectBestHandler(
      { eventId: 'winter-shaadi-2026', expectedVersion: 0, candidates },
      repo,
    );

    // Stale commit with expectedVersion 0 throws OptimisticLockError
    await expect(
      selectBestHandler(
        { eventId: 'winter-shaadi-2026', expectedVersion: 0, candidates },
        repo,
      ),
    ).rejects.toBeInstanceOf(OptimisticLockError);

    // HTTP API handler maps stale expectedVersion on /solve and PUT to HTTP 409
    const apiHandler = createEventsHandler(repo);

    const staleSolveRes = await apiHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/solve', 'winter-shaadi-2026', {
        expectedVersion: 0,
      }),
    );
    expect(staleSolveRes.statusCode).toBe(409);
    expect(staleSolveRes.headers?.['Access-Control-Allow-Origin']).toBe('*');

    const stalePutRes = await apiHandler(
      makeApiEvent('PUT', '/events/winter-shaadi-2026', 'winter-shaadi-2026', {
        ...seedState,
        activeVersion: 0,
        title: 'Stale Write',
      }),
    );
    expect(stalePutRes.statusCode).toBe(409);
  });

  it('supports GET auto-seed, PUT update, GET plans, POST solve fallback, and fatal cycle diagnostics', async () => {
    const repo = new InMemoryVenueRepository();
    const apiHandler = createEventsHandler(repo);

    // CORS preflight
    const optionsRes = await apiHandler(
      makeApiEvent('OPTIONS', '/events/winter-shaadi-2026', 'winter-shaadi-2026'),
    );
    expect(optionsRes.statusCode).toBe(204);
    expect(optionsRes.headers?.['Access-Control-Allow-Methods']).toBe(
      'GET,POST,PUT,OPTIONS',
    );

    // Unknown event returns 404
    const missingRes = await apiHandler(
      makeApiEvent('GET', '/events/does-not-exist', 'does-not-exist'),
    );
    expect(missingRes.statusCode).toBe(404);

    // GET winter-shaadi-2026 auto-seeds 400-guest event
    const getRes = await apiHandler(
      makeApiEvent('GET', '/events/winter-shaadi-2026', 'winter-shaadi-2026'),
    );
    expect(getRes.statusCode).toBe(200);
    const seeded = JSON.parse(getRes.body);
    expect(seeded.eventId).toBe('winter-shaadi-2026');
    expect(seeded.guests).toHaveLength(400);
    expect(seeded.activeVersion).toBe(0);

    // POST /solve runs local 3-stage pipeline fallback when STATE_MACHINE_ARN is unset
    const solveRes = await apiHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/solve', 'winter-shaadi-2026', {
        expectedVersion: 0,
        label: 'v1 Local Fallback Solve',
        config: { parallelWorkers: 2, timeBudgetMs: 250 },
      }),
    );
    expect(solveRes.statusCode).toBe(200);
    const solvedPayload = JSON.parse(solveRes.body);
    expect(solvedPayload.eventState.activeVersion).toBe(1);
    expect(solvedPayload.snapshot.version).toBe(1);
    expect(solvedPayload.snapshot.score.hardViolationCount).toBe(0);

    // GET /plans returns committed plan history
    const plansRes = await apiHandler(
      makeApiEvent('GET', '/events/winter-shaadi-2026/plans', 'winter-shaadi-2026'),
    );
    expect(plansRes.statusCode).toBe(200);
    const plansPayload = JSON.parse(plansRes.body);
    expect(plansPayload.plans).toHaveLength(1);
    expect(plansPayload.plans[0].label).toBe('v1 Local Fallback Solve');

    // Fatal transitive cycle triggers validation diagnostics (422)
    const g1 = seeded.guests[0]!.id as string;
    const g2 = seeded.guests[1]!.id as string;
    const currentEvent = await repo.getEvent('winter-shaadi-2026');
    expect(currentEvent).not.toBeNull();
    const putRes = await apiHandler(
      makeApiEvent('PUT', '/events/winter-shaadi-2026', 'winter-shaadi-2026', {
        ...currentEvent,
        constraints: [
          ...currentEvent!.constraints,
          { id: 'c-cyc-1', type: 'must_sit_together', guestAId: g1, guestBId: g2 },
          { id: 'c-cyc-2', type: 'keep_apart', guestAId: g1, guestBId: g2 },
        ],
      }),
    );
    expect(putRes.statusCode).toBe(200);

    const fatalSolveRes = await apiHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/solve', 'winter-shaadi-2026', {
        expectedVersion: 2,
      }),
    );
    expect(fatalSolveRes.statusCode).toBe(422);
    const fatalBody = JSON.parse(fatalSolveRes.body);
    expect(fatalBody.hasFatalError).toBe(true);
    expect(fatalBody.violations.some((v: { code: string }) => v.code === 'TRANSITIVE_CYCLE')).toBe(
      true,
    );
  });

  it('enforces the 400 KB DynamoDB item size guard', () => {
    const oversized = { pad: 'x'.repeat(DYNAMO_ITEM_LIMIT_BYTES) };
    expect(() => assertUnderDynamoItemLimit(oversized, 'OversizedItem')).toThrowError(
      ItemSizeLimitError,
    );
  });

  it('preserves custom labels through validatePlan -> selectBest and falls back cleanly when omitted or blank', async () => {
    const repo = new InMemoryVenueRepository();
    const seedState = createWinterShaadiSeed(42);
    seedState.config.parallelWorkers = 2;
    seedState.config.deterministicSeeds = true;
    seedState.config.timeBudgetMs = 200;
    await repo.putEvent(seedState);

    // Custom label survives validatePlan -> selectBest
    const v1Validation = await validatePlanHandler(
      { eventId: 'winter-shaadi-2026', expectedVersion: 0, label: '+12 Late RSVPs' },
      repo,
    );
    expect(v1Validation.label).toBe('+12 Late RSVPs');

    const v1Candidates = await Promise.all(
      v1Validation.seeds.map((seed) =>
        solverWorkerHandler(
          {
            eventId: v1Validation.eventId,
            activeVersion: v1Validation.activeVersion,
            seed,
            config: v1Validation.config,
          },
          repo,
        ),
      ),
    );
    const v1Committed = await selectBestHandler(
      {
        eventId: v1Validation.eventId,
        expectedVersion: v1Validation.activeVersion,
        label: v1Validation.label,
        candidates: v1Candidates,
        config: v1Validation.config,
      },
      repo,
    );
    expect(v1Committed.snapshot.label).toBe('+12 Late RSVPs');

    // Omitted label yields '' in validatePlan and falls back to default label in selectBest
    const v2Validation = await validatePlanHandler(
      { eventId: 'winter-shaadi-2026', expectedVersion: 1 },
      repo,
    );
    expect(v2Validation.label).toBe('');

    const v2Candidates = await Promise.all(
      v2Validation.seeds.map((seed) =>
        solverWorkerHandler(
          {
            eventId: v2Validation.eventId,
            activeVersion: v2Validation.activeVersion,
            seed,
            config: v2Validation.config,
          },
          repo,
        ),
      ),
    );
    const v2Committed = await selectBestHandler(
      {
        eventId: v2Validation.eventId,
        expectedVersion: v2Validation.activeVersion,
        label: v2Validation.label,
        candidates: v2Candidates,
        config: v2Validation.config,
      },
      repo,
    );
    expect(v2Committed.snapshot.label).toMatch(/^v2 Solved \(Seed \d+\)$/);
  });

  it('POST /events/{eventId}/restore/{version} restores v1 with monotonic version and returns 409 on stale expectedVersion', async () => {
    const repo = new InMemoryVenueRepository();
    const apiHandler = createEventsHandler(repo);

    // Seed event and create v1 and v2
    await apiHandler(
      makeApiEvent('GET', '/events/winter-shaadi-2026', 'winter-shaadi-2026'),
    );

    const v1Res = await apiHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/solve', 'winter-shaadi-2026', {
        expectedVersion: 0,
        label: 'Initial v1 Plan',
        config: { parallelWorkers: 2, timeBudgetMs: 200 },
      }),
    );
    expect(v1Res.statusCode).toBe(200);
    const v1Body = JSON.parse(v1Res.body);

    const v2Res = await apiHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/solve', 'winter-shaadi-2026', {
        expectedVersion: 1,
        label: 'Second v2 Plan',
        config: { parallelWorkers: 2, timeBudgetMs: 200 },
      }),
    );
    expect(v2Res.statusCode).toBe(200);

    // Invalid version returns 400
    const badVersionRes = await apiHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/restore/0', 'winter-shaadi-2026'),
    );
    expect(badVersionRes.statusCode).toBe(400);

    // Missing version returns 404
    const missingVersionRes = await apiHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/restore/99', 'winter-shaadi-2026'),
    );
    expect(missingVersionRes.statusCode).toBe(404);

    // Stale expectedVersion returns 409
    const staleRestoreRes = await apiHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/restore/1', 'winter-shaadi-2026', {
        expectedVersion: 1,
      }),
    );
    expect(staleRestoreRes.statusCode).toBe(409);

    // Valid restore of v1 commits v3 monotonically
    const restoreRes = await apiHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/restore/1', 'winter-shaadi-2026', {
        expectedVersion: 2,
      }),
    );
    expect(restoreRes.statusCode).toBe(200);
    const restored = JSON.parse(restoreRes.body);
    expect(restored.eventState.activeVersion).toBe(3);
    expect(restored.snapshot.version).toBe(3);
    expect(restored.snapshot.label).toBe('Restored from v1');
    expect(restored.snapshot.assignments).toEqual(v1Body.snapshot.assignments);
    expect(restored.snapshot.score).toEqual(v1Body.snapshot.score);
    expect(restored.eventState.currentPlan.version).toBe(3);
    expect(restored.eventState.currentPlan.label).toBe('Restored from v1');
  });
});
