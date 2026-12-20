import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Flame,
  MapPin,
  Search,
  Sparkles,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import type { Guest, Table } from '@shaadi/core-solver';
import { GlassPanel, PillButton, StatusBadge } from '../components/ui/primitives';
import { cn } from '../lib/utils';
import { useVenueStore } from '../state/useVenueStore';

interface UsherCheckInPageProps {
  eventId?: string;
  onNavigate: (to: string) => void;
}

const SURNAME_CANONICAL: Record<string, string> = {
  agrawal: 'agarwal',
  aggarwal: 'agarwal',
  agarwal: 'agarwal',
  agarwalla: 'agarwal',
  choudhary: 'chaudhari',
  chaudhary: 'chaudhari',
  chowdhury: 'chaudhari',
  choudhury: 'chaudhari',
  chaudhuri: 'chaudhari',
  sharma: 'sarma',
  sarma: 'sarma',
  verma: 'varma',
  varma: 'varma',
  kapoor: 'kapur',
  kapur: 'kapur',
  gupta: 'gupta',
  goopta: 'gupta',
  mehta: 'mehta',
  mahta: 'mehta',
  malhotra: 'malhotra',
  mehrotra: 'malhotra',
  bhattacharya: 'bhattacharya',
  bhattacharjee: 'bhattacharya',
  mukherjee: 'mukherjee',
  mukhopadhyay: 'mukherjee',
  chatterjee: 'chatterjee',
  chattopadhyay: 'chatterjee',
  banerjee: 'banerjee',
  bandopadhyay: 'banerjee',
  nair: 'nayar',
  nayar: 'nayar',
  iyer: 'iyar',
  iyar: 'iyar',
};

function phoneticNormalizeToken(token: string): string {
  const cleaned = token.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!cleaned) return '';
  const mapped = SURNAME_CANONICAL[cleaned];
  if (mapped) return mapped;

  return cleaned
    .replace(/ph/g, 'f')
    .replace(/bh/g, 'b')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/sh/g, 's')
    .replace(/chh/g, 'c')
    .replace(/ch/g, 'c')
    .replace(/oo/g, 'u')
    .replace(/ee/g, 'i')
    .replace(/aa/g, 'a')
    .replace(/ou/g, 'au')
    .replace(/ow/g, 'au')
    .replace(/w/g, 'v')
    .replace(/y$/g, 'i')
    .replace(/([a-z])\1+/g, '$1');
}

function phoneticNormalizeText(text: string): string {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map(phoneticNormalizeToken)
    .filter(Boolean)
    .join(' ');
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const n = a.length;
  const m = b.length;
  if (n === 0) return m;
  if (m === 0) return n;

  const prev = new Array<number>(m + 1);
  const curr = new Array<number>(m + 1);
  for (let j = 0; j <= m; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= n; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    for (let j = 0; j <= m; j++) {
      prev[j] = curr[j] ?? 0;
    }
  }
  return prev[m] ?? Math.max(n, m);
}

interface SearchMatch {
  guest: Guest;
  table: Table | undefined;
  score: number;
  matchedVia: string;
}

interface IndexedGuest {
  guest: Guest;
  lowerName: string;
  nameTokens: string[];
  phoneticTokens: string[];
  aliasesLower: string[];
  aliasesPhonetic: string[];
  familyLower: string;
}

function scoreGuestMatch(
  item: IndexedGuest,
  rawQuery: string,
  phoneticQueryTokens: string[],
): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;

  // 1. Exact or prefix alias match (e.g. "Dadi", "Kamla Nani", "Sharma Uncle")
  for (let i = 0; i < item.aliasesLower.length; i++) {
    const alias = item.aliasesLower[i] ?? '';
    if (alias === q) return 100;
    if (alias.startsWith(q)) return 95;
    if (alias.includes(q)) return 88;
  }

  // 2. Exact / prefix / substring name match
  if (item.lowerName === q) return 99;
  if (item.lowerName.startsWith(q)) return 92;
  if (item.lowerName.includes(q)) return 84;

  // 3. Phonetic alias or name match (handles Agrawal <-> Aggarwal, Choudhary <-> Chaudhary)
  const phoneticFullQuery = phoneticQueryTokens.join(' ');
  for (const aliasPhon of item.aliasesPhonetic) {
    if (aliasPhon === phoneticFullQuery) return 93;
    if (aliasPhon.includes(phoneticFullQuery) && phoneticFullQuery.length >= 2) return 85;
  }

  let bestTokenScore = 0;
  for (const qt of phoneticQueryTokens) {
    if (!qt) continue;
    let tokenBest = 0;
    for (const pt of item.phoneticTokens) {
      if (pt === qt) {
        tokenBest = Math.max(tokenBest, 86);
      } else if (pt.startsWith(qt) && qt.length >= 2) {
        tokenBest = Math.max(tokenBest, 78);
      } else {
        const dist = levenshtein(qt, pt);
        const maxLen = Math.max(qt.length, pt.length);
        const maxAllowed = maxLen <= 4 ? 1 : 2;
        if (dist <= maxAllowed) {
          tokenBest = Math.max(tokenBest, 72 - dist * 10);
        }
      }
    }
    for (const rt of item.nameTokens) {
      const dist = levenshtein(q, rt);
      if (dist <= 2 && Math.max(q.length, rt.length) >= 4) {
        tokenBest = Math.max(tokenBest, 68 - dist * 10);
      }
    }
    bestTokenScore += tokenBest;
  }

  if (phoneticQueryTokens.length > 0) {
    const avg = bestTokenScore / phoneticQueryTokens.length;
    if (avg >= 55) return avg;
  }

  if (item.familyLower.includes(q)) return 52;
  return 0;
}

const DEMO_SEARCH_CHIPS = [
  'Dadi',
  'Kamla Nani',
  'Sharma Uncle',
  'Agrawal',
  'Choudhary',
  'Gupta',
];

export function UsherCheckInPage({ eventId, onNavigate }: UsherCheckInPageProps) {
  const event = useVenueStore((s) => s.event);
  const checkedInGuestIds = useVenueStore((s) => s.checkedInGuestIds);
  const toggleGuestCheckIn = useVenueStore((s) => s.toggleGuestCheckIn);
  const [query, setQuery] = useState('');
  const [selectedGuestId, setSelectedGuestId] = useState<string | null>(null);

  const checkedInSet = useMemo(() => new Set(checkedInGuestIds), [checkedInGuestIds]);
  const checkedInCount = useMemo(
    () => event.guests.filter((g) => checkedInSet.has(g.id)).length,
    [event.guests, checkedInSet],
  );

  const tableById = useMemo(
    () => new Map(event.tables.map((t) => [t.id, t])),
    [event.tables],
  );

  const indexedGuests = useMemo<IndexedGuest[]>(() => {
    return event.guests.map((guest) => {
      const lowerName = guest.name.toLowerCase();
      const nameTokens = lowerName.split(/\s+/).filter(Boolean);
      const phoneticTokens = nameTokens.map(phoneticNormalizeToken).filter(Boolean);
      const aliasesLower = (guest.aliases ?? []).map((a) => a.toLowerCase());
      const aliasesPhonetic = aliasesLower.map(phoneticNormalizeText).filter(Boolean);
      return {
        guest,
        lowerName,
        nameTokens,
        phoneticTokens,
        aliasesLower,
        aliasesPhonetic,
        familyLower: guest.familyId.toLowerCase(),
      };
    });
  }, [event.guests]);

  const matches = useMemo<SearchMatch[]>(() => {
    const q = query.trim();
    if (!q) {
      return indexedGuests
        .filter((item) => item.guest.aliases?.length || item.guest.tags.includes('vip'))
        .slice(0, 12)
        .map((item) => ({
          guest: item.guest,
          table: event.currentPlan.assignments[item.guest.id]
            ? tableById.get(event.currentPlan.assignments[item.guest.id]!)
            : undefined,
          score: 80,
          matchedVia: item.guest.aliases?.[0] ?? 'VIP / Elder',
        }));
    }

    const phoneticQueryTokens = q
      .toLowerCase()
      .split(/\s+/)
      .map(phoneticNormalizeToken)
      .filter(Boolean);

    const results: SearchMatch[] = [];
    for (const item of indexedGuests) {
      const score = scoreGuestMatch(item, q, phoneticQueryTokens);
      if (score >= 50) {
        const tid = event.currentPlan.assignments[item.guest.id];
        results.push({
          guest: item.guest,
          table: tid ? tableById.get(tid) : undefined,
          score,
          matchedVia:
            item.guest.aliases && item.guest.aliases.length > 0
              ? `aka ${item.guest.aliases[0]}`
              : item.guest.familyId,
        });
      }
    }

    results.sort((a, b) => b.score - a.score || a.guest.name.localeCompare(b.guest.name));
    return results.slice(0, 16);
  }, [query, indexedGuests, event.currentPlan.assignments, tableById]);

  const selectedGuest = useMemo(
    () => event.guests.find((g) => g.id === selectedGuestId) ?? matches[0]?.guest ?? null,
    [event.guests, selectedGuestId, matches],
  );

  const selectedTable = useMemo(() => {
    if (!selectedGuest) return undefined;
    const tid = event.currentPlan.assignments[selectedGuest.id];
    return tid ? tableById.get(tid) : undefined;
  }, [selectedGuest, event.currentPlan.assignments, tableById]);

  const coSeatedGuests = useMemo(() => {
    if (!selectedTable || !selectedGuest) return [];
    return event.guests
      .filter(
        (g) =>
          g.id !== selectedGuest.id &&
          event.currentPlan.assignments[g.id] === selectedTable.id,
      )
      .sort((a, b) => {
        const aFam = a.familyId === selectedGuest.familyId ? 0 : 1;
        const bFam = b.familyId === selectedGuest.familyId ? 0 : 1;
        return aFam - bFam || a.name.localeCompare(b.name);
      });
  }, [selectedTable, selectedGuest, event.guests, event.currentPlan.assignments]);

  return (
    <div className="winter-daylight-backdrop min-h-screen overflow-x-hidden text-[#0F172A]">
      {/* Top Frosted Glassmorphic Bar */}
      <header className="sticky top-0 z-20 px-3 pt-3 sm:px-4">
        <GlassPanel className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <PillButton
              variant="secondary"
              size="sm"
              onClick={() => onNavigate('/')}
              className="shrink-0"
            >
              <ArrowLeft className="size-3.5" />
              <span>Back to Studio</span>
            </PillButton>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[13px] font-bold tracking-wider text-[#92400E] uppercase">
                Gate Usher Check-In
              </h1>
              <p className="truncate text-[13px] text-[#334155]">
                {event.title} {eventId ? `(${eventId})` : ''}
              </p>
            </div>
          </div>

          <StatusBadge tone="emerald" className="shrink-0 font-mono">
            <CheckCircle2 className="size-3.5" />
            <span>
              Checked In: {checkedInCount} / {event.guests.length}
            </span>
          </StatusBadge>
        </GlassPanel>
      </header>

      <main className="mx-auto grid max-w-5xl grid-cols-1 gap-4 px-3 py-4 sm:px-4 md:grid-cols-12">
        {/* Search & Match List */}
        <section className="flex min-w-0 flex-col gap-3 md:col-span-5">
          <GlassPanel className="flex flex-col gap-3 p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[#B45309]" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedGuestId(null);
                }}
                placeholder="Search guest, spelling variant, or alias..."
                aria-label="Search guest, spelling variant, or alias"
                className={cn(
                  'w-full rounded-xl border border-white/80 bg-white/70 py-2.5 pl-10 pr-9 text-[13px] text-[#0F172A] placeholder:text-[#475569]',
                  'transition-[border-color,background-color] duration-150 ease-out motion-reduce:transition-none',
                  'focus:border-amber-600 focus:bg-white/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                )}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setSelectedGuestId(null);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#334155] transition-[color,background-color] duration-150 hover:bg-white hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                  aria-label="Clear search"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>

            {/* Quick Demo Chips */}
            <div className="flex flex-wrap gap-1.5">
              {DEMO_SEARCH_CHIPS.map((chip) => (
                <PillButton
                  key={chip}
                  variant="secondary"
                  size="sm"
                  active={query.toLowerCase() === chip.toLowerCase()}
                  onClick={() => {
                    setQuery(chip);
                    setSelectedGuestId(null);
                  }}
                >
                  {chip}
                </PillButton>
              ))}
            </div>

            {/* Matches */}
            <div className="flex flex-col gap-2">
              <p className="text-[13px] font-semibold text-[#1E293B]">
                {query.trim()
                  ? `${matches.length} instant match${matches.length === 1 ? '' : 'es'}`
                  : 'Quick Priority Guests'}
              </p>

              {matches.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-white/50 p-5 text-center text-[13px] text-[#334155]">
                  No match for &ldquo;{query}&rdquo;. Try first name, surname, or nickname.
                </div>
              ) : (
                <div className="flex max-h-[54vh] flex-col gap-1.5 overflow-y-auto pr-0.5">
                  {matches.map(({ guest, table, matchedVia }) => {
                    const active = selectedGuest?.id === guest.id;
                    const isCheckedIn = checkedInSet.has(guest.id);
                    return (
                      <button
                        key={guest.id}
                        type="button"
                        onClick={() => setSelectedGuestId(guest.id)}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-xl border p-2.5 text-left',
                          'transition-[background-color,border-color] duration-150 ease-out motion-reduce:transition-none',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                          active
                            ? 'border-amber-600/60 bg-amber-400/24 backdrop-blur-md'
                            : 'frozen-glass-subtle hover:border-amber-500/55 hover:bg-white/55',
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate text-[13px] font-semibold text-[#0F172A]">
                              {guest.name}
                            </p>
                            {isCheckedIn && (
                              <StatusBadge tone="emerald">Checked In ✓</StatusBadge>
                            )}
                          </div>
                          <p className="truncate text-[13px] text-[#334155]">{matchedVia}</p>
                        </div>
                        <StatusBadge
                          tone={table ? 'gold' : 'rose'}
                          className="shrink-0 font-mono font-bold"
                        >
                          {table ? table.label : 'Unseated'}
                        </StatusBadge>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </GlassPanel>
        </section>

        {/* Selected Guest Boarding Pass + Mini Floorplan */}
        <section className="min-w-0 md:col-span-7">
          {selectedGuest ? (
            <GlassPanel className="flex flex-col gap-4 p-4 sm:p-5">
              <div className="flex flex-col gap-3 border-b border-white/65 pb-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 flex-1">
                  <StatusBadge tone="gold">
                    <Sparkles className="size-3 shrink-0" />
                    <span className="truncate">
                      {selectedGuest.side.toUpperCase()} SIDE &middot;{' '}
                      {selectedGuest.ageGroup.toUpperCase()}
                    </span>
                  </StatusBadge>
                  <h2 className="mt-2 break-words text-xl font-bold text-[#0F172A] sm:text-2xl">
                    {selectedGuest.name}
                  </h2>
                  {selectedGuest.aliases && selectedGuest.aliases.length > 0 && (
                    <p className="mt-0.5 break-words text-[13px] text-[#334155]">
                      Aliases: {selectedGuest.aliases.join(', ')}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5 sm:shrink-0 sm:justify-end">
                  <PillButton
                    variant={checkedInSet.has(selectedGuest.id) ? 'primary' : 'secondary'}
                    size="md"
                    onClick={() => toggleGuestCheckIn(selectedGuest.id)}
                    className={
                      checkedInSet.has(selectedGuest.id)
                        ? 'border-emerald-700 bg-emerald-600 text-white hover:bg-emerald-700'
                        : undefined
                    }
                  >
                    <CheckCircle2 className="size-4 shrink-0" />
                    <span>
                      {checkedInSet.has(selectedGuest.id)
                        ? 'Checked In ✓'
                        : 'Mark Checked In'}
                    </span>
                  </PillButton>

                  {selectedTable ? (
                    <div className="rounded-2xl border border-amber-600/45 bg-amber-500/15 px-4 py-2.5 text-center">
                      <p className="text-[13px] font-semibold tracking-wider text-[#92400E] uppercase">
                        Escort To
                      </p>
                      <p className="font-mono text-2xl font-extrabold text-[#0F172A]">
                        {selectedTable.label}
                      </p>
                      <p className="text-[13px] text-[#334155]">{selectedTable.zone}</p>
                    </div>
                  ) : (
                    <div className="rounded-2xl border border-rose-600/45 bg-rose-50/80 px-4 py-2.5 text-center">
                      <p className="text-[13px] font-bold text-rose-800">UNSEATED</p>
                      <p className="text-[13px] text-rose-700">See Floor Coordinator</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Comfort & Zone Metrics */}
              {selectedTable && (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  <div className="rounded-xl border border-white/75 bg-white/55 p-3">
                    <div className="flex items-center gap-1.5 text-[13px] text-[#334155]">
                      <Flame className="size-3.5 text-[#B45309]" />
                      <span>Warmth Score</span>
                    </div>
                    <p className="mt-1 font-mono text-lg font-bold tabular-nums text-[#92400E]">
                      {selectedTable.warmthScore}/100
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/75 bg-white/55 p-3">
                    <div className="flex items-center gap-1.5 text-[13px] text-[#334155]">
                      <Volume2 className="size-3.5 text-sky-700" />
                      <span>DJ Noise</span>
                    </div>
                    <p className="mt-1 font-mono text-lg font-bold tabular-nums text-sky-900">
                      {selectedTable.noiseScore}/100
                    </p>
                  </div>
                  <div className="col-span-2 rounded-xl border border-white/75 bg-white/55 p-3 sm:col-span-1">
                    <div className="flex items-center gap-1.5 text-[13px] text-[#334155]">
                      <MapPin className="size-3.5 text-emerald-700" />
                      <span>Zone</span>
                    </div>
                    <p className="mt-1 truncate text-[13px] font-semibold text-emerald-800">
                      {selectedTable.zone}
                    </p>
                  </div>
                </div>
              )}

              {/* Dietary / Accessibility Tags */}
              {selectedGuest.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {selectedGuest.tags.map((tag) => (
                    <StatusBadge key={tag} tone="gold">
                      {tag.replace('_', ' ')}
                    </StatusBadge>
                  ))}
                </div>
              )}

              {/* Mini Venue Floorplan Pin */}
              <div className="rounded-xl border border-white/75 bg-white/55 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <span className="font-semibold text-[#0F172A]">Mini Venue Floorplan</span>
                  <span className="text-[#334155]">
                    North Mandap (Top) &middot; South Gate (Bottom)
                  </span>
                </div>
                <svg
                  viewBox="0 0 24 18"
                  className="h-48 w-full rounded-lg border border-white/80 bg-[#e4f3fc] sm:h-52"
                >
                  {/* Manicured Winter Lawn Turf */}
                  <rect
                    x="0.8"
                    y="0.6"
                    width="22.4"
                    height="16.4"
                    rx="0.9"
                    fill="#3B8C4F"
                    opacity="0.22"
                  />
                  {/* Center Stone Aisle */}
                  <rect x="11" y="2" width="2" height="15" fill="#94a3b8" opacity="0.45" />
                  {/* Mandap Stage */}
                  <rect
                    x="8.5"
                    y="0.4"
                    width="7"
                    height="1.5"
                    rx="0.4"
                    fill="#d97706"
                    opacity="0.85"
                  />
                  <text
                    x="12"
                    y="1.4"
                    textAnchor="middle"
                    fill="#ffffff"
                    fontSize="0.75"
                    fontWeight="bold"
                  >
                    MANDAP
                  </text>
                  {/* DJ Booth */}
                  <rect
                    x="21.8"
                    y="6.8"
                    width="1.8"
                    height="4.4"
                    rx="0.3"
                    fill="#0284c7"
                    opacity="0.8"
                  />
                  <text
                    x="22.7"
                    y="9.2"
                    textAnchor="middle"
                    fill="#ffffff"
                    fontSize="0.65"
                    fontWeight="bold"
                  >
                    DJ
                  </text>
                  {/* South Entrance */}
                  <rect x="9.5" y="16.7" width="5" height="1.1" rx="0.3" fill="#334155" />
                  <text x="12" y="17.5" textAnchor="middle" fill="#ffffff" fontSize="0.65" fontWeight="600">
                    SOUTH GATE
                  </text>

                  {selectedTable && (
                    <line
                      x1="12"
                      y1="16.7"
                      x2={selectedTable.x}
                      y2={selectedTable.y}
                      stroke="#b45309"
                      strokeWidth="0.18"
                      strokeDasharray="0.4 0.3"
                      opacity="0.95"
                    />
                  )}

                  {event.tables
                    .filter((t) => !t.isDisabled)
                    .map((table) => {
                      const isTarget = selectedTable?.id === table.id;
                      return (
                        <g key={table.id}>
                          {isTarget && (
                            <circle
                              cx={table.x}
                              cy={table.y}
                              r="1.35"
                              fill="#f59e0b"
                              opacity="0.35"
                            />
                          )}
                          <circle
                            cx={table.x}
                            cy={table.y}
                            r={isTarget ? 0.72 : 0.45}
                            fill={isTarget ? '#d97706' : '#ffffff'}
                            stroke={isTarget ? '#0f172a' : '#475569'}
                            strokeWidth={isTarget ? '0.16' : '0.09'}
                          />
                          {isTarget && (
                            <text
                              x={table.x}
                              y={table.y - 1.05}
                              textAnchor="middle"
                              fill="#78350f"
                              fontSize="0.88"
                              fontWeight="bold"
                            >
                              {table.label}
                            </text>
                          )}
                        </g>
                      );
                    })}
                </svg>
              </div>

              {/* Co-seated Family & Tablemates */}
              <div className="flex flex-col gap-2">
                <h3 className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#1E293B]">
                  <Users className="size-3.5 text-[#B45309]" />
                  <span>
                    Co-Seated at {selectedTable?.label ?? 'Table'} ({coSeatedGuests.length})
                  </span>
                </h3>
                {coSeatedGuests.length === 0 ? (
                  <p className="text-[13px] text-[#334155]">No co-seated guests found.</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {coSeatedGuests.map((mate) => {
                      const sameFamily = mate.familyId === selectedGuest.familyId;
                      return (
                        <button
                          key={mate.id}
                          type="button"
                          onClick={() => setSelectedGuestId(mate.id)}
                          className={cn(
                            'rounded-full border px-3 py-1 text-[13px]',
                            'transition-[background-color,border-color,color] duration-150 ease-out motion-reduce:transition-none',
                            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500',
                            sameFamily
                              ? 'border-emerald-600/45 bg-emerald-500/15 font-medium text-emerald-900 hover:bg-emerald-500/25'
                              : 'border-white/80 bg-white/65 text-[#1E293B] hover:border-amber-500/50 hover:bg-white',
                          )}
                        >
                          {mate.name}
                          {sameFamily ? ' (Family)' : ''}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </GlassPanel>
          ) : (
            <GlassPanel className="p-8 text-center text-[13px] text-[#334155]">
              Search and tap any guest to view their table, comfort metrics, and walking pin.
            </GlassPanel>
          )}
        </section>
      </main>
    </div>
  );
}
