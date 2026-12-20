import { createWinterShaadiSeed, type EventState } from '@shaadi/core-solver';
import type { APIGatewayProxyEvent } from 'aws-lambda';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NL_TIMEOUT_MS,
  InMemoryVenueRepository,
  createNlRuleTools,
  createNlRulesHandler,
  createStrandsNlAgent,
  parseNaturalLanguageRule,
  searchGuestsByNameOrAlias,
} from '../src/index.js';

function makeApiEvent(
  method: string,
  path: string,
  body?: unknown,
  eventId = 'winter-shaadi-2026',
): APIGatewayProxyEvent {
  return {
    httpMethod: method,
    path,
    resource: '/events/{eventId}/nl-rules',
    pathParameters: { eventId },
    headers: { 'Content-Type': 'application/json' },
    multiValueHeaders: {},
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    isBase64Encoded: false,
    body: body !== undefined ? JSON.stringify(body) : null,
    requestContext: {} as APIGatewayProxyEvent['requestContext'],
  };
}

describe('Strands NL Rule Parser (nlRules)', () => {
  it('defines 3 strictly read-only Strands Zod tools and constructs an Agent without mutating EventState', async () => {
    const state = createWinterShaadiSeed(42);
    const snapshotBefore = JSON.stringify(state);
    const bundle = createNlRuleTools(state);

    expect(bundle.tools).toHaveLength(3);
    expect(bundle.searchGuestsByNameOrAlias.name).toBe('searchGuestsByNameOrAlias');
    expect(bundle.proposeConstraint.name).toBe('proposeConstraint');
    expect(bundle.proposeTableLock.name).toBe('proposeTableLock');

    expect(bundle.searchGuestsByNameOrAlias.toolSpec.inputSchema).toMatchObject({
      type: 'object',
      required: ['query'],
    });
    expect(bundle.proposeConstraint.toolSpec.inputSchema).toMatchObject({
      type: 'object',
      required: ['type', 'guestAId', 'guestBId'],
    });
    expect(bundle.proposeTableLock.toolSpec.inputSchema).toMatchObject({
      type: 'object',
      required: ['action'],
    });

    // Verify Strands Agent instantiation succeeds with Zod v4 tools
    const agent = createStrandsNlAgent(bundle);
    expect(agent.tools).toHaveLength(3);

    // Invoke all 3 tools directly via Strands InvokableTool.invoke
    const searchResults = await bundle.searchGuestsByNameOrAlias.invoke({
      query: 'Dadi',
    });
    expect(searchResults).toHaveLength(1);
    expect(searchResults[0]).toMatchObject({
      guestId: 'guest-001',
      name: 'Savitri Kapoor',
    });

    const familyResults = searchGuestsByNameOrAlias(state.guests, 'fam-sharma-delhi');
    expect(familyResults.length).toBeGreaterThanOrEqual(6);

    const proposedConstraintResult = await bundle.proposeConstraint.invoke({
      type: 'keep_apart',
      guestAId: 'guest-020',
      guestBId: 'guest-037',
      reason: 'Separate feuding uncles',
    });
    expect(proposedConstraintResult).toMatchObject({
      status: 'proposed',
      proposedConstraint: {
        type: 'keep_apart',
        guestAId: 'guest-020',
        guestBId: 'guest-037',
        minTableDistance: 2.0,
      },
    });

    const proposedLockResult = await bundle.proposeTableLock.invoke({
      tableLabel: 'T-01',
      action: 'freeze',
    });
    expect(proposedLockResult).toMatchObject({
      status: 'proposed',
      proposedTableLock: {
        tableId: 'table-01',
        tableLabel: 'T-01',
        action: 'freeze',
      },
    });

    // Strictly read-only: EventState must remain byte-for-byte unchanged
    expect(JSON.stringify(state)).toBe(snapshotBefore);
  });

  it('triggers homonym disambiguation for "Keep Sharma Uncle away from Verma Uncle" on seed(42)', async () => {
    const state = createWinterShaadiSeed(42);
    const result = await parseNaturalLanguageRule({
      prompt: 'Keep Sharma Uncle away from Verma Uncle',
      eventState: state,
    });

    expect(result.status).toBe('disambiguation_needed');
    expect(result.candidates).toBeDefined();
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates?.[0]?.term).toBe('Sharma Uncle');
    const matchedNames = result.candidates?.[0]?.matches.map((m) => m.name) ?? [];
    expect(matchedNames).toEqual(
      expect.arrayContaining(['Rajesh Sharma', 'Mahesh Sharma', 'Suresh Sharma']),
    );
    expect(matchedNames).toHaveLength(3);
  });

  it('resolves disambiguation via resolvedSelections and yields status: proposed', async () => {
    const state = createWinterShaadiSeed(42);
    const result = await parseNaturalLanguageRule({
      prompt: 'Keep Sharma Uncle away from Verma Uncle',
      eventState: state,
      resolvedSelections: {
        'Sharma Uncle': 'guest-020',
      },
    });

    expect(result.status).toBe('proposed');
    expect(result.proposedConstraint).toMatchObject({
      type: 'keep_apart',
      guestAId: 'guest-020',
      guestBId: 'guest-037',
      minTableDistance: 2.0,
    });
  });

  it('handles direct constraint proposals and table locks ("Rajesh Sharma", "Dadi with Aarav", "Freeze Table T-01")', async () => {
    const state = createWinterShaadiSeed(42);

    const directKeepApart = await parseNaturalLanguageRule({
      prompt: 'Keep Rajesh Sharma away from Vikram Verma',
      eventState: state,
    });
    expect(directKeepApart.status).toBe('proposed');
    expect(directKeepApart.proposedConstraint).toMatchObject({
      type: 'keep_apart',
      guestAId: 'guest-020',
      guestBId: 'guest-037',
      minTableDistance: 2.0,
    });

    // Phonetic fuzzy alias match ("Aggarwal Ji" -> Ramesh Agrawal)
    const phoneticKeepApart = await parseNaturalLanguageRule({
      prompt: 'Keep Aggarwal Ji away from Vikram Verma',
      eventState: state,
    });
    expect(phoneticKeepApart.status).toBe('proposed');
    expect(phoneticKeepApart.proposedConstraint?.guestBId).toBe('guest-037');

    // "Seat Dadi with Aarav" on full seed has 5 Aaravs -> disambiguation_needed, then resolved
    const dadiAaravAmbiguous = await parseNaturalLanguageRule({
      prompt: 'Seat Dadi with Aarav',
      eventState: state,
    });
    expect(dadiAaravAmbiguous.status).toBe('disambiguation_needed');
    expect(dadiAaravAmbiguous.candidates?.[0]?.term).toBe('Aarav');
    expect(dadiAaravAmbiguous.candidates?.[0]?.matches.length).toBeGreaterThan(1);

    const dadiAaravResolved = await parseNaturalLanguageRule({
      prompt: 'Seat Dadi with Aarav',
      eventState: state,
      resolvedSelections: { Aarav: 'guest-016' },
    });
    expect(dadiAaravResolved.status).toBe('proposed');
    expect(dadiAaravResolved.proposedConstraint).toMatchObject({
      type: 'must_sit_together',
      guestAId: 'guest-001',
      guestBId: 'guest-016',
    });

    // On a focused event where only one Aarav exists, "Seat Dadi with Aarav" resolves directly
    const focusedState: EventState = {
      ...state,
      guests: state.guests.filter(
        (g) => g.familyId === 'fam-groom-kapoor' || g.familyId === 'fam-bride-mehra',
      ),
    };
    const directSitTogether = await parseNaturalLanguageRule({
      prompt: 'Seat Dadi with Aarav',
      eventState: focusedState,
    });
    expect(directSitTogether.status).toBe('proposed');
    expect(directSitTogether.proposedConstraint).toMatchObject({
      type: 'must_sit_together',
      guestAId: 'guest-001',
      guestBId: 'guest-016',
    });

    // Table freeze and unfreeze
    const freezeRes = await parseNaturalLanguageRule({
      prompt: 'Freeze Table T-01',
      eventState: state,
    });
    expect(freezeRes.status).toBe('proposed');
    expect(freezeRes.proposedTableLock).toEqual({
      tableId: 'table-01',
      tableLabel: 'T-01',
      action: 'freeze',
    });

    const unfreezeRes = await parseNaturalLanguageRule({
      prompt: 'Unfreeze Table T-01',
      eventState: state,
    });
    expect(unfreezeRes.status).toBe('proposed');
    expect(unfreezeRes.proposedTableLock).toEqual({
      tableId: 'table-01',
      tableLabel: 'T-01',
      action: 'unfreeze',
    });
  });

  it('enforces timeout fallback cleanly without throwing when agentRunner times out or errors', async () => {
    expect(DEFAULT_NL_TIMEOUT_MS).toBe(6000);
    const state = createWinterShaadiSeed(42);
    let observedAborted = false;

    const start = performance.now();
    const timeoutResult = await parseNaturalLanguageRule({
      prompt: 'Keep Rajesh Sharma away from Vikram Verma',
      eventState: state,
      timeoutMs: 40,
      agentRunner: ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            observedAborted = true;
          });
          setTimeout(() => {
            resolve({
              status: 'error',
              message: 'Should have timed out before this',
            });
          }, 5000);
        }),
    });
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(500);
    expect(observedAborted).toBe(true);
    expect(timeoutResult.fallbackUsed).toBe(true);
    expect(timeoutResult.status).toBe('proposed');
    expect(timeoutResult.proposedConstraint).toMatchObject({
      type: 'keep_apart',
      guestAId: 'guest-020',
      guestBId: 'guest-037',
    });

    const errorResult = await parseNaturalLanguageRule({
      prompt: 'Freeze Table T-01',
      eventState: state,
      agentRunner: async () => {
        throw new Error('ThrottlingException: Rate exceeded');
      },
    });
    expect(errorResult.fallbackUsed).toBe(true);
    expect(errorResult.status).toBe('proposed');
    expect(errorResult.proposedTableLock).toEqual({
      tableId: 'table-01',
      tableLabel: 'T-01',
      action: 'freeze',
    });

    // When mocked agentRunner succeeds inside timeout, fallbackUsed is false
    const agentSuccess = await parseNaturalLanguageRule({
      prompt: 'Freeze Table T-01',
      eventState: state,
      agentRunner: async ({ tools }) => {
        await tools.proposeTableLock.invoke({ tableLabel: 'T-01', action: 'freeze' });
        return {
          status: 'proposed',
          message: 'Frozen by Strands agent',
          proposedTableLock: {
            tableId: 'table-01',
            tableLabel: 'T-01',
            action: 'freeze',
          },
          fallbackUsed: false,
        };
      },
    });
    expect(agentSuccess.fallbackUsed).toBe(false);
    expect(agentSuccess.status).toBe('proposed');
  });

  it('Lambda API Gateway handler is strictly read-only on repository state and handles CORS/errors', async () => {
    const repo = new InMemoryVenueRepository();
    const seed = createWinterShaadiSeed(42);
    await repo.putEvent(seed);

    const nlHandler = createNlRulesHandler(repo);

    const corsRes = await nlHandler(
      makeApiEvent('OPTIONS', '/events/winter-shaadi-2026/nl-rules'),
    );
    expect(corsRes.statusCode).toBe(204);
    expect(corsRes.headers?.['Access-Control-Allow-Origin']).toBe('*');

    const badRes = await nlHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/nl-rules', { prompt: '   ' }),
    );
    expect(badRes.statusCode).toBe(400);

    const missingRes = await nlHandler(
      makeApiEvent(
        'POST',
        '/events/does-not-exist/nl-rules',
        { prompt: 'Freeze Table T-01' },
        'does-not-exist',
      ),
    );
    expect(missingRes.statusCode).toBe(404);

    const disambigRes = await nlHandler(
      makeApiEvent('POST', '/events/winter-shaadi-2026/nl-rules', {
        prompt: 'Keep Sharma Uncle away from Verma Uncle',
      }),
    );
    expect(disambigRes.statusCode).toBe(200);
    const body = JSON.parse(disambigRes.body);
    expect(body.status).toBe('disambiguation_needed');

    // Verify Dynamo/InMemory repo was NEVER mutated
    const afterState = await repo.getEvent('winter-shaadi-2026');
    expect(afterState?.activeVersion).toBe(seed.activeVersion);
    expect(afterState?.constraints).toHaveLength(seed.constraints.length);
  });
});
