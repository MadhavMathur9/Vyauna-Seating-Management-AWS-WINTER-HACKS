import { describe, expect, it } from 'vitest';
import type { Heater, Table } from '@shaadi/core-solver';
import {
  fitViewportToCanvas,
  hitTestHeater,
  hitTestHeater2D,
  hitTestHeaterIso,
  hitTestTable,
  hitTestTable2D,
  hitTestTableIso,
  toBlueprint2D,
  toCartesian,
  toGridFrom2D,
  toIso,
  toIso3D,
  zoomViewportAt,
  type CanvasViewport,
} from '../src/canvas/isoMath.js';

function makeTable(id: string, x: number, y: number): Table {
  return {
    id,
    label: id.toUpperCase(),
    x,
    y,
    capacity: 10,
    wheelchairSlots: 2,
    isFrozen: false,
    warmthScore: 75,
    noiseScore: 10,
    zone: 'Center Aisle',
  };
}

function makeHeater(id: string, x: number, y: number): Heater {
  return {
    id,
    label: id.toUpperCase(),
    x,
    y,
    power: 100,
    isActive: true,
  };
}

describe('isoMath 2:1 projection & hit-testing', () => {
  const sampleViewports: CanvasViewport[] = [
    { width: 1200, height: 800, panX: 520, panY: 110, zoom: 1.0, tileWidth: 44, tileHeight: 22 },
    { width: 900, height: 650, panX: 380, panY: 75, zoom: 1.65, tileWidth: 44, tileHeight: 22 },
    { width: 1440, height: 900, panX: 640, panY: 140, zoom: 0.62, tileWidth: 48, tileHeight: 24 },
  ];

  it('round-trips toIso <-> toCartesian with sub-1e-9 accuracy across grid and zoom levels', () => {
    const gridPoints = [
      { x: 0, y: 0 },
      { x: 12, y: 9 },
      { x: 24, y: 18 },
      { x: 2.2, y: 15.6 },
      { x: 21.2, y: 3.8 },
      { x: 10.25, y: 11.75 },
    ];

    for (const vp of sampleViewports) {
      for (const pt of gridPoints) {
        const screen = toIso(pt.x, pt.y, vp);
        const restored = toCartesian(screen.x, screen.y, vp);
        expect(restored.x).toBeCloseTo(pt.x, 9);
        expect(restored.y).toBeCloseTo(pt.y, 9);
      }
    }
  });

  it('enforces exact 2:1 isometric aspect ratio on unit grid steps', () => {
    const vp = sampleViewports[0]!;
    const origin = toIso(0, 0, vp);
    const stepX = toIso(1, 0, vp);
    const stepY = toIso(0, 1, vp);

    const dx = stepX.x - origin.x;
    const dy = stepX.y - origin.y;
    expect(dx).toBeCloseTo(22, 9);
    expect(dy).toBeCloseTo(11, 9);
    expect(dx / dy).toBeCloseTo(2, 9);

    expect(stepY.x - origin.x).toBeCloseTo(-22, 9);
    expect(stepY.y - origin.y).toBeCloseTo(11, 9);
  });

  it('round-trips toBlueprint2D <-> toGridFrom2D accurately', () => {
    const vp = fitViewportToCanvas(1280, 820, '2d');
    const pts = [
      { x: 0, y: 0 },
      { x: 12, y: 9 },
      { x: 21.2, y: 14.0 },
    ];
    for (const pt of pts) {
      const s = toBlueprint2D(pt.x, pt.y, vp);
      const back = toGridFrom2D(s.x, s.y, vp);
      expect(back.x).toBeCloseTo(pt.x, 9);
      expect(back.y).toBeCloseTo(pt.y, 9);
    }
  });

  it('preserves anchor grid point under cursor during zoomViewportAt', () => {
    for (const mode of ['2.5d', '2d'] as const) {
      const vp = fitViewportToCanvas(1200, 800, mode);
      const cursor = { x: 710, y: 430 };
      const beforeGrid =
        mode === '2.5d'
          ? toCartesian(cursor.x, cursor.y, vp)
          : toGridFrom2D(cursor.x, cursor.y, vp);

      const zoomed = zoomViewportAt(vp, vp.zoom * 1.45, cursor.x, cursor.y, mode);
      const afterGrid =
        mode === '2.5d'
          ? toCartesian(cursor.x, cursor.y, zoomed)
          : toGridFrom2D(cursor.x, cursor.y, zoomed);

      expect(afterGrid.x).toBeCloseTo(beforeGrid.x, 8);
      expect(afterGrid.y).toBeCloseTo(beforeGrid.y, 8);
    }
  });

  it('hit-tests tables accurately in both 2.5D iso and 2D blueprint modes', () => {
    const tables = [
      makeTable('t-back', 8, 8),
      makeTable('t-front', 8.9, 8.9),
      makeTable('t-east', 18, 6),
    ];

    // 2.5D Iso hit-testing (clicking tabletop center & front-most overlap priority)
    const vpIso = fitViewportToCanvas(1200, 800, '2.5d');
    const eastTop = toIso3D(18, 6, 0.42, vpIso);
    expect(hitTestTableIso(eastTop.x, eastTop.y, tables, vpIso)?.id).toBe('t-east');
    expect(hitTestTable(eastTop.x, eastTop.y, tables, vpIso, '2.5d')?.id).toBe('t-east');

    const frontTop = toIso3D(8.9, 8.9, 0.42, vpIso);
    expect(hitTestTableIso(frontTop.x, frontTop.y, tables, vpIso)?.id).toBe('t-front');

    const emptyIso = toIso(0.2, 0.2, vpIso);
    expect(hitTestTableIso(emptyIso.x, emptyIso.y, tables, vpIso)).toBeNull();

    // 2D Blueprint hit-testing
    const vp2d = fitViewportToCanvas(1200, 800, '2d');
    const east2d = toBlueprint2D(18.3, 6.2, vp2d);
    expect(hitTestTable2D(east2d.x, east2d.y, tables, vp2d)?.id).toBe('t-east');
    expect(hitTestTable(east2d.x, east2d.y, tables, vp2d, '2d')?.id).toBe('t-east');

    const empty2d = toBlueprint2D(0.5, 0.5, vp2d);
    expect(hitTestTable2D(empty2d.x, empty2d.y, tables, vp2d)).toBeNull();
  });

  it('hit-tests heaters accurately on dome/base in 2.5D and circle in 2D', () => {
    const heaters = [
      makeHeater('heater-1', 4.0, 4.8),
      makeHeater('heater-2', 15.5, 4.8),
    ];

    const vpIso = fitViewportToCanvas(1200, 800, '2.5d');
    const domePt = toIso3D(4.0, 4.8, 1.35, vpIso);
    const basePt = toIso(15.5, 4.8, vpIso);
    expect(hitTestHeaterIso(domePt.x, domePt.y, heaters, vpIso)?.id).toBe('heater-1');
    expect(hitTestHeater(basePt.x, basePt.y, heaters, vpIso, '2.5d')?.id).toBe('heater-2');
    expect(hitTestHeaterIso(10, 10, heaters, vpIso)).toBeNull();

    const vp2d = fitViewportToCanvas(1200, 800, '2d');
    const h2d = toBlueprint2D(15.6, 4.7, vp2d);
    expect(hitTestHeater2D(h2d.x, h2d.y, heaters, vp2d)?.id).toBe('heater-2');
    expect(hitTestHeater(h2d.x, h2d.y, heaters, vp2d, '2d')?.id).toBe('heater-2');
  });
});
