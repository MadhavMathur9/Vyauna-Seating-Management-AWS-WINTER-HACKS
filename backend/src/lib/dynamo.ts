import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import type { EventState, PlanSnapshot } from '@shaadi/core-solver';

export const DYNAMO_ITEM_LIMIT_BYTES = 400 * 1024;

export class OptimisticLockError extends Error {
  readonly statusCode = 409;
  readonly expectedVersion: number;
  readonly actualVersion?: number;

  constructor(message: string, expectedVersion: number, actualVersion?: number) {
    super(message);
    this.name = 'OptimisticLockError';
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

export class NotFoundError extends Error {
  readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class ItemSizeLimitError extends Error {
  readonly statusCode = 413;
  readonly byteLength: number;
  readonly limitBytes: number;

  constructor(message: string, byteLength: number, limitBytes: number) {
    super(message);
    this.name = 'ItemSizeLimitError';
    this.byteLength = byteLength;
    this.limitBytes = limitBytes;
  }
}

/**
 * Formats immutable plan sort key: version#000001
 */
export function formatPlanSortKey(version: number): string {
  const safeVersion = Math.max(0, Math.floor(version));
  return `version#${String(safeVersion).padStart(6, '0')}`;
}

/**
 * Ensures serialized item stays strictly below DynamoDB's 400 KB limit.
 */
export function assertUnderDynamoItemLimit(
  item: unknown,
  label = 'DynamoDB item',
  maxBytes = DYNAMO_ITEM_LIMIT_BYTES,
): number {
  const byteLength = Buffer.byteLength(JSON.stringify(item), 'utf8');
  if (byteLength >= maxBytes) {
    throw new ItemSizeLimitError(
      `${label} exceeds DynamoDB ${maxBytes} byte limit (${byteLength} bytes).`,
      byteLength,
      maxBytes,
    );
  }
  return byteLength;
}

export interface CommitPlanInput {
  eventId: string;
  expectedVersion: number;
  snapshot: PlanSnapshot;
  updatedState?: Partial<
    Pick<
      EventState,
      'title' | 'guests' | 'tables' | 'heaters' | 'draughtZones' | 'djZone' | 'constraints' | 'config'
    >
  >;
}

export interface VenueRepository {
  getEvent(eventId: string): Promise<EventState | null>;
  putEvent(state: EventState, expectedVersion?: number): Promise<EventState>;
  listPlans(eventId: string): Promise<PlanSnapshot[]>;
  getPlan(eventId: string, version: number): Promise<PlanSnapshot | null>;
  commitPlan(
    input: CommitPlanInput,
  ): Promise<{ eventState: EventState; snapshot: PlanSnapshot }>;
}

interface StoredPlanItem extends PlanSnapshot {
  eventId: string;
  sk: string;
}

function isConditionalCheckFailed(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const maybeErr = err as { name?: string; Code?: string };
  return (
    maybeErr.name === 'ConditionalCheckFailedException' ||
    maybeErr.Code === 'ConditionalCheckFailedException'
  );
}

function cloneJson<T>(value: T): T {
  return structuredClone(value);
}

export interface DynamoVenueRepositoryOptions {
  eventsTableName?: string;
  plansTableName?: string;
  docClient?: DynamoDBDocumentClient;
}

/**
 * Production DynamoDB repository using @aws-sdk/lib-dynamodb with
 * optimistic locking and 400 KB item size enforcement.
 */
export class DynamoVenueRepository implements VenueRepository {
  private readonly eventsTableName: string;
  private readonly plansTableName: string;
  private readonly docClient: DynamoDBDocumentClient;

  constructor(options: DynamoVenueRepositoryOptions = {}) {
    this.eventsTableName =
      options.eventsTableName ?? process.env.EVENTS_TABLE_NAME ?? 'EventsTable';
    this.plansTableName =
      options.plansTableName ?? process.env.PLANS_TABLE_NAME ?? 'PlansTable';

    if (options.docClient) {
      this.docClient = options.docClient;
    } else {
      const client = new DynamoDBClient({});
      this.docClient = DynamoDBDocumentClient.from(client, {
        marshallOptions: { removeUndefinedValues: true },
      });
    }
  }

  async getEvent(eventId: string): Promise<EventState | null> {
    const result = await this.docClient.send(
      new GetCommand({
        TableName: this.eventsTableName,
        Key: { eventId },
      }),
    );
    if (!result.Item) {
      return null;
    }
    return result.Item as EventState;
  }

  async putEvent(state: EventState, expectedVersion?: number): Promise<EventState> {
    const nextVersion =
      expectedVersion !== undefined
        ? state.activeVersion > expectedVersion
          ? state.activeVersion
          : expectedVersion + 1
        : state.activeVersion;

    const itemToWrite: EventState = {
      ...state,
      activeVersion: nextVersion,
    };

    assertUnderDynamoItemLimit(itemToWrite, `EventsTable(${state.eventId})`);

    try {
      await this.docClient.send(
        new PutCommand({
          TableName: this.eventsTableName,
          Item: itemToWrite,
          ...(expectedVersion !== undefined
            ? {
                ConditionExpression: 'activeVersion = :expected',
                ExpressionAttributeValues: {
                  ':expected': expectedVersion,
                },
              }
            : {}),
        }),
      );
      return itemToWrite;
    } catch (err) {
      if (expectedVersion !== undefined && isConditionalCheckFailed(err)) {
        throw new OptimisticLockError(
          `Optimistic lock conflict updating event "${state.eventId}": expected activeVersion=${expectedVersion}.`,
          expectedVersion,
        );
      }
      throw err;
    }
  }

  async listPlans(eventId: string): Promise<PlanSnapshot[]> {
    const result = await this.docClient.send(
      new QueryCommand({
        TableName: this.plansTableName,
        KeyConditionExpression: 'eventId = :eventId AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: {
          ':eventId': eventId,
          ':prefix': 'version#',
        },
        ScanIndexForward: true,
      }),
    );

    const items = (result.Items ?? []) as StoredPlanItem[];
    return items.map(({ eventId: _eid, sk: _sk, ...snapshot }) => snapshot);
  }

  async getPlan(eventId: string, version: number): Promise<PlanSnapshot | null> {
    const sk = formatPlanSortKey(version);
    const result = await this.docClient.send(
      new GetCommand({
        TableName: this.plansTableName,
        Key: { eventId, sk },
      }),
    );
    if (!result.Item) {
      return null;
    }
    const { eventId: _eid, sk: _sk, ...snapshot } = result.Item as StoredPlanItem;
    return snapshot;
  }

  async commitPlan(
    input: CommitPlanInput,
  ): Promise<{ eventState: EventState; snapshot: PlanSnapshot }> {
    const current = await this.getEvent(input.eventId);
    if (!current) {
      throw new NotFoundError(`Event "${input.eventId}" not found.`);
    }

    const nextVersion = input.snapshot.version;
    const updatedState: EventState = {
      ...current,
      ...(input.updatedState ?? {}),
      activeVersion: nextVersion,
      currentPlan: input.snapshot,
    };

    const planItem: StoredPlanItem = {
      ...input.snapshot,
      eventId: input.eventId,
      sk: formatPlanSortKey(nextVersion),
    };

    assertUnderDynamoItemLimit(updatedState, `EventsTable(${input.eventId})`);
    assertUnderDynamoItemLimit(planItem, `PlansTable(${input.eventId}#${planItem.sk})`);

    try {
      await this.docClient.send(
        new PutCommand({
          TableName: this.eventsTableName,
          Item: updatedState,
          ConditionExpression: 'activeVersion = :expected',
          ExpressionAttributeValues: {
            ':expected': input.expectedVersion,
          },
        }),
      );
    } catch (err) {
      if (isConditionalCheckFailed(err)) {
        throw new OptimisticLockError(
          `Optimistic lock conflict committing plan v${nextVersion} for "${input.eventId}": expected activeVersion=${input.expectedVersion}.`,
          input.expectedVersion,
          current.activeVersion,
        );
      }
      throw err;
    }

    await this.docClient.send(
      new PutCommand({
        TableName: this.plansTableName,
        Item: planItem,
        ConditionExpression: 'attribute_not_exists(sk)',
      }),
    );

    return {
      eventState: updatedState,
      snapshot: input.snapshot,
    };
  }
}

/**
 * In-memory VenueRepository implementing identical optimistic locking,
 * immutable plan snapshots, and 400 KB item size guards for tests and local runs.
 */
export class InMemoryVenueRepository implements VenueRepository {
  private readonly events = new Map<string, EventState>();
  private readonly plans = new Map<string, Map<string, PlanSnapshot>>();

  async getEvent(eventId: string): Promise<EventState | null> {
    const existing = this.events.get(eventId);
    return existing ? cloneJson(existing) : null;
  }

  async putEvent(state: EventState, expectedVersion?: number): Promise<EventState> {
    const existing = this.events.get(state.eventId);
    if (expectedVersion !== undefined) {
      if (!existing || existing.activeVersion !== expectedVersion) {
        throw new OptimisticLockError(
          `Optimistic lock conflict updating event "${state.eventId}": expected activeVersion=${expectedVersion}, actual=${existing?.activeVersion ?? 'missing'}.`,
          expectedVersion,
          existing?.activeVersion,
        );
      }
    }

    const nextVersion =
      expectedVersion !== undefined
        ? state.activeVersion > expectedVersion
          ? state.activeVersion
          : expectedVersion + 1
        : state.activeVersion;

    const toStore: EventState = cloneJson({
      ...state,
      activeVersion: nextVersion,
    });

    assertUnderDynamoItemLimit(toStore, `EventsTable(${state.eventId})`);
    this.events.set(state.eventId, toStore);
    return cloneJson(toStore);
  }

  async listPlans(eventId: string): Promise<PlanSnapshot[]> {
    const eventPlans = this.plans.get(eventId);
    if (!eventPlans) {
      return [];
    }
    return Array.from(eventPlans.entries())
      .sort(([skA], [skB]) => skA.localeCompare(skB))
      .map(([, snap]) => cloneJson(snap));
  }

  async getPlan(eventId: string, version: number): Promise<PlanSnapshot | null> {
    const eventPlans = this.plans.get(eventId);
    if (!eventPlans) {
      return null;
    }
    const snap = eventPlans.get(formatPlanSortKey(version));
    return snap ? cloneJson(snap) : null;
  }

  async commitPlan(
    input: CommitPlanInput,
  ): Promise<{ eventState: EventState; snapshot: PlanSnapshot }> {
    const current = this.events.get(input.eventId);
    if (!current) {
      throw new NotFoundError(`Event "${input.eventId}" not found.`);
    }
    if (current.activeVersion !== input.expectedVersion) {
      throw new OptimisticLockError(
        `Optimistic lock conflict committing plan v${input.snapshot.version} for "${input.eventId}": expected activeVersion=${input.expectedVersion}, actual=${current.activeVersion}.`,
        input.expectedVersion,
        current.activeVersion,
      );
    }

    const nextVersion = input.snapshot.version;
    const sk = formatPlanSortKey(nextVersion);

    let eventPlans = this.plans.get(input.eventId);
    if (!eventPlans) {
      eventPlans = new Map<string, PlanSnapshot>();
      this.plans.set(input.eventId, eventPlans);
    }
    if (eventPlans.has(sk)) {
      throw new OptimisticLockError(
        `Immutable plan snapshot ${sk} already exists for "${input.eventId}".`,
        input.expectedVersion,
        current.activeVersion,
      );
    }

    const updatedState: EventState = cloneJson({
      ...current,
      ...(input.updatedState ?? {}),
      activeVersion: nextVersion,
      currentPlan: input.snapshot,
    });

    const planItem: StoredPlanItem = {
      ...cloneJson(input.snapshot),
      eventId: input.eventId,
      sk,
    };

    assertUnderDynamoItemLimit(updatedState, `EventsTable(${input.eventId})`);
    assertUnderDynamoItemLimit(planItem, `PlansTable(${input.eventId}#${sk})`);

    this.events.set(input.eventId, updatedState);
    eventPlans.set(sk, cloneJson(input.snapshot));

    return {
      eventState: cloneJson(updatedState),
      snapshot: cloneJson(input.snapshot),
    };
  }
}
