import {
  Agent,
  BedrockModel,
  tool,
  type JSONValue,
} from '@strands-agents/sdk';
import type {
  Constraint,
  ConstraintType,
  EventState,
  Guest,
  NlRuleCandidate,
  NlRuleResponse,
  Table,
} from '@shaadi/core-solver';
import type {
  APIGatewayProxyEvent,
  APIGatewayProxyEventV2,
  APIGatewayProxyResult,
} from 'aws-lambda';
import { z } from 'zod';
import {
  DynamoVenueRepository,
  NotFoundError,
  type VenueRepository,
} from '../lib/dynamo.js';

export const DEFAULT_NL_TIMEOUT_MS = 6000;

const CORS_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export type ApiGatewayEvent = APIGatewayProxyEvent | APIGatewayProxyEventV2;

export interface NlRuleToolsBundle {
  searchGuestsByNameOrAlias: ReturnType<typeof createSearchGuestsTool>;
  proposeConstraint: ReturnType<typeof createProposeConstraintTool>;
  proposeTableLock: ReturnType<typeof createProposeTableLockTool>;
  tools: [
    ReturnType<typeof createSearchGuestsTool>,
    ReturnType<typeof createProposeConstraintTool>,
    ReturnType<typeof createProposeTableLockTool>,
  ];
}

export interface NlAgentRunnerInput {
  prompt: string;
  eventState: EventState;
  resolvedSelections?: Record<string, string>;
  tools: NlRuleToolsBundle;
  signal: AbortSignal;
  timeoutMs: number;
}

export type NlAgentRunner = (input: NlAgentRunnerInput) => Promise<NlRuleResponse>;

export interface ParseNlRuleInput {
  prompt: string;
  eventState: EventState;
  resolvedSelections?: Record<string, string>;
  timeoutMs?: number;
  agentRunner?: NlAgentRunner;
}

export interface NlRulesHandlerOptions {
  defaultTimeoutMs?: number;
  agentRunner?: NlAgentRunner;
}

interface ProposalCollector {
  lastConstraint?: Omit<Constraint, 'id'>;
  lastTableLock?: NonNullable<NlRuleResponse['proposedTableLock']>;
}

const searchGuestsInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .describe('Guest name, alias (e.g. "Dadi", "Sharma Uncle"), or familyId to search'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe('Maximum number of matching guest candidates to return'),
});

const proposeConstraintInputSchema = z.object({
  type: z
    .enum(['keep_apart', 'must_sit_together', 'caregiver_pair'])
    .describe('Seating constraint type'),
  guestAId: z.string().min(1).describe('ID of the first guest'),
  guestBId: z.string().min(1).describe('ID of the second guest'),
  minTableDistance: z
    .number()
    .positive()
    .max(24)
    .optional()
    .describe('Minimum grid distance for keep_apart (defaults to 2.0)'),
  reason: z.string().max(240).optional().describe('Human-readable reason for the rule'),
});

const proposeTableLockInputSchema = z.object({
  tableId: z.string().min(1).optional().describe('Table ID (e.g. "table-01")'),
  tableLabel: z.string().min(1).optional().describe('Table label (e.g. "T-01")'),
  action: z.enum(['freeze', 'unfreeze']).describe('Whether to freeze or unfreeze the table'),
});

const nlAgentStructuredOutputSchema = z.object({
  status: z.enum(['proposed', 'disambiguation_needed', 'unrecognized', 'error']),
  message: z.string(),
  proposedConstraint: proposeConstraintInputSchema.optional(),
  proposedTableLock: z
    .object({
      tableId: z.string(),
      tableLabel: z.string(),
      action: z.enum(['freeze', 'unfreeze']),
    })
    .optional(),
  candidates: z
    .array(
      z.object({
        term: z.string(),
        matches: z.array(
          z.object({
            guestId: z.string(),
            name: z.string(),
            familyId: z.string(),
            side: z.enum(['bride', 'groom', 'mutual']),
            aliases: z.array(z.string()).optional(),
          }),
        ),
      }),
    )
    .optional(),
});

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/['"`.,!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePhonetic(value: string): string {
  return normalizeText(value)
    .replace(/aa/g, 'a')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/ph/g, 'f')
    .replace(/([a-z])\1+/g, '$1');
}

function tokenize(value: string): string[] {
  const norm = normalizeText(value);
  return norm ? norm.split(' ') : [];
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) {
    prev[j] = j;
  }

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    for (let j = 0; j <= b.length; j += 1) {
      prev[j] = curr[j] ?? 0;
    }
  }

  return prev[b.length] ?? Math.max(a.length, b.length);
}

function toCandidate(guest: Guest): NlRuleCandidate {
  return {
    guestId: guest.id,
    name: guest.name,
    familyId: guest.familyId,
    side: guest.side,
    ...(guest.aliases && guest.aliases.length > 0 ? { aliases: [...guest.aliases] } : {}),
  };
}

interface ScoredGuest {
  guest: Guest;
  tier: 1 | 2 | 3 | 4;
  score: number;
}

function scoreGuestMatch(guest: Guest, rawQuery: string): ScoredGuest | null {
  const query = normalizeText(rawQuery);
  if (!query) return null;

  const queryPhonetic = normalizePhonetic(rawQuery);
  const queryTokens = tokenize(rawQuery);
  const nameNorm = normalizeText(guest.name);
  const aliasesNorm = (guest.aliases ?? []).map((a) => normalizeText(a)).filter(Boolean);
  const familyNorm = normalizeText(guest.familyId);
  const idNorm = normalizeText(guest.id);

  // Tier 1: Exact ID, exact name, or exact alias match
  if (idNorm === query) {
    return { guest, tier: 1, score: 1100 };
  }
  if (nameNorm === query) {
    return { guest, tier: 1, score: 1000 };
  }
  if (aliasesNorm.some((a) => a === query)) {
    return { guest, tier: 1, score: 950 };
  }
  if (familyNorm === query) {
    return { guest, tier: 1, score: 900 };
  }

  // Tier 1 phonetic exact match (e.g. "Aggarwal Ji" vs "Agrawal Ji")
  if (
    normalizePhonetic(guest.name) === queryPhonetic ||
    aliasesNorm.some((a) => normalizePhonetic(a) === queryPhonetic)
  ) {
    return { guest, tier: 1, score: 880 };
  }

  // Tier 2: All query tokens match tokens in name, an alias, or familyId
  const nameTokens = tokenize(guest.name);
  const aliasTokenSets = aliasesNorm.map((a) => tokenize(a));
  const familyTokens = familyNorm.split(/[-_\s]+/).filter(Boolean);

  const allTokensMatchIn = (targetTokens: string[]): boolean =>
    queryTokens.length > 0 &&
    queryTokens.every((qt) => {
      const qtPhon = normalizePhonetic(qt);
      return targetTokens.some(
        (tt) => tt === qt || normalizePhonetic(tt) === qtPhon,
      );
    });

  if (allTokensMatchIn(nameTokens)) {
    return { guest, tier: 2, score: 750 };
  }
  if (aliasTokenSets.some((tokens) => allTokensMatchIn(tokens))) {
    return { guest, tier: 2, score: 720 };
  }
  if (allTokensMatchIn(familyTokens)) {
    return { guest, tier: 2, score: 650 };
  }

  // Tier 3: Substring match on name, alias, or familyId
  if (query.length >= 3) {
    if (nameNorm.includes(query)) {
      return { guest, tier: 3, score: 520 };
    }
    if (aliasesNorm.some((a) => a.includes(query))) {
      return { guest, tier: 3, score: 500 };
    }
    if (familyNorm.includes(query)) {
      return { guest, tier: 3, score: 450 };
    }
  }

  // Tier 4: Fuzzy Levenshtein match on full name, aliases, or individual tokens
  const candidatesToCompare = [nameNorm, ...aliasesNorm, ...nameTokens];
  let bestSim = 0;
  for (const cand of candidatesToCompare) {
    const maxLen = Math.max(cand.length, query.length);
    if (maxLen === 0) continue;
    const dist = levenshtein(cand, query);
    const sim = 1 - dist / maxLen;
    if (sim > bestSim) {
      bestSim = sim;
    }

    const phonDist = levenshtein(normalizePhonetic(cand), queryPhonetic);
    const phonMax = Math.max(normalizePhonetic(cand).length, queryPhonetic.length);
    if (phonMax > 0) {
      const phonSim = 1 - phonDist / phonMax;
      if (phonSim > bestSim) {
        bestSim = phonSim;
      }
    }
  }

  if (bestSim >= 0.72) {
    return { guest, tier: 4, score: Math.round(bestSim * 400) };
  }

  return null;
}

/**
 * Strictly read-only fuzzy & alias search across EventState.guests.
 * Matches guest name, aliases, familyId, and phonetic/Levenshtein variants.
 */
export function searchGuestsByNameOrAlias(
  guests: readonly Guest[],
  query: string,
  limit = 10,
): NlRuleCandidate[] {
  const scored: ScoredGuest[] = [];
  for (const guest of guests) {
    const match = scoreGuestMatch(guest, query);
    if (match) {
      scored.push(match);
    }
  }

  if (scored.length === 0) {
    return [];
  }

  scored.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (b.score !== a.score) return b.score - a.score;
    return a.guest.id.localeCompare(b.guest.id);
  });

  const bestTier = scored[0]!.tier;
  const bestScore = scored[0]!.score;

  // Keep only the highest-precision tier (and tight score band for fuzzy tier 4)
  const filtered = scored.filter((item) => {
    if (item.tier !== bestTier) return false;
    if (bestTier === 4) {
      return bestScore - item.score <= 35;
    }
    return bestScore - item.score <= 150;
  });

  return filtered.slice(0, Math.max(1, limit)).map((item) => toCandidate(item.guest));
}

function resolveTableReference(tables: readonly Table[], ref: string): Table | undefined {
  const trimmed = ref.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();

  // Direct ID or label match
  const exact = tables.find(
    (t) => t.id.toLowerCase() === lower || t.label.toLowerCase() === lower,
  );
  if (exact) return exact;

  // Normalize "Table 1", "T1", "T 01", "table-1" -> "T-01"
  const numMatch = lower.match(/(?:table[-\s]*|t[-\s]*)?(\d+)$/);
  if (numMatch?.[1]) {
    const num = Number.parseInt(numMatch[1], 10);
    if (Number.isFinite(num) && num > 0) {
      const padded = String(num).padStart(2, '0');
      return tables.find(
        (t) =>
          t.label.toLowerCase() === `t-${padded}` ||
          t.label.toLowerCase() === `t-${num}` ||
          t.id.toLowerCase() === `table-${padded}` ||
          t.id.toLowerCase() === `table-${num}`,
      );
    }
  }

  return undefined;
}

function createSearchGuestsTool(eventState: EventState) {
  return tool({
    name: 'searchGuestsByNameOrAlias',
    description:
      'Strictly read-only fuzzy and alias search across EventState.guests (matches name, aliases, and familyId). Returns matching NlRuleCandidate[] entries.',
    inputSchema: searchGuestsInputSchema,
    callback: ({ query, limit }): NlRuleCandidate[] => {
      return searchGuestsByNameOrAlias(eventState.guests, query, limit ?? 10);
    },
  });
}

function createProposeConstraintTool(
  eventState: EventState,
  collector?: ProposalCollector,
) {
  return tool({
    name: 'proposeConstraint',
    description:
      'Strictly read-only tool that validates guest IDs against EventState.guests and constructs a proposed seating constraint without mutating DynamoDB or EventState.',
    inputSchema: proposeConstraintInputSchema,
    callback: ({ type, guestAId, guestBId, minTableDistance, reason }): JSONValue => {
      const guestA = eventState.guests.find((g) => g.id === guestAId);
      if (!guestA) {
        return {
          status: 'error',
          message: `Guest ID "${guestAId}" was not found in event "${eventState.eventId}".`,
        };
      }
      const guestB = eventState.guests.find((g) => g.id === guestBId);
      if (!guestB) {
        return {
          status: 'error',
          message: `Guest ID "${guestBId}" was not found in event "${eventState.eventId}".`,
        };
      }
      if (guestA.id === guestB.id) {
        return {
          status: 'error',
          message: `Cannot create "${type}" constraint between ${guestA.name} and themselves.`,
        };
      }

      const proposedConstraint: Omit<Constraint, 'id'> = {
        type,
        guestAId: guestA.id,
        guestBId: guestB.id,
        ...(type === 'keep_apart'
          ? { minTableDistance: minTableDistance ?? 2.0 }
          : minTableDistance !== undefined
            ? { minTableDistance }
            : {}),
        ...(reason ? { reason } : {}),
      };

      if (collector) {
        collector.lastConstraint = proposedConstraint;
      }

      return {
        status: 'proposed',
        message: `Propose ${type} between ${guestA.name} and ${guestB.name}.`,
        proposedConstraint: proposedConstraint as unknown as JSONValue,
      };
    },
  });
}

function createProposeTableLockTool(
  eventState: EventState,
  collector?: ProposalCollector,
) {
  return tool({
    name: 'proposeTableLock',
    description:
      'Strictly read-only tool that validates a table reference against EventState.tables and constructs a freeze/unfreeze table lock proposal without mutating DynamoDB or EventState.',
    inputSchema: proposeTableLockInputSchema,
    callback: ({ tableId, tableLabel, action }): JSONValue => {
      const ref = tableId ?? tableLabel ?? '';
      const table = resolveTableReference(eventState.tables, ref);
      if (!table) {
        return {
          status: 'error',
          message: `Table "${ref}" was not found in event "${eventState.eventId}".`,
        };
      }

      const proposedTableLock = {
        tableId: table.id,
        tableLabel: table.label,
        action,
      };

      if (collector) {
        collector.lastTableLock = proposedTableLock;
      }

      return {
        status: 'proposed',
        message: `Propose ${action} on table ${table.label}.`,
        proposedTableLock,
      };
    },
  });
}

/**
 * Builds the 3 strictly read-only Strands SDK tools bound to an immutable EventState snapshot.
 */
export function createNlRuleTools(
  eventState: EventState,
  collector?: ProposalCollector,
): NlRuleToolsBundle {
  const searchGuestsByNameOrAliasTool = createSearchGuestsTool(eventState);
  const proposeConstraintTool = createProposeConstraintTool(eventState, collector);
  const proposeTableLockTool = createProposeTableLockTool(eventState, collector);

  return {
    searchGuestsByNameOrAlias: searchGuestsByNameOrAliasTool,
    proposeConstraint: proposeConstraintTool,
    proposeTableLock: proposeTableLockTool,
    tools: [
      searchGuestsByNameOrAliasTool,
      proposeConstraintTool,
      proposeTableLockTool,
    ],
  };
}

function lookupResolvedGuest(
  eventState: EventState,
  term: string,
  resolvedSelections?: Record<string, string>,
): Guest | null | undefined {
  if (!resolvedSelections) return undefined;

  let selectedId = resolvedSelections[term];
  if (!selectedId) {
    const targetNorm = normalizeText(term);
    for (const [key, val] of Object.entries(resolvedSelections)) {
      if (normalizeText(key) === targetNorm) {
        selectedId = val;
        break;
      }
    }
  }

  if (!selectedId) return undefined;
  return eventState.guests.find((g) => g.id === selectedId) ?? null;
}

function cleanExtractedTerm(raw: string): string {
  return raw
    .replace(/^(?:both\s+|either\s+|guests?\s+|mr\.?\s+|mrs\.?\s+|ms\.?\s+)/i, '')
    .replace(
      /\s+(?:please|thanks|thank you|at all costs|right now|immediately)$/i,
      '',
    )
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/[.,!?]+$/g, '')
    .trim();
}

interface ParsedRuleIntent {
  kind: 'table_lock' | 'constraint';
  tableAction?: 'freeze' | 'unfreeze';
  tableRef?: string;
  constraintType?: ConstraintType;
  termA?: string;
  termB?: string;
  minTableDistance?: number;
  reason?: string;
}

function extractRuleIntent(rawPrompt: string): ParsedRuleIntent | null {
  let working = rawPrompt.trim();
  if (!working) return null;

  let reason: string | undefined;
  const reasonMatch = working.match(/\s+(?:because|due to|since)\s+(.+)$/i);
  if (reasonMatch?.[1]) {
    reason = reasonMatch[1].replace(/[.,!?]+$/, '').trim();
    working = working.slice(0, reasonMatch.index).trim();
  }

  working = working
    .replace(/^(?:please\s+|can you\s+|could you\s+|make sure\s+(?:to\s+)?|i want to\s+)/i, '')
    .replace(/[.,!?]+$/, '')
    .trim();

  // 1. Table freeze / unfreeze
  const tableMatch = working.match(
    /^(unfreeze|unlock|thaw|freeze|lock|pin)\s+(?:table\s+)?(t-?\d+|table-?\d+|\d+)(?:\s+table)?$/i,
  );
  if (tableMatch?.[1] && tableMatch[2]) {
    const verb = tableMatch[1].toLowerCase();
    const action: 'freeze' | 'unfreeze' =
      verb === 'unfreeze' || verb === 'unlock' || verb === 'thaw' ? 'unfreeze' : 'freeze';
    return {
      kind: 'table_lock',
      tableAction: action,
      tableRef: tableMatch[2],
    };
  }

  // Optional explicit distance (e.g. "by at least 3 units" / "distance 4")
  let minTableDistance: number | undefined;
  const distMatch = working.match(
    /\s+(?:by\s+(?:at\s+least\s+)?)?(\d+(?:\.\d+)?)\s+(?:tables?|units?|grid\s+units?)(?:\s+away)?$/i,
  );
  if (distMatch?.[1]) {
    const parsedDist = Number.parseFloat(distMatch[1]);
    if (Number.isFinite(parsedDist) && parsedDist > 0) {
      minTableDistance = parsedDist;
    }
    working = working.slice(0, distMatch.index).trim();
  }

  // 2. Caregiver pair
  const caregiverPatterns: RegExp[] = [
    /^(?:pair|bind|assign)\s+caregiver\s+(.+?)\s+(?:with|to|for|and)\s+(.+)$/i,
    /^(.+?)\s+(?:is|as)\s+(?:the\s+)?caregiver\s+(?:for|of|to)\s+(.+)$/i,
  ];
  for (const re of caregiverPatterns) {
    const m = working.match(re);
    if (m?.[1] && m[2]) {
      return {
        kind: 'constraint',
        constraintType: 'caregiver_pair',
        termA: cleanExtractedTerm(m[1]),
        termB: cleanExtractedTerm(m[2]),
        ...(reason ? { reason } : {}),
      };
    }
  }

  // 3. Keep apart
  const keepApartPatterns: RegExp[] = [
    /^(?:keep|seat|sit|place|put)\s+(.+?)\s+(?:far\s+)?away\s+from\s+(.+)$/i,
    /^(?:separate|keep\s+apart)\s+(.+?)\s+(?:from|and)\s+(.+)$/i,
    /^(?:keep|seat|sit|place|put)\s+(.+?)\s+and\s+(.+?)\s+(?:apart|separate|separated|far\s+apart)$/i,
    /^(?:don'?t|do\s+not|never)\s+(?:seat|sit|place|put)\s+(.+?)\s+(?:with|near|next\s+to|beside|by)\s+(.+)$/i,
    /^keep\s+(.+?)\s+(?:out\s+of|away\s+from)\s+(.+)$/i,
    /^(.+?)\s+(?:away\s+from|apart\s+from)\s+(.+)$/i,
  ];
  for (const re of keepApartPatterns) {
    const m = working.match(re);
    if (m?.[1] && m[2]) {
      return {
        kind: 'constraint',
        constraintType: 'keep_apart',
        termA: cleanExtractedTerm(m[1]),
        termB: cleanExtractedTerm(m[2]),
        minTableDistance: minTableDistance ?? 2.0,
        ...(reason ? { reason } : {}),
      };
    }
  }

  // 4. Must sit together
  const togetherPatterns: RegExp[] = [
    /^(?:seat|sit|place|put|pair|group)\s+(.+?)\s+(?:together\s+with|next\s+to|beside|with)\s+(.+)$/i,
    /^(?:seat|sit|place|put|keep|group|pair)\s+(.+?)\s+and\s+(.+?)\s+together$/i,
    /^(.+?)\s+(?:must|should)\s+sit\s+(?:together\s+with|next\s+to|with)\s+(.+)$/i,
    /^(.+?)\s+and\s+(.+?)\s+(?:must|should)\s+sit\s+together$/i,
  ];
  for (const re of togetherPatterns) {
    const m = working.match(re);
    if (m?.[1] && m[2]) {
      return {
        kind: 'constraint',
        constraintType: 'must_sit_together',
        termA: cleanExtractedTerm(m[1]),
        termB: cleanExtractedTerm(m[2]),
        ...(reason ? { reason } : {}),
      };
    }
  }

  return null;
}

/**
 * Deterministic, strictly read-only local NLP + fuzzy-matching fallback parser.
 */
export function parseRuleLocally(
  prompt: string,
  eventState: EventState,
  resolvedSelections?: Record<string, string>,
  fallbackUsed = true,
): NlRuleResponse {
  const intent = extractRuleIntent(prompt);
  if (!intent) {
    return {
      status: 'unrecognized',
      message:
        'Could not parse a seating rule or table lock instruction. Try e.g. "Keep Rajesh Sharma away from Vikram Verma", "Seat Dadi with Aarav", or "Freeze Table T-01".',
      fallbackUsed,
    };
  }

  if (intent.kind === 'table_lock' && intent.tableRef && intent.tableAction) {
    const table = resolveTableReference(eventState.tables, intent.tableRef);
    if (!table) {
      return {
        status: 'unrecognized',
        message: `Table "${intent.tableRef}" was not found in "${eventState.title}".`,
        fallbackUsed,
      };
    }
    return {
      status: 'proposed',
      message: `Propose ${intent.tableAction} on table ${table.label}.`,
      proposedTableLock: {
        tableId: table.id,
        tableLabel: table.label,
        action: intent.tableAction,
      },
      fallbackUsed,
    };
  }

  if (
    intent.kind === 'constraint' &&
    intent.constraintType &&
    intent.termA &&
    intent.termB
  ) {
    const resolveTerm = (
      term: string,
    ):
      | { kind: 'resolved'; guest: Guest }
      | { kind: 'ambiguous'; matches: NlRuleCandidate[] }
      | { kind: 'missing'; message: string } => {
      const explicit = lookupResolvedGuest(eventState, term, resolvedSelections);
      if (explicit === null) {
        return {
          kind: 'missing',
          message: `Selected guest ID for "${term}" does not exist in event "${eventState.eventId}".`,
        };
      }
      if (explicit !== undefined) {
        return { kind: 'resolved', guest: explicit };
      }

      const matches = searchGuestsByNameOrAlias(eventState.guests, term, 10);
      if (matches.length === 0) {
        return {
          kind: 'missing',
          message: `No guest matched "${term}" in "${eventState.title}".`,
        };
      }
      if (matches.length === 1) {
        const guest = eventState.guests.find((g) => g.id === matches[0]!.guestId);
        if (guest) {
          return { kind: 'resolved', guest };
        }
      }
      return { kind: 'ambiguous', matches };
    };

    const resA = resolveTerm(intent.termA);
    const resB = resolveTerm(intent.termB);

    if (resA.kind === 'missing') {
      return {
        status: 'unrecognized',
        message: resA.message,
        fallbackUsed,
      };
    }
    if (resB.kind === 'missing') {
      return {
        status: 'unrecognized',
        message: resB.message,
        fallbackUsed,
      };
    }

    const disambiguationCandidates: Array<{
      term: string;
      matches: NlRuleCandidate[];
    }> = [];

    if (resA.kind === 'ambiguous') {
      disambiguationCandidates.push({ term: intent.termA, matches: resA.matches });
    }
    if (resB.kind === 'ambiguous') {
      disambiguationCandidates.push({ term: intent.termB, matches: resB.matches });
    }

    if (disambiguationCandidates.length > 0) {
      return {
        status: 'disambiguation_needed',
        message: `Multiple guests match ${disambiguationCandidates
          .map((c) => `"${c.term}"`)
          .join(' and ')}. Please choose the exact guest.`,
        candidates: disambiguationCandidates,
        fallbackUsed,
      };
    }

    if (resA.kind === 'resolved' && resB.kind === 'resolved') {
      if (resA.guest.id === resB.guest.id) {
        return {
          status: 'error',
          message: `Cannot create "${intent.constraintType}" constraint between ${resA.guest.name} and themselves.`,
          fallbackUsed,
        };
      }

      return {
        status: 'proposed',
        message: `Propose ${intent.constraintType} between ${resA.guest.name} and ${resB.guest.name}.`,
        proposedConstraint: {
          type: intent.constraintType,
          guestAId: resA.guest.id,
          guestBId: resB.guest.id,
          ...(intent.constraintType === 'keep_apart'
            ? { minTableDistance: intent.minTableDistance ?? 2.0 }
            : {}),
          reason: intent.reason ?? prompt.trim(),
        },
        fallbackUsed,
      };
    }
  }

  return {
    status: 'unrecognized',
    message: 'Could not interpret the requested rule.',
    fallbackUsed,
  };
}

function hasBedrockRuntimeConfig(): boolean {
  if (process.env.DISABLE_BEDROCK_NL === 'true') {
    return false;
  }
  if (process.env.BEDROCK_NL_ENABLED === 'true') {
    return true;
  }
  // Avoid slow IMDS timeouts during offline tests unless real AWS credentials exist
  if (process.env.VITEST && !process.env.FORCE_BEDROCK_NL) {
    return false;
  }
  return Boolean(
    process.env.AWS_ACCESS_KEY_ID ||
      process.env.AWS_PROFILE ||
      process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI ||
      process.env.AWS_WEB_IDENTITY_TOKEN_FILE ||
      process.env.AWS_LAMBDA_FUNCTION_NAME,
  );
}

/**
 * Instantiates the Strands Agent configured with BedrockModel and the 3 read-only tools.
 */
export function createStrandsNlAgent(
  tools: NlRuleToolsBundle,
  modelId = process.env.BEDROCK_MODEL_ID ?? 'us.anthropic.claude-3-5-sonnet-20241022-v2:0',
): Agent {
  const model = new BedrockModel({
    modelId,
    region: process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1',
    temperature: 0,
    maxTokens: 1024,
  });

  return new Agent({
    name: 'shaadi-nl-rule-parser',
    description: 'Read-only natural-language wedding seating rule parser',
    model,
    tools: tools.tools,
    printer: false,
    structuredOutputSchema: nlAgentStructuredOutputSchema,
    systemPrompt: [
      'You are the Shaadi Seating Solver read-only rule parser.',
      'Your ONLY job is to translate a planner request into a proposed constraint or table lock, or ask for disambiguation.',
      'ALWAYS call searchGuestsByNameOrAlias for every person mentioned before proposing a constraint.',
      'If a guest term matches multiple guests and is NOT already resolved in resolvedSelections, DO NOT guess and DO NOT call proposeConstraint — return status "disambiguation_needed" with the term and matching candidates.',
      'Only call proposeConstraint or proposeTableLock once targets are uniquely resolved.',
      'Never mutate state or invent IDs.',
    ].join(' '),
  });
}

async function defaultBedrockAgentRunner(
  input: NlAgentRunnerInput,
  collector: ProposalCollector,
): Promise<NlRuleResponse> {
  if (!hasBedrockRuntimeConfig()) {
    return parseRuleLocally(input.prompt, input.eventState, input.resolvedSelections, true);
  }

  const agent = createStrandsNlAgent(input.tools);
  const resolvedContext = input.resolvedSelections
    ? `\nResolved selections (term -> guestId): ${JSON.stringify(input.resolvedSelections)}`
    : '';
  const tableSummary = input.eventState.tables
    .map((t) => `${t.label}(${t.id})`)
    .slice(0, 60)
    .join(', ');

  const result = await agent.invoke(
    `Event: "${input.eventState.title}" (${input.eventState.eventId}). Tables: ${tableSummary}.${resolvedContext}\nRequest: ${input.prompt}`,
    {
      cancelSignal: input.signal,
      limits: { turns: 5 },
    },
  );

  if (input.signal.aborted || result.stopReason === 'cancelled') {
    throw new Error('Strands agent invocation timed out or was cancelled.');
  }

  const structured = result.structuredOutput as
    | z.infer<typeof nlAgentStructuredOutputSchema>
    | undefined;

  if (structured) {
    // Guard against silent LLM guessing if the prompt had unresolved homonyms
    const localCheck = parseRuleLocally(
      input.prompt,
      input.eventState,
      input.resolvedSelections,
      false,
    );
    if (
      structured.status === 'proposed' &&
      localCheck.status === 'disambiguation_needed'
    ) {
      return localCheck;
    }

    if (structured.status === 'proposed' && structured.proposedConstraint) {
      const guestIds = new Set(input.eventState.guests.map((g) => g.id));
      if (
        !guestIds.has(structured.proposedConstraint.guestAId) ||
        !guestIds.has(structured.proposedConstraint.guestBId) ||
        structured.proposedConstraint.guestAId === structured.proposedConstraint.guestBId
      ) {
        return parseRuleLocally(input.prompt, input.eventState, input.resolvedSelections, true);
      }
    }

    return {
      status: structured.status,
      message: structured.message,
      ...(structured.proposedConstraint
        ? {
            proposedConstraint: {
              type: structured.proposedConstraint.type,
              guestAId: structured.proposedConstraint.guestAId,
              guestBId: structured.proposedConstraint.guestBId,
              ...(structured.proposedConstraint.minTableDistance !== undefined
                ? { minTableDistance: structured.proposedConstraint.minTableDistance }
                : {}),
              ...(structured.proposedConstraint.reason !== undefined
                ? { reason: structured.proposedConstraint.reason }
                : {}),
            },
          }
        : {}),
      ...(structured.proposedTableLock
        ? { proposedTableLock: structured.proposedTableLock }
        : {}),
      ...(structured.candidates ? { candidates: structured.candidates } : {}),
      fallbackUsed: false,
    };
  }

  if (collector.lastConstraint) {
    return {
      status: 'proposed',
      message: result.toString() || 'Proposed seating constraint.',
      proposedConstraint: collector.lastConstraint,
      fallbackUsed: false,
    };
  }

  if (collector.lastTableLock) {
    return {
      status: 'proposed',
      message: result.toString() || `Propose ${collector.lastTableLock.action} on table ${collector.lastTableLock.tableLabel}.`,
      proposedTableLock: collector.lastTableLock,
      fallbackUsed: false,
    };
  }

  return parseRuleLocally(input.prompt, input.eventState, input.resolvedSelections, true);
}

/**
 * Parses a natural-language seating rule or table lock into a strictly read-only
 * NlRuleResponse using @strands-agents/sdk with a hard 6-second timeout and
 * deterministic local NLP + fuzzy fallback.
 */
export async function parseNaturalLanguageRule(
  input: ParseNlRuleInput,
): Promise<NlRuleResponse> {
  const prompt = input.prompt.trim();
  if (!prompt) {
    return {
      status: 'unrecognized',
      message: 'Prompt cannot be empty.',
      fallbackUsed: false,
    };
  }

  const timeoutMs =
    typeof input.timeoutMs === 'number' && input.timeoutMs > 0
      ? input.timeoutMs
      : DEFAULT_NL_TIMEOUT_MS;

  const collector: ProposalCollector = {};
  const tools = createNlRuleTools(input.eventState, collector);
  const controller = new AbortController();

  const runner: NlAgentRunner =
    input.agentRunner ??
    ((runnerInput) => defaultBedrockAgentRunner(runnerInput, collector));

  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new Error(`NL rule agent exceeded ${timeoutMs}ms timeout`));
      reject(new Error(`NL rule agent exceeded ${timeoutMs}ms timeout`));
    }, timeoutMs);
  });

  try {
    const response = await Promise.race([
      runner({
        prompt,
        eventState: input.eventState,
        ...(input.resolvedSelections ? { resolvedSelections: input.resolvedSelections } : {}),
        tools,
        signal: controller.signal,
        timeoutMs,
      }),
      timeoutPromise,
    ]);
    return response;
  } catch {
    controller.abort();
    return parseRuleLocally(prompt, input.eventState, input.resolvedSelections, true);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function jsonResponse(statusCode: number, body: unknown): APIGatewayProxyResult {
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
    bodyText: rawBody,
  };
}

function extractEventId(path: string, paramEventId?: string): string | null {
  if (paramEventId) return decodeURIComponent(paramEventId);
  const match = path.match(/\/events\/([^/]+)\/nl-rules\/?$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

/**
 * Factory creating the strictly read-only Lambda API Gateway handler for POST /events/{eventId}/nl-rules.
 */
export function createNlRulesHandler(
  repo: VenueRepository = new DynamoVenueRepository(),
  options: NlRulesHandlerOptions = {},
): (event: ApiGatewayEvent) => Promise<APIGatewayProxyResult> {
  return async (event: ApiGatewayEvent): Promise<APIGatewayProxyResult> => {
    try {
      const { method, path, eventId: paramEventId, bodyText } = extractRequestMeta(event);

      if (method === 'OPTIONS') {
        return jsonResponse(204, null);
      }

      if (method !== 'POST') {
        return jsonResponse(405, {
          error: `Method ${method} not allowed on ${path}`,
        });
      }

      if (!bodyText || bodyText.trim() === '') {
        return jsonResponse(400, { error: 'Request body is required.', code: 'BAD_REQUEST' });
      }

      let parsedBody: {
        prompt?: unknown;
        resolvedSelections?: Record<string, string>;
        eventState?: EventState;
        timeoutMs?: number;
      };
      try {
        parsedBody = JSON.parse(bodyText) as typeof parsedBody;
      } catch {
        return jsonResponse(400, { error: 'Invalid JSON request body.', code: 'BAD_REQUEST' });
      }

      if (typeof parsedBody.prompt !== 'string' || parsedBody.prompt.trim() === '') {
        return jsonResponse(400, {
          error: 'Field "prompt" must be a non-empty string.',
          code: 'BAD_REQUEST',
        });
      }

      let eventState = parsedBody.eventState;
      if (!eventState) {
        const eventId = extractEventId(path, paramEventId);
        if (!eventId) {
          return jsonResponse(400, {
            error: 'Missing eventId path parameter or eventState payload.',
            code: 'BAD_REQUEST',
          });
        }
        const loaded = await repo.getEvent(eventId);
        if (!loaded) {
          throw new NotFoundError(`Event "${eventId}" not found.`);
        }
        eventState = loaded;
      }

      const timeoutMs =
        typeof parsedBody.timeoutMs === 'number' && parsedBody.timeoutMs > 0
          ? parsedBody.timeoutMs
          : (options.defaultTimeoutMs ?? DEFAULT_NL_TIMEOUT_MS);

      const response = await parseNaturalLanguageRule({
        prompt: parsedBody.prompt,
        eventState,
        ...(parsedBody.resolvedSelections
          ? { resolvedSelections: parsedBody.resolvedSelections }
          : {}),
        timeoutMs,
        ...(options.agentRunner ? { agentRunner: options.agentRunner } : {}),
      });

      return jsonResponse(200, response);
    } catch (err) {
      if (err instanceof NotFoundError) {
        return jsonResponse(404, { error: err.message, code: 'NOT_FOUND' });
      }
      const message = err instanceof Error ? err.message : 'Internal server error';
      return jsonResponse(500, { error: message, code: 'INTERNAL_ERROR' });
    }
  };
}

export const handler = createNlRulesHandler();
