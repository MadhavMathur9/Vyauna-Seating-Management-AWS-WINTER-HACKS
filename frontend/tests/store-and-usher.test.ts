import { beforeEach, describe, expect, it } from 'vitest';
import { recomputeVenueThermals, tableDistance } from '@shaadi/core-solver';
import { useVenueStore } from '../src/state/useVenueStore.js';

describe('useVenueStore state integrity, emergency rescue, late RSVP & usher check-in', () => {
  beforeEach(() => {
    useVenueStore.getState().resetDemo();
  });

  it('produces strictly monotonic unique version numbers after restoreVersion(1) + runSolve', async () => {
    const store = useVenueStore.getState();
    expect(store.event.activeVersion).toBe(1);

    await store.runSolve('v2 Repair', 'incremental_repair');
    expect(useVenueStore.getState().event.activeVersion).toBe(2);

    useVenueStore.getState().restoreVersion(1);
    expect(useVenueStore.getState().event.activeVersion).toBe(1);

    await useVenueStore.getState().runSolve('v3 After Restore', 'incremental_repair');

    const { event, planHistory } = useVenueStore.getState();
    const versions = planHistory.map((p) => p.version);
    expect(event.activeVersion).toBe(3);
    expect(versions).toEqual([1, 2, 3]);
    expect(new Set(versions).size).toBe(versions.length);
    for (let i = 1; i < versions.length; i++) {
      expect(versions[i]!).toBeGreaterThan(versions[i - 1]!);
    }
  });

  it('simulateHeaterOutage chills elders and heater_emergency + runSolve rescues them to 100% warm with 0 hard violations', async () => {
    useVenueStore.getState().simulateHeaterOutage();

    const afterOutage = useVenueStore.getState();
    const h1 = afterOutage.event.heaters.find((h) => h.id === 'heater-1');
    const h3 = afterOutage.event.heaters.find((h) => h.id === 'heater-3');
    expect(h1?.isActive).toBe(false);
    expect(h3?.isActive).toBe(false);
    expect(afterOutage.lastHeaterOutage?.heaterId).toBe('heater-1');

    const hasColdElder = afterOutage.event.currentPlan.violations.some(
      (v) => v.code === 'COLD_ELDER',
    );
    expect(hasColdElder).toBe(true);
    expect(afterOutage.event.currentPlan.score.eldersInWarmZone).toBeLessThan(
      afterOutage.event.currentPlan.score.totalElders,
    );

    useVenueStore.getState().applyPreset('heater_emergency');
    await useVenueStore.getState().runSolve('Heater Emergency Repair', 'incremental_repair');

    const rescued = useVenueStore.getState().event.currentPlan;
    expect(rescued.score.hardViolationCount).toBe(0);
    expect(rescued.score.eldersInWarmZone).toBe(rescued.score.totalElders);
    expect(rescued.violations.some((v) => v.code === 'COLD_ELDER')).toBe(false);
  });

  it('simulateLateRsvp achieves >= 96% stability and 0 hard violations', async () => {
    const beforeCount = useVenueStore.getState().event.guests.length;

    await useVenueStore.getState().simulateLateRsvp();

    const after = useVenueStore.getState().event;
    expect(after.guests.length).toBe(beforeCount + 12);
    expect(after.currentPlan.unseatedGuestIds.length).toBe(0);
    expect(after.currentPlan.score.hardViolationCount).toBe(0);
    expect(after.currentPlan.score.stabilityScore).toBeGreaterThanOrEqual(96);
  });

  it('toggleGuestCheckIn toggles check-in state and resetDemo clears it cleanly', () => {
    const guestA = useVenueStore.getState().event.guests[0]!;
    const guestB = useVenueStore.getState().event.guests[1]!;

    expect(useVenueStore.getState().checkedInGuestIds).toEqual([]);

    useVenueStore.getState().toggleGuestCheckIn(guestA.id);
    expect(useVenueStore.getState().checkedInGuestIds).toEqual([guestA.id]);

    useVenueStore.getState().toggleGuestCheckIn(guestB.id);
    expect(useVenueStore.getState().checkedInGuestIds).toEqual([guestA.id, guestB.id]);

    useVenueStore.getState().toggleGuestCheckIn(guestA.id);
    expect(useVenueStore.getState().checkedInGuestIds).toEqual([guestB.id]);

    useVenueStore.getState().resetDemo();
    expect(useVenueStore.getState().checkedInGuestIds).toEqual([]);
  });

  it('keeps heater active counts, thermal scores, and COLD_ELDER calculations strictly synchronized across outages and toggles', () => {
    const initial = useVenueStore.getState().event;
    expect(initial.heaters.filter((h) => h.isActive).length).toBe(6);

    useVenueStore.getState().simulateHeaterOutage();
    useVenueStore.getState().toggleHeater('heater-5');

    const afterOutage = useVenueStore.getState().event;
    expect(afterOutage.heaters.length).toBe(6);
    expect(afterOutage.heaters.filter((h) => h.isActive).length).toBe(3);

    const recomputed = recomputeVenueThermals(
      afterOutage.tables,
      afterOutage.heaters,
      afterOutage.draughtZones,
      afterOutage.djZone,
    );
    expect(afterOutage.tables.map((t) => t.warmthScore)).toEqual(
      recomputed.map((t) => t.warmthScore),
    );

    const tableNearH5 = initial.tables.find((t) => tableDistance(t, initial.heaters[4]!) < 2.2)!;
    const updatedNearH5 = afterOutage.tables.find((t) => t.id === tableNearH5.id)!;
    expect(updatedNearH5.warmthScore).toBeLessThan(tableNearH5.warmthScore);
  });

  it('addHeaterNearColdest restores offline heaters before adding spaced emergency heaters', () => {
    useVenueStore.getState().simulateHeaterOutage();
    expect(useVenueStore.getState().event.heaters.filter((h) => h.isActive).length).toBe(4);

    // First call restores the 2 offline heaters rather than stacking duplicates on top
    useVenueStore.getState().addHeaterNearColdest();
    const afterRestore = useVenueStore.getState().event;
    expect(afterRestore.heaters.length).toBe(6);
    expect(afterRestore.heaters.filter((h) => h.isActive).length).toBe(6);

    // Second call adds spaced emergency heaters when all existing heaters are already active
    useVenueStore.getState().addHeaterNearColdest();
    const afterAdd = useVenueStore.getState().event;
    expect(afterAdd.heaters.length).toBeGreaterThan(6);
    expect(afterAdd.heaters.filter((h) => h.isActive).length).toBe(afterAdd.heaters.length);
    for (let i = 0; i < afterAdd.heaters.length; i++) {
      for (let j = i + 1; j < afterAdd.heaters.length; j++) {
        expect(tableDistance(afterAdd.heaters[i]!, afterAdd.heaters[j]!)).toBeGreaterThanOrEqual(
          1.79,
        );
      }
    }
  });

  it('clears invalid table selections and closes drawers cleanly', () => {
    useVenueStore.getState().selectTable('T-01');
    expect(useVenueStore.getState().selectedTableId).toBe('table-01');

    useVenueStore.getState().selectTable('non-existent-table-999');
    expect(useVenueStore.getState().selectedTableId).toBeNull();
    expect(useVenueStore.getState().highlightedTableId).toBeNull();

    for (const drawer of ['conflicts', 'diff', 'guests', 'print'] as const) {
      useVenueStore.getState().setOpenDrawer(drawer);
      expect(useVenueStore.getState().openDrawer).toBe(drawer);
      useVenueStore.getState().setOpenDrawer('none');
      expect(useVenueStore.getState().openDrawer).toBe('none');
    }
  });

  it('notifies subscribers synchronously on heater, draught, and solver config changes and clears matching outage on restore', () => {
    const notifications: Array<{
      activeHeaters: number;
      southDraught: boolean;
      cutoff: number;
      thermalWeight: number;
    }> = [];

    const unsubscribe = useVenueStore.subscribe((state) => {
      notifications.push({
        activeHeaters: state.event.heaters.filter((h) => h.isActive).length,
        southDraught: state.event.draughtZones.find((d) => d.id === 'dz-south')?.isActive ?? false,
        cutoff: state.event.config.warmZoneThreshold,
        thermalWeight: state.event.config.weights.thermalPriority,
      });
    });

    try {
      useVenueStore.getState().toggleHeater('heater-2');
      expect(useVenueStore.getState().lastHeaterOutage?.heaterId).toBe('heater-2');

      useVenueStore.getState().toggleHeater('heater-2');
      expect(useVenueStore.getState().lastHeaterOutage).toBeNull();

      useVenueStore.getState().simulateHeaterOutage();
      useVenueStore.getState().toggleDraught('dz-south');
      useVenueStore.getState().updateConfig({ warmZoneThreshold: 74 });
      useVenueStore.getState().updateWeights({ thermalPriority: 96 });
      useVenueStore.getState().addHeaterNearColdest();

      expect(notifications.length).toBe(7);
      expect(notifications[0]?.activeHeaters).toBe(5);
      expect(notifications[1]?.activeHeaters).toBe(6);
      expect(notifications[2]?.activeHeaters).toBe(4);
      expect(notifications[3]?.southDraught).toBe(false);
      expect(notifications[4]?.cutoff).toBe(74);
      expect(notifications[5]?.thermalWeight).toBe(96);
      expect(notifications[6]?.activeHeaters).toBe(6);
    } finally {
      unsubscribe();
    }
  });

  it('persists preset, config, and weight edits to localStorage and preserves HMR store singleton identity', () => {
    const globalRecord = globalThis as Record<symbol, unknown>;
    expect(globalRecord[Symbol.for('vyauna.useVenueStore')]).toBe(useVenueStore);

    const backing = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        localStorage: {
          getItem: (k: string) => backing.get(k) ?? null,
          setItem: (k: string, v: string) => backing.set(k, v),
          removeItem: (k: string) => backing.delete(k),
        },
      },
    });

    try {
      useVenueStore.getState().applyPreset('family_unity');
      const raw1 = backing.get('shaadi-seating-live-state-v1');
      expect(raw1).toBeTruthy();
      expect(JSON.parse(raw1!).event.config.preset).toBe('family_unity');

      useVenueStore.getState().updateConfig({ warmZoneThreshold: 77 });
      const raw2 = backing.get('shaadi-seating-live-state-v1');
      expect(JSON.parse(raw2!).event.config.warmZoneThreshold).toBe(77);

      useVenueStore.getState().updateWeights({ churnResistance: 88 });
      const raw3 = backing.get('shaadi-seating-live-state-v1');
      expect(JSON.parse(raw3!).event.config.weights.churnResistance).toBe(88);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          writable: true,
          value: prevWindow,
        });
      }
    }
  });
});
