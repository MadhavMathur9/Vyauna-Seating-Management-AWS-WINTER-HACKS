import type {
  CsvImportResult,
  EventState,
  Guest,
  GuestTag,
  WeddingSide,
} from './types.js';

const VALID_TAGS: ReadonlySet<GuestTag> = new Set([
  'elderly',
  'wheelchair',
  'infant',
  'vip',
  'kid',
  'pure_veg',
  'jain',
]);

/**
 * Parses RFC-4180 CSV text (supporting BOM, CRLF/LF, and quoted fields with embedded commas/quotes).
 */
function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }

  return rows;
}

function normalizeHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function slugifyFamily(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug ? `fam-${slug}` : 'fam-general';
}

function parseBooleanValue(
  raw: string | undefined,
  rowIndex: number,
  warnings: string[],
): boolean {
  if (!raw || raw.trim() === '') return false;
  const norm = raw.trim().toLowerCase();
  if (norm === 'yes' || norm === 'true' || norm === '1' || norm === 'y' || norm === 'locked' || norm === 'lock') {
    return true;
  }
  if (norm === 'no' || norm === 'false' || norm === '0' || norm === 'n' || norm === 'unlocked') {
    return false;
  }
  warnings.push(`Row ${rowIndex}: unrecognized lock boolean "${raw}", defaulting to false`);
  return false;
}

function parseSideValue(
  raw: string | undefined,
  rowIndex: number,
  warnings: string[],
): WeddingSide {
  if (!raw || raw.trim() === '') return 'mutual';
  const norm = raw.trim().toLowerCase();
  if (norm === 'bride' || norm === 'bride side' || norm === 'ladkiwale') return 'bride';
  if (norm === 'groom' || norm === 'groom side' || norm === 'ladkewale') return 'groom';
  if (norm === 'mutual' || norm === 'both' || norm === 'common') return 'mutual';
  warnings.push(`Row ${rowIndex}: unrecognized side "${raw}", defaulting to "mutual"`);
  return 'mutual';
}

function parseTagsValue(raw: string | undefined): GuestTag[] {
  if (!raw || raw.trim() === '') return [];
  const parts = raw
    .split(/[;|,/]/)
    .map((s) => s.trim().toLowerCase().replace(/\s+/g, '_'))
    .filter(Boolean);

  const tags = new Set<GuestTag>();
  for (const part of parts) {
    if (part === 'elder' || part === 'senior' || part === 'elderly') {
      tags.add('elderly');
    } else if (part === 'wc' || part === 'accessible' || part === 'wheelchair') {
      tags.add('wheelchair');
    } else if (part === 'veg' || part === 'pureveg' || part === 'pure_veg' || part === 'vegetarian') {
      tags.add('pure_veg');
    } else if (part === 'child' || part === 'kid') {
      tags.add('kid');
    } else if (part === 'baby' || part === 'toddler' || part === 'infant') {
      tags.add('infant');
    } else if (VALID_TAGS.has(part as GuestTag)) {
      tags.add(part as GuestTag);
    }
  }
  return Array.from(tags);
}

function parseAgeGroupValue(
  raw: string | undefined,
  tags: GuestTag[],
  rowIndex: number,
  warnings: string[],
): Guest['ageGroup'] {
  const norm = raw?.trim().toLowerCase();
  if (!norm) {
    if (tags.includes('elderly')) return 'elder';
    if (tags.includes('infant')) return 'infant';
    if (tags.includes('kid')) return 'child';
    return 'adult';
  }
  if (norm === 'elder' || norm === 'elderly' || norm === 'senior') return 'elder';
  if (norm === 'adult') return 'adult';
  if (norm === 'child' || norm === 'kid') return 'child';
  if (norm === 'infant' || norm === 'baby' || norm === 'toddler') return 'infant';
  warnings.push(`Row ${rowIndex}: unrecognized ageGroup "${raw}", defaulting to "adult"`);
  return 'adult';
}

function parseAliasesValue(raw: string | undefined): string[] | undefined {
  if (!raw || raw.trim() === '') return undefined;
  const list = raw
    .split(/[;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
}

/**
 * Parses messy guest CSV strings, expanding shorthand "+ N" companions (e.g. "Sharma ji + 3"),
 * stripping UTF-8 BOM, handling quoted fields & mixed booleans, and recording row warnings.
 */
export function parseMessyGuestCsv(csvText: string): CsvImportResult {
  const warnings: string[] = [];
  const guests: Guest[] = [];
  let expandedCount = 0;

  if (!csvText || !csvText.trim()) {
    warnings.push('CSV input is empty.');
    return { guests, warnings, expandedCount };
  }

  const rows = parseCsvRows(csvText);
  if (rows.length === 0) {
    warnings.push('No CSV rows found.');
    return { guests, warnings, expandedCount };
  }

  const headerRow = rows[0] ?? [];
  const colIndex = new Map<string, number>();
  headerRow.forEach((col, idx) => {
    colIndex.set(normalizeHeader(col), idx);
  });

  const findCol = (candidates: string[]): number => {
    for (const c of candidates) {
      const idx = colIndex.get(c);
      if (idx !== undefined) return idx;
    }
    return -1;
  };

  const nameIdx = findCol(['name', 'guestname', 'guest', 'fullname']);
  if (nameIdx === -1) {
    warnings.push('Missing required "name" column header.');
    return { guests, warnings, expandedCount };
  }

  const familyIdx = findCol(['family', 'familyid', 'familyname', 'group']);
  const sideIdx = findCol(['side', 'weddingside', 'party']);
  const ageIdx = findCol(['agegroup', 'age', 'groupage']);
  const tagsIdx = findCol(['tags', 'dietary', 'requirements', 'notes', 'dietaryaccessibilitytags']);
  const aliasesIdx = findCol(['aliases', 'alias', 'nickname', 'nicknames']);
  const lockedIdx = findCol(['islocked', 'locked', 'lock', 'lockstatus']);
  const lockedTableIdx = findCol(['lockedtableid', 'lockedtable', 'table', 'tableid']);

  const getCell = (r: string[], idx: number): string | undefined =>
    idx >= 0 && idx < r.length ? r[idx] : undefined;

  let guestSeq = 1;
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const rowNum = i + 1;

    if (row.length < headerRow.length && row.length === 1 && !row[0]) {
      continue;
    }
    if (row.length > headerRow.length) {
      warnings.push(`Row ${rowNum}: has ${row.length} columns (expected ${headerRow.length}); extra columns ignored`);
    }

    const rawName = getCell(row, nameIdx)?.trim() ?? '';
    if (!rawName) {
      warnings.push(`Row ${rowNum}: missing guest name, row skipped`);
      continue;
    }

    let baseName = rawName;
    let extraCount = 0;
    const plusMatch = rawName.match(/^(.*?)\s*\+\s*(\d+)\s*$/);
    if (plusMatch) {
      const prefix = (plusMatch[1] ?? '').trim();
      const parsedCount = Number.parseInt(plusMatch[2] ?? '0', 10);
      if (!prefix) {
        warnings.push(`Row ${rowNum}: malformed shorthand "${rawName}", missing primary name`);
        continue;
      }
      baseName = prefix;
      if (parsedCount > 25) {
        warnings.push(`Row ${rowNum}: "+${parsedCount}" capped at 25 companions`);
        extraCount = 25;
      } else {
        extraCount = parsedCount;
      }
    }

    const rawFamily = getCell(row, familyIdx);
    const familyId = rawFamily
      ? rawFamily.startsWith('fam-')
        ? rawFamily
        : slugifyFamily(rawFamily)
      : slugifyFamily(baseName.replace(/\s+(ji|family)$/i, ''));

    const side = parseSideValue(getCell(row, sideIdx), rowNum, warnings);
    const tags = parseTagsValue(getCell(row, tagsIdx));
    const ageGroup = parseAgeGroupValue(getCell(row, ageIdx), tags, rowNum, warnings);

    if (ageGroup === 'elder' && !tags.includes('elderly')) tags.push('elderly');
    if (ageGroup === 'infant' && !tags.includes('infant')) tags.push('infant');
    if (ageGroup === 'child' && !tags.includes('kid')) tags.push('kid');

    const aliases = parseAliasesValue(getCell(row, aliasesIdx));
    const isLocked = parseBooleanValue(getCell(row, lockedIdx), rowNum, warnings);
    const lockedTableId = getCell(row, lockedTableIdx)?.trim() || undefined;

    const primaryGuest: Guest = {
      id: `csv-guest-${String(guestSeq++).padStart(3, '0')}`,
      name: baseName,
      ...(aliases ? { aliases } : {}),
      familyId,
      side,
      tags,
      ageGroup,
      isLocked,
      ...(isLocked && lockedTableId ? { lockedTableId } : {}),
    };
    guests.push(primaryGuest);

    // Dietary preferences propagate to expanded "+ N" family companions
    const companionTags: GuestTag[] = tags.filter((t) => t === 'pure_veg' || t === 'jain');
    for (let c = 1; c <= extraCount; c++) {
      guests.push({
        id: `csv-guest-${String(guestSeq++).padStart(3, '0')}`,
        name: `${baseName} (Guest ${c + 1})`,
        familyId,
        side,
        tags: [...companionTags],
        ageGroup: 'adult',
        isLocked,
        ...(isLocked && lockedTableId ? { lockedTableId } : {}),
      });
      expandedCount += 1;
    }
  }

  return { guests, warnings, expandedCount };
}

function escapeCsvField(value: string | number): string {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Exports a table-wise CSV report suitable for wedding caterers and floor managers.
 */
export function exportCatererCsv(state: EventState): string {
  const headers = [
    'Table Label',
    'Zone',
    'Warmth',
    'Guest Name',
    'Family',
    'Side',
    'Age Group',
    'Dietary/Accessibility Tags',
    'Lock Status',
  ];

  const lines: string[] = [headers.map(escapeCsvField).join(',')];
  const assignments = state.currentPlan.assignments;

  const guestsByTable = new Map<string, Guest[]>();
  const unseatedGuests: Guest[] = [];

  for (const guest of state.guests) {
    const tableId = assignments[guest.id];
    if (tableId) {
      const list = guestsByTable.get(tableId);
      if (list) {
        list.push(guest);
      } else {
        guestsByTable.set(tableId, [guest]);
      }
    } else {
      unseatedGuests.push(guest);
    }
  }

  const sortedTables = [...state.tables].sort((a, b) => a.label.localeCompare(b.label));
  for (const table of sortedTables) {
    const seated = guestsByTable.get(table.id) ?? [];
    seated.sort((a, b) => a.name.localeCompare(b.name));

    for (const guest of seated) {
      const lockStatus =
        table.isFrozen && guest.isLocked
          ? 'Table Frozen + Guest Locked'
          : table.isFrozen
            ? 'Table Frozen'
            : guest.isLocked
              ? 'Guest Locked'
              : 'Unlocked';

      lines.push(
        [
          table.label,
          table.zone,
          table.warmthScore,
          guest.name,
          guest.familyId,
          guest.side,
          guest.ageGroup,
          guest.tags.join('; '),
          lockStatus,
        ]
          .map(escapeCsvField)
          .join(','),
      );
    }
  }

  for (const guest of unseatedGuests.sort((a, b) => a.name.localeCompare(b.name))) {
    lines.push(
      [
        'UNSEATED',
        'Unseated',
        '',
        guest.name,
        guest.familyId,
        guest.side,
        guest.ageGroup,
        guest.tags.join('; '),
        guest.isLocked ? 'Guest Locked' : 'Unlocked',
      ]
        .map(escapeCsvField)
        .join(','),
    );
  }

  return lines.join('\r\n');
}
