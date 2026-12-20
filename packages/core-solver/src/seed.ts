import { recomputeVenueThermals } from './thermal.js';
import {
  DEFAULT_SOLVER_CONFIG,
  type Constraint,
  type DjZone,
  type DraughtZone,
  type EventState,
  type Guest,
  type GuestTag,
  type Heater,
  type Table,
  type WeddingSide,
} from './types.js';

/**
 * Deterministic Mulberry32 PRNG. Never uses Math.random().
 */
function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function formatTableLabel(index: number): string {
  return `T-${String(index).padStart(2, '0')}`;
}

function classifyZone(x: number, y: number): string {
  if (y <= 6.5) return 'North Mandap';
  if (x >= 18.5) return 'East DJ Zone';
  if (y >= 13.0) return 'South Lawn';
  if (x >= 9.5 && x <= 14.5) return 'Center Aisle';
  return x < 12 ? 'West Lawn' : 'East Lawn';
}

function buildVenueTables(
  heaters: Heater[],
  draughtZones: DraughtZone[],
  djZone: DjZone,
): Table[] {
  const coords: Array<{ x: number; y: number; capacity: number; wheelchairSlots: number }> = [];

  // West Lawn: 4 columns x 6 rows = 24 tables (center cobblestone aisle at x = 11..13)
  const westXs = [2.2, 5.0, 7.8, 10.2];
  const westYs = [3.8, 6.2, 8.6, 11.0, 13.4, 15.6];
  for (const y of westYs) {
    for (const x of westXs) {
      const isAisle = x >= 10.0;
      const isSouthCorner = y >= 15.5 && x <= 5.5;
      coords.push({
        x,
        y,
        capacity: isSouthCorner ? 8 : 10,
        wheelchairSlots: isAisle ? 2 : x === 7.8 && (y === 3.8 || y === 13.4) ? 1 : 0,
      });
    }
  }

  // East Lawn: 4 columns x 5 rows = 20 tables (total 44 tables)
  const eastXs = [13.8, 16.4, 19.0, 21.2];
  const eastYs = [3.8, 6.2, 8.8, 11.4, 14.0];
  for (const y of eastYs) {
    for (const x of eastXs) {
      const isAisle = x <= 14.0;
      const isDjEdge = x >= 21.0 && (y === 6.2 || y === 11.4);
      coords.push({
        x,
        y,
        capacity: isDjEdge ? 8 : 10,
        wheelchairSlots: isAisle ? 2 : x === 16.4 && (y === 3.8 || y === 14.0) ? 2 : 0,
      });
    }
  }

  const rawTables: Table[] = coords.map((spec, idx) => {
    const num = idx + 1;
    return {
      id: `table-${String(num).padStart(2, '0')}`,
      label: formatTableLabel(num),
      x: spec.x,
      y: spec.y,
      capacity: spec.capacity,
      wheelchairSlots: spec.wheelchairSlots,
      isFrozen: false,
      isDisabled: false,
      warmthScore: 50,
      noiseScore: 0,
      zone: classifyZone(spec.x, spec.y),
    };
  });

  return recomputeVenueThermals(rawTables, heaters, draughtZones, djZone);
}

interface FamilySpec {
  familyId: string;
  surname: string;
  side: WeddingSide;
  size: number;
  elders: number;
  wheelchairs: number;
  infants: number;
  children: number;
  pureVeg: boolean;
  jain: boolean;
  vip: boolean;
}

const GIVEN_NAMES_MALE = [
  'Aarav', 'Vivaan', 'Aditya', 'Vihaan', 'Arjun', 'Reyansh', 'Kabir', 'Rohan',
  'Siddharth', 'Karan', 'Vikram', 'Rahul', 'Nikhil', 'Pranav', 'Manish', 'Deepak',
  'Sandeep', 'Gaurav', 'Ankit', 'Harsh', 'Dev', 'Yash', 'Tushar', 'Varun',
];

const GIVEN_NAMES_FEMALE = [
  'Ananya', 'Diya', 'Myra', 'Ira', 'Kavya', 'Aadhya', 'Saanvi', 'Meera',
  'Priya', 'Neha', 'Pooja', 'Ritika', 'Shreya', 'Sneha', 'Swati', 'Nandini',
  'Roshni', 'Tanvi', 'Bhavna', 'Pallavi', 'Komal', 'Aarti', 'Rashmi', 'Simran',
];

const ELDER_NAMES_MALE = [
  'Harish', 'Mohan', 'Omprakash', 'Brijmohan', 'Kailash', 'Jagdish', 'Devendra',
  'Surendra', 'Narayan', 'Gopal', 'Satish', 'Prem', 'Trilok', 'Balwant',
];

const ELDER_NAMES_FEMALE = [
  'Shanta', 'Savitri', 'Vimla', 'Pushpa', 'Usha', 'Sudha', 'Saroj',
  'Kanta', 'Lakshmi', 'Geeta', 'Indira', 'Chandra', 'Madhu', 'Nirmala',
];

const SURNAMES = [
  'Kapoor', 'Malhotra', 'Khanna', 'Bhatia', 'Sethi', 'Mehra', 'Chopra',
  'Bansal', 'Mittal', 'Garg', 'Singhal', 'Tandon', 'Saxena', 'Srivastava',
  'Joshi', 'Kulkarni', 'Chauhan', 'Rathore', 'Arora', 'Gill', 'Bedi',
  'Tiwari', 'Pandey', 'Dubey', 'Nair', 'Menon', 'Iyer', 'Deshmukh',
  'Patel', 'Shah', 'Kothari', 'Goel', 'Ahuja', 'Dhawan', 'Oberoi',
  'Bajaj', 'Trehan', 'Sahni', 'Bakshi', 'Grover',
];

function buildFamilySpecs(rng: () => number): FamilySpec[] {
  const specs: FamilySpec[] = [
    // Key named families (63 guests) with memorable aliases & homonyms
    { familyId: 'fam-groom-kapoor', surname: 'Kapoor', side: 'groom', size: 8, elders: 2, wheelchairs: 1, infants: 1, children: 1, pureVeg: false, jain: false, vip: true },
    { familyId: 'fam-bride-mehra', surname: 'Mehra', side: 'bride', size: 8, elders: 2, wheelchairs: 1, infants: 1, children: 1, pureVeg: true, jain: false, vip: true },
    { familyId: 'fam-sharma-delhi', surname: 'Sharma', side: 'groom', size: 6, elders: 2, wheelchairs: 1, infants: 0, children: 1, pureVeg: true, jain: false, vip: false },
    { familyId: 'fam-sharma-jaipur', surname: 'Sharma', side: 'bride', size: 6, elders: 1, wheelchairs: 0, infants: 1, children: 1, pureVeg: false, jain: false, vip: false },
    { familyId: 'fam-sharma-noida', surname: 'Sharma', side: 'mutual', size: 5, elders: 1, wheelchairs: 0, infants: 0, children: 1, pureVeg: true, jain: false, vip: false },
    { familyId: 'fam-verma-lucknow', surname: 'Verma', side: 'bride', size: 6, elders: 2, wheelchairs: 1, infants: 0, children: 1, pureVeg: false, jain: false, vip: false },
    { familyId: 'fam-agrawal-indore', surname: 'Agrawal', side: 'mutual', size: 6, elders: 1, wheelchairs: 0, infants: 1, children: 1, pureVeg: true, jain: true, vip: false },
    { familyId: 'fam-jain-udaipur', surname: 'Jain', side: 'bride', size: 6, elders: 2, wheelchairs: 1, infants: 0, children: 1, pureVeg: true, jain: true, vip: true },
    { familyId: 'fam-gupta-kanpur', surname: 'Gupta', side: 'groom', size: 6, elders: 2, wheelchairs: 1, infants: 0, children: 1, pureVeg: true, jain: false, vip: false },
    { familyId: 'fam-singhania', surname: 'Singhania', side: 'groom', size: 6, elders: 1, wheelchairs: 0, infants: 1, children: 0, pureVeg: false, jain: false, vip: true },
  ];

  // Current count: 63 guests, 16 elders, 6 wheelchairs, 5 infants.
  // Target: 400 guests, ~60 elders, 12 wheelchairs, 12 infants.
  // Remaining: 337 guests across 58 more families (avg ~5.8 guests/family).
  let totalGuests = specs.reduce((s, f) => s + f.size, 0);
  let totalElders = specs.reduce((s, f) => s + f.elders, 0);
  let totalWheelchairs = specs.reduce((s, f) => s + f.wheelchairs, 0);
  let totalInfants = specs.reduce((s, f) => s + f.infants, 0);

  const sides: WeddingSide[] = ['bride', 'groom', 'mutual'];
  let famIdx = 0;

  while (totalGuests < 400) {
    const remaining = 400 - totalGuests;
    const rawSize = remaining <= 8 ? remaining : 3 + Math.floor(rng() * 6); // 3..8
    const size = remaining - rawSize === 1 ? rawSize - 1 : Math.min(rawSize, remaining);
    const surname = SURNAMES[famIdx % SURNAMES.length] ?? 'Malhotra';
    const side = sides[famIdx % 3] ?? 'mutual';

    const eldersNeeded = 60 - totalElders;
    const elders = eldersNeeded > 0 ? Math.min(eldersNeeded, size >= 5 ? 2 : 1) : 0;

    const wcNeeded = 12 - totalWheelchairs;
    const wheelchairs = wcNeeded > 0 && size >= 3 && famIdx % 6 === 0 ? 1 : 0;

    const infantNeeded = 12 - totalInfants;
    const infants =
      infantNeeded > 0 && size - elders - wheelchairs >= 2 && famIdx % 5 === 1 ? 1 : 0;

    const remainingSlots = Math.max(0, size - elders - wheelchairs - infants - 1);
    const children = remainingSlots > 0 && rng() < 0.45 ? 1 : 0;

    const jain = famIdx % 11 === 0;
    const pureVeg = jain || famIdx % 3 === 0;
    const vip = famIdx % 10 === 0;

    specs.push({
      familyId: `fam-${String(famIdx + 11).padStart(2, '0')}-${surname.toLowerCase()}`,
      surname,
      side,
      size,
      elders,
      wheelchairs,
      infants,
      children,
      pureVeg,
      jain,
      vip,
    });

    totalGuests += size;
    totalElders += elders;
    totalWheelchairs += wheelchairs;
    totalInfants += infants;
    famIdx += 1;
  }

  // Top up wheelchairs or infants if modulus missed exact count
  for (let i = specs.length - 1; i >= 10 && totalWheelchairs < 12; i--) {
    const spec = specs[i];
    if (spec && spec.wheelchairs === 0 && spec.size >= 3) {
      spec.wheelchairs = 1;
      totalWheelchairs += 1;
    }
  }
  for (let i = specs.length - 1; i >= 10 && totalInfants < 12; i--) {
    const spec = specs[i];
    if (spec && spec.infants === 0 && spec.size - spec.elders - spec.wheelchairs >= 2) {
      spec.infants = 1;
      totalInfants += 1;
    }
  }

  return specs;
}

/**
 * Generates the deterministic 400-guest North Indian winter lawn wedding seed.
 */
export function createWinterShaadiSeed(seed = 42): EventState {
  const rng = createMulberry32(seed);

  const heaters: Heater[] = [
    { id: 'heater-1', label: 'North-West Mandap Heater', x: 4.0, y: 4.8, power: 100, isActive: true },
    { id: 'heater-2', label: 'North-Center Aisle Heater', x: 9.0, y: 4.8, power: 100, isActive: true },
    { id: 'heater-3', label: 'West Lawn Heater', x: 5.0, y: 10.0, power: 100, isActive: true },
    { id: 'heater-4', label: 'Center-West Aisle Heater', x: 9.2, y: 11.2, power: 100, isActive: true },
    { id: 'heater-5', label: 'North-East Mandap Heater', x: 15.5, y: 4.8, power: 100, isActive: true },
    { id: 'heater-6', label: 'Center-East Lawn Heater', x: 15.2, y: 10.0, power: 100, isActive: true },
  ];

  const draughtZones: DraughtZone[] = [
    {
      id: 'dz-south',
      label: 'South Entrance Gate',
      x: 12,
      y: 17.5,
      radius: 6.5,
      intensity: 55,
      isActive: true,
    },
  ];

  const djZone: DjZone = {
    x: 22.5,
    y: 9,
    radius: 7.5,
    intensity: 92,
  };

  const tables = buildVenueTables(heaters, draughtZones, djZone);
  const familySpecs = buildFamilySpecs(rng);

  const guests: Guest[] = [];
  const constraints: Constraint[] = [];
  let guestCounter = 1;
  let constraintCounter = 1;

  const familyMembersMap = new Map<string, Guest[]>();

  for (const spec of familySpecs) {
    const members: Guest[] = [];
    let eldersLeft = spec.elders;
    let wcLeft = spec.wheelchairs;
    let infantsLeft = spec.infants;
    let childrenLeft = spec.children;

    for (let i = 0; i < spec.size; i++) {
      const id = `guest-${String(guestCounter).padStart(3, '0')}`;
      guestCounter += 1;

      const isMale = (i + Math.floor(rng() * 2)) % 2 === 0;
      const tags: GuestTag[] = [];
      let ageGroup: Guest['ageGroup'] = 'adult';

      // Ensure at least one adult remains if a wheelchair needs a caregiver
      const needAdultCaregiver = i === spec.size - 1 && spec.wheelchairs > 0 && members.every((m) => m.ageGroup !== 'adult');

      if (!needAdultCaregiver && wcLeft > 0) {
        wcLeft -= 1;
        tags.push('wheelchair');
        if (eldersLeft > 0) {
          eldersLeft -= 1;
          ageGroup = 'elder';
          tags.push('elderly');
        } else {
          ageGroup = 'adult';
        }
      } else if (!needAdultCaregiver && eldersLeft > 0) {
        eldersLeft -= 1;
        ageGroup = 'elder';
        tags.push('elderly');
      } else if (!needAdultCaregiver && infantsLeft > 0) {
        infantsLeft -= 1;
        ageGroup = 'infant';
        tags.push('infant');
      } else if (!needAdultCaregiver && childrenLeft > 0) {
        childrenLeft -= 1;
        ageGroup = 'child';
        tags.push('kid');
      }

      if (spec.vip && i === 0) tags.push('vip');
      if (spec.pureVeg) tags.push('pure_veg');
      if (spec.jain) tags.push('jain');

      let firstName: string;
      if (ageGroup === 'elder') {
        firstName = isMale
          ? (ELDER_NAMES_MALE[(guestCounter + i) % ELDER_NAMES_MALE.length] ?? 'Harish')
          : (ELDER_NAMES_FEMALE[(guestCounter + i) % ELDER_NAMES_FEMALE.length] ?? 'Shanta');
      } else {
        firstName = isMale
          ? (GIVEN_NAMES_MALE[(guestCounter + i) % GIVEN_NAMES_MALE.length] ?? 'Aarav')
          : (GIVEN_NAMES_FEMALE[(guestCounter + i) % GIVEN_NAMES_FEMALE.length] ?? 'Ananya');
      }

      const guest: Guest = {
        id,
        name: `${firstName} ${spec.surname}`,
        familyId: spec.familyId,
        side: spec.side,
        tags,
        ageGroup,
        isLocked: false,
      };

      members.push(guest);
      guests.push(guest);
    }

    // Bind every wheelchair guest in this family to an adult caregiver in the same family
    const wheelchairGuests = members.filter((m) => m.tags.includes('wheelchair'));
    const adultCaregivers = members.filter(
      (m) => m.ageGroup === 'adult' && !m.tags.includes('wheelchair'),
    );
    for (let w = 0; w < wheelchairGuests.length; w++) {
      const wcGuest = wheelchairGuests[w];
      const caregiver = adultCaregivers[w] ?? adultCaregivers[0] ?? members.find((m) => m.id !== wcGuest?.id);
      if (wcGuest && caregiver) {
        constraints.push({
          id: `const-${String(constraintCounter++).padStart(3, '0')}`,
          type: 'caregiver_pair',
          guestAId: wcGuest.id,
          guestBId: caregiver.id,
          reason: `${wcGuest.name} wheelchair caregiver pairing`,
        });
      }
    }

    familyMembersMap.set(spec.familyId, members);
  }

  // Apply memorable aliases for NL Rule Bar & Usher fuzzy search tests
  const assignMemorableAliases = (
    familyId: string,
    predicate: (g: Guest, idx: number) => boolean,
    nameOverride: string,
    aliases: string[],
  ): void => {
    const members = familyMembersMap.get(familyId);
    if (!members) return;
    const idx = members.findIndex(predicate);
    const target = idx >= 0 ? members[idx] : members[0];
    if (target) {
      target.name = nameOverride;
      target.aliases = aliases;
    }
  };

  assignMemorableAliases(
    'fam-groom-kapoor',
    (g) => g.ageGroup === 'elder',
    'Savitri Kapoor',
    ['Dadi', 'Kapoor Dadi', 'Biji'],
  );
  assignMemorableAliases(
    'fam-groom-kapoor',
    (g) => g.ageGroup === 'elder' && !g.aliases?.length,
    'Harish Kapoor',
    ['Tauji', 'Bade Papa'],
  );
  assignMemorableAliases(
    'fam-bride-mehra',
    (g) => g.ageGroup === 'elder',
    'Kamla Mehra',
    ['Kamla Nani', 'Nani', 'Nani Ji'],
  );
  assignMemorableAliases(
    'fam-bride-mehra',
    (g) => g.ageGroup === 'elder' && !g.aliases?.length,
    'Mohan Mehra',
    ['Nana Ji', 'Nana'],
  );
  // 3 distinct guests with "Sharma" and "Uncle" in name/aliases for homonym disambiguation
  assignMemorableAliases(
    'fam-sharma-delhi',
    (g) => g.ageGroup === 'adult',
    'Rajesh Sharma',
    ['Sharma Uncle', 'Sharma Ji'],
  );
  assignMemorableAliases(
    'fam-sharma-jaipur',
    (g) => g.ageGroup === 'adult',
    'Mahesh Sharma',
    ['Sharma Uncle', 'Jaipur Sharma Uncle'],
  );
  assignMemorableAliases(
    'fam-sharma-noida',
    (g) => g.ageGroup === 'adult',
    'Suresh Sharma',
    ['Sharma Uncle', 'Noida Sharma Ji'],
  );
  assignMemorableAliases(
    'fam-verma-lucknow',
    (g) => g.ageGroup === 'adult',
    'Vikram Verma',
    ['Verma Uncle', 'Verma Ji'],
  );
  assignMemorableAliases(
    'fam-agrawal-indore',
    (g) => g.ageGroup === 'adult',
    'Ramesh Agrawal',
    ['Agrawal Ji', 'Aggarwal Ji', 'Mama Ji'],
  );

  // Add realistic must_sit_together constraints across distinct non-conflicting families
  const friendPairs: Array<[string, string, string]> = [
    ['fam-groom-kapoor', 'fam-singhania', 'College friends from Delhi'],
    ['fam-bride-mehra', 'fam-jain-udaipur', 'Childhood neighbors'],
    ['fam-11-kapoor', 'fam-12-malhotra', 'Golf club buddies'],
    ['fam-13-khanna', 'fam-14-bhatia', 'Work colleagues'],
    ['fam-15-sethi', 'fam-16-mehra', 'Sangeet dance partners'],
  ];

  const connectedPairs = new Set<string>();
  for (const [famA, famB, reason] of friendPairs) {
    const gA = familyMembersMap.get(famA)?.find((g) => g.ageGroup === 'adult' && !g.tags.includes('wheelchair'));
    const gB = familyMembersMap.get(famB)?.find((g) => g.ageGroup === 'adult' && !g.tags.includes('wheelchair'));
    if (gA && gB) {
      constraints.push({
        id: `const-${String(constraintCounter++).padStart(3, '0')}`,
        type: 'must_sit_together',
        guestAId: gA.id,
        guestBId: gB.id,
        reason,
      });
      connectedPairs.add(`${famA}|${famB}`);
      connectedPairs.add(`${famB}|${famA}`);
    }
  }

  // Add realistic keep_apart constraints between completely separate family components
  const feudPairs: Array<[string, string, string]> = [
    ['fam-sharma-delhi', 'fam-verma-lucknow', 'Old property dispute'],
    ['fam-sharma-jaipur', 'fam-gupta-kanpur', 'Business rivalry'],
    ['fam-agrawal-indore', 'fam-sharma-noida', 'Avoid political debates'],
    ['fam-17-chopra', 'fam-18-bansal', 'Unresolved family rift'],
    ['fam-19-mittal', 'fam-20-garg', 'Seating separation requested'],
    ['fam-21-singhal', 'fam-22-tandon', 'Keep separated across aisle'],
    ['fam-23-saxena', 'fam-24-srivastava', 'Avoid awkward ex-colleague overlap'],
    ['fam-25-joshi', 'fam-26-kulkarni', 'Requested separate tables'],
  ];

  for (const [famA, famB, reason] of feudPairs) {
    if (connectedPairs.has(`${famA}|${famB}`)) continue;
    const gA = familyMembersMap.get(famA)?.find((g) => g.ageGroup === 'adult' && !g.tags.includes('wheelchair'));
    const gB = familyMembersMap.get(famB)?.find((g) => g.ageGroup === 'adult' && !g.tags.includes('wheelchair'));
    if (gA && gB) {
      constraints.push({
        id: `const-${String(constraintCounter++).padStart(3, '0')}`,
        type: 'keep_apart',
        guestAId: gA.id,
        guestBId: gB.id,
        minTableDistance: 2.0,
        reason,
      });
    }
  }

  const totalElders = guests.filter((g) => g.tags.includes('elderly') || g.ageGroup === 'elder').length;

  return {
    eventId: 'winter-shaadi-2026',
    title: 'Rohan & Ananya — Winter Lawn Shaadi',
    activeVersion: 0,
    guests,
    tables,
    heaters,
    draughtZones,
    djZone,
    constraints,
    config: {
      ...DEFAULT_SOLVER_CONFIG,
      weights: { ...DEFAULT_SOLVER_CONFIG.weights },
    },
    currentPlan: {
      version: 0,
      timestamp: '2026-12-18T18:00:00.000Z',
      label: 'Initial Unsolved State',
      assignments: {},
      unseatedGuestIds: [],
      score: {
        totalScore: 0,
        thermalScore: 0,
        familyScore: 0,
        acousticScore: 0,
        stabilityScore: 100,
        eldersInWarmZone: 0,
        totalElders,
        hardViolationCount: 0,
        softViolationCount: 0,
      },
      violations: [],
      meta: {
        durationMs: 0,
        iterations: 0,
        workersUsed: 0,
        winningSeed: seed,
      },
    },
  };
}

/**
 * Generates a 12-person Sharma extended family late RSVP batch.
 * Includes 2 elders, 1 wheelchair guest + 1 adult caregiver (caregiver_pair),
 * and 1 keep_apart constraint against an existing non-elder guest.
 */
export function createLateRsvpBatch(existingGuests: Guest[]): {
  newGuests: Guest[];
  newConstraints: Constraint[];
} {
  const existingIds = new Set(existingGuests.map((g) => g.id));
  const batchNum =
    Math.floor(
      existingGuests.filter((g) => g.id.startsWith('guest-late-')).length / 12,
    ) + 1;
  let suffix = existingGuests.length + 1;
  const nextId = (prefix: string): string => {
    while (existingIds.has(`${prefix}-${suffix}`)) {
      suffix += 1;
    }
    const id = `${prefix}-${suffix}`;
    existingIds.add(id);
    suffix += 1;
    return id;
  };

  const familyId =
    batchNum === 1
      ? 'fam-sharma-late-rsvp'
      : `fam-sharma-late-rsvp-${batchNum}`;
  const side: WeddingSide = 'groom';

  const roster: Array<{
    name: string;
    aliases?: string[];
    ageGroup: Guest['ageGroup'];
    tags: GuestTag[];
  }> = [
    { name: 'Raghavendra Sharma', aliases: ['Late RSVP Dadaji'], ageGroup: 'elder', tags: ['elderly', 'pure_veg'] },
    { name: 'Kalyani Sharma', aliases: ['Late RSVP Dadiji'], ageGroup: 'elder', tags: ['elderly', 'pure_veg'] },
    { name: 'Prakash Sharma', ageGroup: 'adult', tags: ['wheelchair', 'pure_veg'] },
    { name: 'Sunita Sharma', ageGroup: 'adult', tags: ['pure_veg'] },
    { name: 'Abhishek Sharma', ageGroup: 'adult', tags: ['pure_veg'] },
    { name: 'Ritu Sharma', ageGroup: 'adult', tags: ['pure_veg'] },
    { name: 'Mayank Sharma', ageGroup: 'adult', tags: [] },
    { name: 'Shalini Sharma', ageGroup: 'adult', tags: [] },
    { name: 'Nitin Sharma', ageGroup: 'adult', tags: [] },
    { name: 'Payal Sharma', ageGroup: 'adult', tags: [] },
    { name: 'Aryan Sharma', ageGroup: 'child', tags: ['kid'] },
    { name: 'Kuhu Sharma', ageGroup: 'child', tags: ['kid'] },
  ];

  const newGuests: Guest[] = roster.map((entry) => ({
    id: nextId('guest-late'),
    name: entry.name,
    ...(entry.aliases ? { aliases: entry.aliases } : {}),
    familyId,
    side,
    tags: entry.tags,
    ageGroup: entry.ageGroup,
    isLocked: false,
  }));

  const newConstraints: Constraint[] = [];
  const wcGuest = newGuests[2];
  const caregiver = newGuests[3];
  if (wcGuest && caregiver) {
    newConstraints.push({
      id: `const-late-cg-${batchNum}`,
      type: 'caregiver_pair',
      guestAId: wcGuest.id,
      guestBId: caregiver.id,
      reason: 'Late RSVP wheelchair caregiver pair',
    });
  }

  // Pick a non-elder existing guest (preferring someone outside the Sharma Delhi/Jaipur families without locks)
  const rivalTarget =
    existingGuests.find(
      (g) =>
        g.ageGroup === 'adult' &&
        !g.tags.includes('elderly') &&
        !g.tags.includes('wheelchair') &&
        !g.isLocked &&
        !g.familyId.startsWith('fam-sharma-late-rsvp'),
    ) ?? existingGuests.find((g) => g.ageGroup !== 'elder');

  const lateAdult = newGuests[4];
  if (rivalTarget && lateAdult) {
    newConstraints.push({
      id: `const-late-keep-apart-${batchNum}`,
      type: 'keep_apart',
      guestAId: lateAdult.id,
      guestBId: rivalTarget.id,
      minTableDistance: 2.0,
      reason: 'Late RSVP seating separation',
    });
  }

  return { newGuests, newConstraints };
}
