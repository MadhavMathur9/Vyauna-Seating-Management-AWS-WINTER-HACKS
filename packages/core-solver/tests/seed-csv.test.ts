import { describe, expect, it } from 'vitest';
import { createLateRsvpBatch, createWinterShaadiSeed } from '../src/seed.js';
import { exportCatererCsv, parseMessyGuestCsv } from '../src/csv.js';

describe('seed.ts — Winter Shaadi 400-guest generator', () => {
  it('generates a deterministic 400-guest, 44-table winter shaadi state', () => {
    const a = createWinterShaadiSeed(42);
    const b = createWinterShaadiSeed(42);

    expect(a).toEqual(b);
    expect(a.eventId).toBe('winter-shaadi-2026');
    expect(a.title).toBe('Rohan & Ananya — Winter Lawn Shaadi');
    expect(a.guests).toHaveLength(400);
    expect(a.tables).toHaveLength(44);
    expect(a.heaters).toHaveLength(6);
    expect(a.draughtZones).toHaveLength(1);
    expect(a.currentPlan.version).toBe(0);
    expect(a.currentPlan.assignments).toEqual({});
  });

  it('has ~432 nominal capacity, >= 24 wheelchair slots, and >= 22 warm tables', () => {
    const state = createWinterShaadiSeed(42);
    const totalCapacity = state.tables.reduce((sum, t) => sum + t.capacity, 0);
    const totalWheelchairSlots = state.tables.reduce((sum, t) => sum + t.wheelchairSlots, 0);
    const warmTables = state.tables.filter((t) => t.warmthScore >= 70);

    expect(totalCapacity).toBe(432);
    expect(totalWheelchairSlots).toBeGreaterThanOrEqual(24);
    expect(warmTables.length).toBeGreaterThanOrEqual(22);

    // Check cold draught & DJ noise physics are active
    const southTables = state.tables.filter((t) => t.y >= 15);
    const djTables = state.tables.filter((t) => t.x >= 20 && t.y >= 6 && t.y <= 12);
    expect(southTables.some((t) => t.warmthScore < 70)).toBe(true);
    expect(djTables.some((t) => t.noiseScore >= 60)).toBe(true);

    // Check turning off 2 heaters drops nearby tables below 70 while leaving >= 120 warm seats
    const remainingHeaters = state.heaters.slice(2);
    expect(remainingHeaters.length).toBe(4);
    const recomputedWarmCount = state.tables.filter((t) => {
      let boost = 0;
      for (const h of remainingHeaters) {
        const d = Math.hypot(t.x - h.x, t.y - h.y);
        boost += h.power / (1 + d * d * 0.18);
      }
      let draught = 0;
      for (const dz of state.draughtZones) {
        const d = Math.hypot(t.x - dz.x, t.y - dz.y);
        if (d < dz.radius) draught += dz.intensity * (1 - d / dz.radius);
      }
      const w = Math.max(0, Math.min(100, Math.round(35 + boost - draught)));
      return w >= 70;
    }).length;
    expect(recomputedWarmCount).toBeLessThan(warmTables.length);
    expect(recomputedWarmCount).toBeGreaterThanOrEqual(14);
  });

  it('includes ~60 elders, 12 wheelchairs with caregiver_pair, 12 infants, aliases, and zero transitive cycles', () => {
    const state = createWinterShaadiSeed(42);
    const elders = state.guests.filter((g) => g.ageGroup === 'elder');
    const wheelchairs = state.guests.filter((g) => g.tags.includes('wheelchair'));
    const infants = state.guests.filter((g) => g.ageGroup === 'infant');

    expect(elders.length).toBeGreaterThanOrEqual(55);
    expect(elders.length).toBeLessThanOrEqual(65);
    expect(wheelchairs.length).toBe(12);
    expect(infants.length).toBe(12);

    // Verify every wheelchair has a caregiver_pair
    const caregiverPairs = state.constraints.filter((c) => c.type === 'caregiver_pair');
    expect(caregiverPairs.length).toBe(12);

    // Verify memorable aliases and >= 3 distinct "Sharma" + "Uncle" guests
    const allAliases = state.guests.flatMap((g) => g.aliases ?? []);
    expect(allAliases).toContain('Dadi');
    expect(allAliases).toContain('Kamla Nani');
    expect(allAliases).toContain('Nana Ji');
    expect(allAliases).toContain('Tauji');

    const sharmaUncles = state.guests.filter((g) => {
      const text = `${g.name} ${(g.aliases ?? []).join(' ')}`.toLowerCase();
      return text.includes('sharma') && text.includes('uncle');
    });
    expect(sharmaUncles.length).toBeGreaterThanOrEqual(3);

    // Verify zero transitive cycles across familyId + must_sit_together + caregiver_pair vs keep_apart
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let cur = x;
      while ((parent.get(cur) ?? cur) !== cur) {
        cur = parent.get(cur) ?? cur;
      }
      return cur;
    };
    const union = (a: string, b: string): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };

    const byFamily = new Map<string, string[]>();
    for (const g of state.guests) {
      const list = byFamily.get(g.familyId) ?? [];
      list.push(g.id);
      byFamily.set(g.familyId, list);
    }
    for (const ids of byFamily.values()) {
      for (let i = 1; i < ids.length; i++) {
        union(ids[0]!, ids[i]!);
      }
    }
    for (const c of state.constraints) {
      if (c.type === 'must_sit_together' || c.type === 'caregiver_pair') {
        union(c.guestAId, c.guestBId);
      }
    }
    for (const c of state.constraints) {
      if (c.type === 'keep_apart') {
        expect(find(c.guestAId)).not.toBe(find(c.guestBId));
      }
    }
  });

  it('createLateRsvpBatch generates a 12-person Sharma extended family with 2 elders, 1 wheelchair + caregiver, and 1 keep_apart', () => {
    const seed = createWinterShaadiSeed(42);
    const { newGuests, newConstraints } = createLateRsvpBatch(seed.guests);

    expect(newGuests).toHaveLength(12);
    expect(newGuests.every((g) => g.familyId === 'fam-sharma-late-rsvp')).toBe(true);
    expect(newGuests.filter((g) => g.ageGroup === 'elder' && g.tags.includes('elderly'))).toHaveLength(2);
    expect(newGuests.filter((g) => g.tags.includes('wheelchair'))).toHaveLength(1);
    expect(newConstraints.some((c) => c.type === 'caregiver_pair')).toBe(true);
    expect(newConstraints.some((c) => c.type === 'keep_apart')).toBe(true);

    const existingIds = new Set(seed.guests.map((g) => g.id));
    expect(newGuests.every((g) => !existingIds.has(g.id))).toBe(true);
  });

  it('createLateRsvpBatch is 100% deterministic on identical inputs and produces unique IDs across 2 consecutive calls', () => {
    const seed = createWinterShaadiSeed(42);
    const first = createLateRsvpBatch(seed.guests);
    const repeatFirst = createLateRsvpBatch(seed.guests);

    expect(first).toEqual(repeatFirst);
    expect(first.newConstraints.map((c) => c.id)).toEqual([
      'const-late-cg-1',
      'const-late-keep-apart-1',
    ]);

    const second = createLateRsvpBatch([...seed.guests, ...first.newGuests]);
    expect(second.newGuests).toHaveLength(12);
    expect(
      second.newGuests.every((g) => g.familyId === 'fam-sharma-late-rsvp-2'),
    ).toBe(true);
    expect(second.newConstraints.map((c) => c.id)).toEqual([
      'const-late-cg-2',
      'const-late-keep-apart-2',
    ]);

    const allGuestIds = [
      ...seed.guests.map((g) => g.id),
      ...first.newGuests.map((g) => g.id),
      ...second.newGuests.map((g) => g.id),
    ];
    expect(new Set(allGuestIds).size).toBe(seed.guests.length + 24);

    const allConstraintIds = [
      ...seed.constraints.map((c) => c.id),
      ...first.newConstraints.map((c) => c.id),
      ...second.newConstraints.map((c) => c.id),
    ];
    expect(new Set(allConstraintIds).size).toBe(seed.constraints.length + 4);
  });
});

describe('csv.ts — Messy CSV import & Caterer export', () => {
  it('parses BOM, CRLF, quoted fields, shorthand "+ N" expansion, mixed booleans, and malformed rows', () => {
    const messyCsv =
      '\uFEFFname,family,side,ageGroup,tags,aliases,isLocked\r\n' +
      '"Sharma ji + 3",Sharma Delhi,groom,adult,"pure_veg, vip","Sharma Uncle; Pandit Ji",yes\r\n' +
      'Verma Family +2,Verma,bride,elder,elderly;pure_veg,Dadi,1\r\n' +
      ',MissingName,mutual,adult,, ,no\r\n' +
      'Ramesh Agrawal,Agrawal,mutual,adult,"jain, wheelchair",Agrawal Ji,maybe\r\n';

    const result = parseMessyGuestCsv(messyCsv);
    // 1+3 (4) + 1+2 (3) + 0 (skipped) + 1 (1) = 8 guests
    expect(result.guests).toHaveLength(8);
    expect(result.expandedCount).toBe(5);
    expect(result.warnings.length).toBeGreaterThanOrEqual(2);

    const primarySharma = result.guests[0]!;
    expect(primarySharma.name).toBe('Sharma ji');
    expect(primarySharma.familyId).toBe('fam-sharma-delhi');
    expect(primarySharma.isLocked).toBe(true);
    expect(primarySharma.tags).toContain('pure_veg');
    expect(primarySharma.tags).toContain('vip');
    expect(primarySharma.aliases).toEqual(['Sharma Uncle', 'Pandit Ji']);

    // Companions share familyId and side
    const companions = result.guests.slice(1, 4);
    expect(companions.every((g) => g.familyId === 'fam-sharma-delhi' && g.side === 'groom')).toBe(true);

    const vermaPrimary = result.guests[4]!;
    expect(vermaPrimary.ageGroup).toBe('elder');
    expect(vermaPrimary.tags).toContain('elderly');
    expect(vermaPrimary.isLocked).toBe(true);

    const ramesh = result.guests[7]!;
    expect(ramesh.tags).toContain('jain');
    expect(ramesh.tags).toContain('wheelchair');
    expect(ramesh.isLocked).toBe(false);
  });

  it('exports table-wise caterer CSV with required columns and RFC-4180 quoting', () => {
    const state = createWinterShaadiSeed(42);
    const g1 = state.guests[0]!;
    const g2 = state.guests[1]!;
    g1.isLocked = true;
    const t1 = state.tables[0]!;
    t1.isFrozen = true;
    state.currentPlan.assignments = {
      [g1.id]: t1.id,
      [g2.id]: state.tables[1]!.id,
    };

    const csv = exportCatererCsv(state);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      'Table Label,Zone,Warmth,Guest Name,Family,Side,Age Group,Dietary/Accessibility Tags,Lock Status',
    );
    expect(lines[1]).toContain(`${t1.label},${t1.zone},${t1.warmthScore}`);
    expect(lines[1]).toContain('Table Frozen + Guest Locked');
    expect(lines.length).toBe(state.guests.length + 1);
  });
});
