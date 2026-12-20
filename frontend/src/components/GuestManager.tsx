import { useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Lock,
  Plus,
  Search,
  Snowflake,
  Unlock,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  exportCatererCsv,
  parseMessyGuestCsv,
  type CsvImportResult,
  type Guest,
  type GuestTag,
  type Table,
  type WeddingSide,
} from '@shaadi/core-solver';
import { cn } from '../lib/utils';
import { useVenueStore } from '../state/useVenueStore';
import { PillButton } from './ui/primitives';

const ALL_TAGS: Array<{ value: GuestTag; label: string; badgeClass: string }> = [
  { value: 'elderly', label: 'Elderly', badgeClass: 'bg-amber-500/15 text-[#92400E] border-amber-600/40' },
  { value: 'wheelchair', label: 'Wheelchair', badgeClass: 'bg-sky-500/15 text-sky-900 border-sky-600/40' },
  { value: 'infant', label: 'Infant', badgeClass: 'bg-pink-500/15 text-pink-900 border-pink-600/40' },
  { value: 'vip', label: 'VIP', badgeClass: 'bg-purple-500/15 text-purple-900 border-purple-600/40' },
  { value: 'kid', label: 'Kid', badgeClass: 'bg-indigo-500/15 text-indigo-900 border-indigo-600/40' },
  { value: 'pure_veg', label: 'Pure Veg', badgeClass: 'bg-emerald-500/15 text-emerald-900 border-emerald-600/40' },
  { value: 'jain', label: 'Jain', badgeClass: 'bg-lime-500/15 text-lime-900 border-lime-600/45' },
];

const SAMPLE_MESSY_CSV = `Guest Name,Family,Side,Age,Dietary / Notes,Aliases,Locked,Table
"Sharma ji + 3",Sharma Extended,bride,elder,"pure_veg, elderly","Sharma Uncle; Tauji",yes,
"Meera Kapoor",Kapoor,bride,adult,"wheelchair, pure veg","Meera Bua",true,T-01
"Aryan Malhotra + 2",Malhotra,groom,adult,"jain","Chhotu",no,
"Kamla Devi",Gupta,mutual,elder,"elderly, pure_veg","Kamla Nani",1,`;

function tagBadgeStyle(tag: GuestTag): string {
  return (
    ALL_TAGS.find((t) => t.value === tag)?.badgeClass ??
    'bg-slate-200/75 text-[#1E293B] border-slate-400/60'
  );
}

function formatTagLabel(tag: GuestTag): string {
  return ALL_TAGS.find((t) => t.value === tag)?.label ?? tag;
}

interface GuestManagerProps {
  onClose?: () => void;
}

export function GuestManager({ onClose }: GuestManagerProps) {
  const event = useVenueStore((s) => s.event);
  const setOpenDrawer = useVenueStore((s) => s.setOpenDrawer);
  const handleClose = onClose ?? (() => setOpenDrawer('none'));
  const selectTable = useVenueStore((s) => s.selectTable);
  const selectGuest = useVenueStore((s) => s.selectGuest);
  const selectedGuestId = useVenueStore((s) => s.selectedGuestId);
  const moveGuestManual = useVenueStore((s) => s.moveGuestManual);
  const toggleGuestLock = useVenueStore((s) => s.toggleGuestLock);
  const toggleTableFreeze = useVenueStore((s) => s.toggleTableFreeze);
  const importCsvGuests = useVenueStore((s) => s.importCsvGuests);
  const addGuest = useVenueStore((s) => s.addGuest);
  const runSolve = useVenueStore((s) => s.runSolve);

  const [query, setQuery] = useState('');
  const [sideFilter, setSideFilter] = useState<'all' | WeddingSide>('all');
  const [tagFilter, setTagFilter] = useState<'all' | GuestTag>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'seated' | 'unseated' | 'locked'>('all');

  // Modals / sub-panels
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [csvResult, setCsvResult] = useState<CsvImportResult | null>(null);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newFamily, setNewFamily] = useState('');
  const [newAliases, setNewAliases] = useState('');
  const [newSide, setNewSide] = useState<WeddingSide>('bride');
  const [newAgeGroup, setNewAgeGroup] = useState<Guest['ageGroup']>('adult');
  const [newTags, setNewTags] = useState<GuestTag[]>([]);
  const [newLockedTableId, setNewLockedTableId] = useState('');

  const tableById = useMemo(() => {
    const map = new Map<string, Table>();
    for (const t of event.tables) {
      map.set(t.id, t);
    }
    return map;
  }, [event.tables]);

  const sortedTables = useMemo(
    () => [...event.tables].filter((t) => !t.isDisabled).sort((a, b) => a.label.localeCompare(b.label)),
    [event.tables],
  );

  const tableOccupancy = useMemo(() => {
    const counts = new Map<string, number>();
    for (const tableId of Object.values(event.currentPlan.assignments)) {
      counts.set(tableId, (counts.get(tableId) ?? 0) + 1);
    }
    return counts;
  }, [event.currentPlan.assignments]);

  const unseatedGuests = useMemo(() => {
    const unseatedSet = new Set(event.currentPlan.unseatedGuestIds);
    return event.guests.filter(
      (g) => unseatedSet.has(g.id) || !event.currentPlan.assignments[g.id],
    );
  }, [event.guests, event.currentPlan.assignments, event.currentPlan.unseatedGuestIds]);

  const filteredGuests = useMemo(() => {
    const q = query.trim().toLowerCase();
    return event.guests.filter((guest) => {
      const assignedTableId = event.currentPlan.assignments[guest.id];
      const assignedTable = assignedTableId ? tableById.get(assignedTableId) : undefined;

      if (sideFilter !== 'all' && guest.side !== sideFilter) return false;
      if (tagFilter !== 'all' && !guest.tags.includes(tagFilter)) return false;
      if (statusFilter === 'seated' && !assignedTableId) return false;
      if (statusFilter === 'unseated' && assignedTableId) return false;
      if (statusFilter === 'locked' && !guest.isLocked) return false;

      if (!q) return true;
      if (guest.name.toLowerCase().includes(q)) return true;
      if (guest.familyId.toLowerCase().includes(q)) return true;
      if (guest.aliases?.some((a) => a.toLowerCase().includes(q))) return true;
      if (assignedTable?.label.toLowerCase().includes(q)) return true;
      return false;
    });
  }, [event.guests, event.currentPlan.assignments, query, sideFilter, tagFilter, statusFilter, tableById]);

  const csvPreview = useMemo(() => {
    if (!csvText.trim()) return null;
    return parseMessyGuestCsv(csvText);
  }, [csvText]);

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setCsvResult(null);
  };

  const handleImportCsv = () => {
    if (!csvText.trim()) return;
    const res = importCsvGuests(csvText);
    setCsvResult(res);
  };

  const handleExportCatererCsv = () => {
    const csv = exportCatererCsv(event);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${event.eventId}-caterer-seating.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleToggleNewTag = (tag: GuestTag) => {
    setNewTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const handleAddGuestSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = newName.trim();
    if (!trimmedName) return;

    const familySlug = (newFamily.trim() || trimmedName)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const familyId = familySlug.startsWith('fam-') ? familySlug : `fam-${familySlug || 'custom'}`;

    const aliases = newAliases
      .split(/[,;]/)
      .map((a) => a.trim())
      .filter(Boolean);

    const tags = new Set<GuestTag>(newTags);
    if (newAgeGroup === 'elder') tags.add('elderly');
    if (newAgeGroup === 'infant') tags.add('infant');
    if (newAgeGroup === 'child') tags.add('kid');

    addGuest({
      name: trimmedName,
      ...(aliases.length > 0 ? { aliases } : {}),
      familyId,
      side: newSide,
      tags: Array.from(tags),
      ageGroup: newAgeGroup,
      isLocked: Boolean(newLockedTableId),
      ...(newLockedTableId ? { lockedTableId: newLockedTableId } : {}),
    });

    setNewName('');
    setNewFamily('');
    setNewAliases('');
    setNewTags([]);
    setNewLockedTableId('');
    setShowAddForm(false);
  };

  return (
    <div className="flex h-full flex-col bg-white/55 text-[#0F172A]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/70 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-600/35 bg-emerald-500/15 text-emerald-800">
            <Users className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">Guest &amp; Table Manager</h2>
            <p className="text-[13px] text-[#334155]">
              {event.guests.length} total guests &middot; {unseatedGuests.length} unseated
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleClose();
          }}
          className="relative z-20 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/70 bg-white/45 text-[#0B1A33] transition-[background-color,border-color,color] duration-150 hover:border-amber-500/60 hover:bg-white/85 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
          aria-label="Close Guest Manager"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Action Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-white/70 bg-white/45 px-5 py-3">
        <PillButton
          variant="secondary"
          size="sm"
          onClick={() => {
            setShowAddForm((prev) => !prev);
            setShowCsvModal(false);
          }}
          className="border-emerald-600/45 bg-emerald-500/15 text-emerald-900 hover:bg-emerald-500/25"
        >
          <UserPlus className="h-3.5 w-3.5" />
          <span>Add Guest</span>
        </PillButton>

        <PillButton
          variant="secondary"
          size="sm"
          onClick={() => {
            setShowCsvModal(true);
            setShowAddForm(false);
          }}
          className="border-amber-600/45 bg-amber-500/18 text-[#92400E] hover:bg-amber-500/28"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>Import Messy CSV</span>
        </PillButton>

        <PillButton
          variant="secondary"
          size="sm"
          onClick={handleExportCatererCsv}
          className="ml-auto"
        >
          <Download className="h-3.5 w-3.5 text-emerald-700" />
          <span>Export Caterer CSV</span>
        </PillButton>
      </div>

      {/* Quick Add Guest Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddGuestSubmit}
          className="space-y-3 border-b border-white/70 bg-white/55 px-5 py-4"
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold uppercase tracking-wider text-emerald-800">
              Quick Add Guest
            </span>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="rounded text-[13px] font-medium text-[#334155] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              Cancel
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Full Name (e.g. Sunita Sharma)"
              className="rounded-lg border border-slate-300/80 bg-white/80 px-3 py-1.5 text-[13px] text-[#0F172A] placeholder:text-[#475569] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            />
            <input
              type="text"
              value={newFamily}
              onChange={(e) => setNewFamily(e.target.value)}
              placeholder="Family Group (e.g. Sharma)"
              className="rounded-lg border border-slate-300/80 bg-white/80 px-3 py-1.5 text-[13px] text-[#0F172A] placeholder:text-[#475569] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            />
            <input
              type="text"
              value={newAliases}
              onChange={(e) => setNewAliases(e.target.value)}
              placeholder="Aliases (e.g. Bua Ji, Sunita Auntie)"
              className="rounded-lg border border-slate-300/80 bg-white/80 px-3 py-1.5 text-[13px] text-[#0F172A] placeholder:text-[#475569] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            />
            <div className="flex gap-2">
              <select
                value={newSide}
                onChange={(e) => setNewSide(e.target.value as WeddingSide)}
                className="flex-1 rounded-lg border border-slate-300/80 bg-white/80 px-2 py-1.5 text-[13px] text-[#0F172A] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                <option value="bride">Bride Side</option>
                <option value="groom">Groom Side</option>
                <option value="mutual">Mutual</option>
              </select>
              <select
                value={newAgeGroup}
                onChange={(e) => setNewAgeGroup(e.target.value as Guest['ageGroup'])}
                className="flex-1 rounded-lg border border-slate-300/80 bg-white/80 px-2 py-1.5 text-[13px] text-[#0F172A] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                <option value="adult">Adult</option>
                <option value="elder">Elder</option>
                <option value="child">Child</option>
                <option value="infant">Infant</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {ALL_TAGS.map((tag) => {
              const active = newTags.includes(tag.value);
              return (
                <button
                  key={tag.value}
                  type="button"
                  onClick={() => handleToggleNewTag(tag.value)}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-[13px] font-medium transition-[background-color,border-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none',
                    active
                      ? tag.badgeClass
                      : 'border-slate-300/80 bg-white/65 text-[#334155] hover:border-amber-500/50',
                  )}
                >
                  {tag.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2">
            <select
              value={newLockedTableId}
              onChange={(e) => setNewLockedTableId(e.target.value)}
              className="rounded-lg border border-slate-300/80 bg-white/80 px-2.5 py-1.5 text-[13px] text-[#0F172A] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <option value="">Auto-seat on next solve</option>
              {sortedTables.map((t) => (
                <option key={t.id} value={t.id}>
                  Lock to {t.label} ({t.zone})
                </option>
              ))}
            </select>
            <PillButton
              type="submit"
              variant="primary"
              size="sm"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Save Guest</span>
            </PillButton>
          </div>
        </form>
      )}

      {/* Unseated Overflow Tray */}
      {unseatedGuests.length > 0 && (
        <div className="border-b border-amber-600/35 bg-amber-50/75 px-5 py-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#92400E]">
              <AlertTriangle className="h-3.5 w-3.5 text-[#D97706]" />
              Unseated Overflow Tray ({unseatedGuests.length})
            </span>
            <button
              type="button"
              onClick={() => void runSolve('Seat Overflow Guests', 'incremental_repair')}
              className="rounded-full border border-amber-600/45 bg-amber-500/20 px-2.5 py-0.5 text-[13px] font-medium text-[#92400E] transition-[background-color] duration-150 hover:bg-amber-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
            >
              Auto-Fit Overflow
            </button>
          </div>
          <div className="flex max-h-28 flex-col gap-1.5 overflow-y-auto pr-1">
            {unseatedGuests.map((guest) => (
              <div
                key={guest.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-white/80 bg-white/75 px-2.5 py-1.5 text-[13px]"
              >
                <div className="min-w-0">
                  <span className="font-medium text-[#0F172A]">{guest.name}</span>
                  <span className="ml-2 text-[13px] text-[#334155]">{guest.familyId}</span>
                </div>
                <select
                  value=""
                  onChange={(e) => moveGuestManual(guest.id, e.target.value || null)}
                  className="rounded-lg border border-slate-300/80 bg-white/90 px-2 py-1 text-[13px] text-[#0F172A] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                >
                  <option value="">Assign table...</option>
                  {sortedTables.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label} ({tableOccupancy.get(t.id) ?? 0}/{t.capacity})
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Search & Filters */}
      <div className="space-y-2.5 border-b border-white/70 px-5 py-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#475569]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, alias (Dadi, Tauji), family, or table (T-04)..."
            className="w-full rounded-lg border border-white/80 bg-white/75 py-1.5 pl-8 pr-8 text-[13px] text-[#0F172A] placeholder:text-[#475569] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#334155] hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2">
          <select
            value={sideFilter}
            onChange={(e) => setSideFilter(e.target.value as 'all' | WeddingSide)}
            className="rounded-lg border border-white/80 bg-white/75 px-2 py-1 text-[13px] text-[#0F172A] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            <option value="all">All Sides</option>
            <option value="bride">Bride</option>
            <option value="groom">Groom</option>
            <option value="mutual">Mutual</option>
          </select>

          <select
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value as 'all' | GuestTag)}
            className="rounded-lg border border-white/80 bg-white/75 px-2 py-1 text-[13px] text-[#0F172A] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            <option value="all">All Tags</option>
            {ALL_TAGS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as 'all' | 'seated' | 'unseated' | 'locked')
            }
            className="rounded-lg border border-white/80 bg-white/75 px-2 py-1 text-[13px] text-[#0F172A] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            <option value="all">All Status ({event.guests.length})</option>
            <option value="seated">Seated</option>
            <option value="unseated">Unseated ({unseatedGuests.length})</option>
            <option value="locked">Locked Only</option>
          </select>
        </div>
      </div>

      {/* Guest List */}
      <div className="flex-1 space-y-2 overflow-y-auto px-5 py-3">
        <div className="flex items-center justify-between text-[13px] text-[#334155]">
          <span>Showing {filteredGuests.length} guests</span>
          <span>Lock Guest = stay at table &middot; Freeze Table = no changes</span>
        </div>

        {filteredGuests.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white/45 py-10 text-center text-[13px] text-[#334155]">
            No guests match the current filters.
          </div>
        ) : (
          filteredGuests.map((guest) => {
            const tableId = event.currentPlan.assignments[guest.id] ?? null;
            const table = tableId ? tableById.get(tableId) : undefined;
            const isSelected = selectedGuestId === guest.id;

            return (
              <div
                key={guest.id}
                onClick={() => {
                  selectGuest(guest.id);
                  if (table) selectTable(table.id);
                }}
                className={cn(
                  'cursor-pointer rounded-xl border p-3 transition-[border-color,background-color] duration-150 motion-reduce:transition-none',
                  isSelected
                    ? 'border-amber-600/60 bg-amber-500/15'
                    : 'border-white/75 bg-white/55 hover:border-amber-500/45 hover:bg-white/78',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-semibold text-[#0F172A]">
                        {guest.name}
                      </span>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[13px] font-medium uppercase',
                          guest.side === 'bride'
                            ? 'bg-rose-500/12 text-rose-800'
                            : guest.side === 'groom'
                              ? 'bg-sky-500/15 text-sky-900'
                              : 'bg-slate-200/80 text-[#1E293B]',
                        )}
                      >
                        {guest.side}
                      </span>
                      {guest.isLocked && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/20 px-2 py-0.5 text-[13px] font-medium text-[#92400E]">
                          <Lock className="h-3 w-3" /> Locked
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-[13px] text-[#334155]">
                      {guest.familyId}
                      {guest.aliases && guest.aliases.length > 0
                        ? ` · aka ${guest.aliases.join(', ')}`
                        : ''}
                    </p>
                  </div>

                  {/* Table + Freeze Control */}
                  <div
                    className="flex shrink-0 items-center gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <select
                      aria-label={`Assign table for ${guest.name}`}
                      value={tableId ?? ''}
                      onChange={(e) => moveGuestManual(guest.id, e.target.value || null)}
                      className="rounded-lg border border-slate-300/80 bg-white/85 px-2 py-1 text-[13px] font-medium text-[#0F172A] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                    >
                      <option value="">Unseated</option>
                      {sortedTables.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label} ({tableOccupancy.get(t.id) ?? 0}/{t.capacity})
                          {t.isFrozen ? ' ❄' : ''}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      onClick={() => toggleGuestLock(guest.id)}
                      title={guest.isLocked ? 'Unlock Guest' : 'Lock Guest to current table'}
                      className={cn(
                        'rounded-lg border p-1.5 transition-[background-color,border-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none',
                        guest.isLocked
                          ? 'border-amber-600/50 bg-amber-500/20 text-[#92400E]'
                          : 'border-white/80 bg-white/70 text-[#334155] hover:border-amber-500/45 hover:text-[#0F172A]',
                      )}
                    >
                      {guest.isLocked ? (
                        <Lock className="h-3.5 w-3.5" />
                      ) : (
                        <Unlock className="h-3.5 w-3.5" />
                      )}
                    </button>

                    {table && (
                      <button
                        type="button"
                        onClick={() => toggleTableFreeze(table.id)}
                        title={
                          table.isFrozen
                            ? `Unfreeze ${table.label}`
                            : `Freeze ${table.label} (no additions or removals)`
                        }
                        className={cn(
                          'rounded-lg border p-1.5 transition-[background-color,border-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none',
                          table.isFrozen
                            ? 'border-cyan-600/50 bg-cyan-500/18 text-cyan-900'
                            : 'border-white/80 bg-white/70 text-[#334155] hover:border-cyan-600/45 hover:text-[#0F172A]',
                        )}
                      >
                        <Snowflake className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {guest.tags.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {guest.tags.map((tag) => (
                      <span
                        key={tag}
                        className={cn(
                          'rounded-full border px-2.5 py-0.5 text-[13px] font-medium',
                          tagBadgeStyle(tag),
                        )}
                      >
                        {formatTagLabel(tag)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Messy CSV Import Modal */}
      {showCsvModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-sky-950/30 p-4 backdrop-blur-sm">
          <div className="frozen-glass-drawer flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border text-[#0B1A33]">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-5 py-4">
              <div className="flex items-center gap-2.5">
                <FileSpreadsheet className="h-5 w-5 text-[#B45309]" />
                <div>
                  <h3 className="text-sm font-semibold text-[#0F172A]">
                    Import Messy Guest CSV
                  </h3>
                  <p className="text-[13px] text-[#334155]">
                    Auto-expands &ldquo;Sharma ji + 3&rdquo;, normalizes tags, strips BOM &amp; mixed booleans
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCsvModal(false)}
                className="rounded-lg p-1 text-[#334155] hover:bg-white hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-slate-300/80 bg-white/75 px-3.5 py-1.5 text-[13px] font-medium text-[#0F172A] transition-[background-color,border-color] duration-150 hover:border-amber-500/50 hover:bg-white motion-reduce:transition-none">
                  <Upload className="h-3.5 w-3.5 text-emerald-700" />
                  Choose CSV File
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={(e) => void handleFileUpload(e)}
                    className="hidden"
                  />
                </label>

                <button
                  type="button"
                  onClick={() => {
                    setCsvText(SAMPLE_MESSY_CSV);
                    setCsvResult(null);
                  }}
                  className="rounded-full border border-amber-600/45 bg-amber-500/15 px-3.5 py-1.5 text-[13px] font-medium text-[#92400E] transition-[background-color] duration-150 hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 motion-reduce:transition-none"
                >
                  Load Sample Messy CSV
                </button>
              </div>

              <textarea
                rows={7}
                value={csvText}
                onChange={(e) => {
                  setCsvText(e.target.value);
                  setCsvResult(null);
                }}
                placeholder={`Paste messy CSV here...\nExample:\nGuest Name,Family,Side,Age,Tags\n"Sharma ji + 3",Sharma,bride,elder,"pure_veg, elderly"`}
                className="w-full rounded-xl border border-slate-300/80 bg-white/85 p-3 font-mono text-[13px] text-[#0F172A] placeholder:text-[#475569] focus:border-amber-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
              />

              {csvPreview && (
                <div className="rounded-xl border border-white/80 bg-white/65 p-3 text-[13px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-[#0F172A]">
                      Preview: {csvPreview.guests.length} guests parsed
                    </span>
                    <span className="rounded-full border border-emerald-600/35 bg-emerald-500/15 px-2.5 py-0.5 text-[13px] font-medium text-emerald-900">
                      +{csvPreview.expandedCount} companions expanded
                    </span>
                  </div>
                  {csvPreview.warnings.length > 0 && (
                    <ul className="mt-2 max-h-24 space-y-1 overflow-y-auto text-[13px] text-[#92400E]">
                      {csvPreview.warnings.map((w, idx) => (
                        <li key={idx}>• {w}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {csvResult && (
                <div className="rounded-xl border border-emerald-600/40 bg-emerald-50/85 p-3 text-[13px] text-emerald-950">
                  <div className="flex items-center gap-2 font-semibold">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                    Imported {csvResult.guests.length} guests ({csvResult.expandedCount} expanded companions)
                  </div>
                  {csvResult.warnings.length > 0 && (
                    <p className="mt-1 text-[13px] text-[#92400E]">
                      {csvResult.warnings.length} parser warning(s) logged.
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200/80 px-5 py-3">
              <PillButton
                variant="secondary"
                size="sm"
                onClick={() => setShowCsvModal(false)}
              >
                Close
              </PillButton>
              <PillButton
                variant="primary"
                size="sm"
                disabled={!csvText.trim()}
                onClick={handleImportCsv}
              >
                Import into Guest List
              </PillButton>
              {csvResult && (
                <PillButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setShowCsvModal(false);
                    void runSolve('CSV Guest Import', 'incremental_repair');
                  }}
                  className="border-amber-600/55 bg-amber-500/20 font-semibold text-[#92400E] hover:bg-amber-500/28"
                >
                  Re-Optimize Seating
                </PillButton>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
