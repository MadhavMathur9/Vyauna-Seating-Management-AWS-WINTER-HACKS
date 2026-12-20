import type { DjZone, DraughtZone, Guest, Heater, Table } from '@shaadi/core-solver';

export type CanvasViewMode = '2.5d' | '2d';
export type HeatmapOverlayMode = 'off' | 'warmth' | 'draught' | 'noise';
export type SemanticTableCategory =
  | 'disabled'
  | 'frozen'
  | 'accessible'
  | 'elder_vip'
  | 'bride'
  | 'groom_mutual';

export interface ViewportInsets {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface VenueGridBounds {
  width: number;
  height: number;
  aisleMinX: number;
  aisleMaxX: number;
  mandapPos: { x: number; y: number };
  gatePos: { x: number; y: number };
}

export const VENUE_BOUNDS: VenueGridBounds = {
  width: 24,
  height: 18,
  aisleMinX: 11,
  aisleMaxX: 13,
  mandapPos: { x: 12, y: 1.1 },
  gatePos: { x: 12, y: 17.5 },
};

export interface CanvasViewport {
  width: number;
  height: number;
  panX: number;
  panY: number;
  zoom: number;
  /** Base 2:1 isometric tile width in CSS pixels (tileHeight = tileWidth / 2). */
  tileWidth: number;
  /** Base 2:1 isometric tile height in CSS pixels. */
  tileHeight: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export const DEFAULT_TILE_WIDTH = 44;
export const DEFAULT_TILE_HEIGHT = 22;
export const BASE_2D_UNIT = 36;
export const MIN_ZOOM = 0.55;
export const MAX_ZOOM = 2.6;

/**
 * Projects logical grid coordinates (gx, gy) into 2:1 isometric screen coordinates.
 * Exact mathematical inverse of `toCartesian`.
 */
export function toIso(gx: number, gy: number, viewport: CanvasViewport): Point2D {
  const halfW = (viewport.tileWidth * viewport.zoom) / 2;
  const halfH = (viewport.tileHeight * viewport.zoom) / 2;
  return {
    x: viewport.panX + (gx - gy) * halfW,
    y: viewport.panY + (gx + gy) * halfH,
  };
}

/**
 * Projects 3D logical coordinates (gx, gy, gz) into 2:1 isometric screen coordinates
 * with vertical elevation `gz` (in grid units).
 */
export function toIso3D(
  gx: number,
  gy: number,
  gz: number,
  viewport: CanvasViewport,
): Point2D {
  const ground = toIso(gx, gy, viewport);
  const elevScale = viewport.tileHeight * viewport.zoom;
  return {
    x: ground.x,
    y: ground.y - gz * elevScale,
  };
}

/**
 * Exact inverse of `toIso`: maps screen coordinates (sx, sy) back to logical grid (gx, gy).
 */
export function toCartesian(sx: number, sy: number, viewport: CanvasViewport): Point2D {
  const halfW = Math.max(1e-6, (viewport.tileWidth * viewport.zoom) / 2);
  const halfH = Math.max(1e-6, (viewport.tileHeight * viewport.zoom) / 2);
  const dx = (sx - viewport.panX) / halfW;
  const dy = (sy - viewport.panY) / halfH;
  return {
    x: (dx + dy) / 2,
    y: (dy - dx) / 2,
  };
}

/**
 * Projects logical grid coordinates (gx, gy) into 2D top-down blueprint screen coordinates.
 */
export function toBlueprint2D(
  gx: number,
  gy: number,
  viewport: CanvasViewport,
): Point2D {
  const unit = BASE_2D_UNIT * viewport.zoom;
  return {
    x: viewport.panX + gx * unit,
    y: viewport.panY + gy * unit,
  };
}

/**
 * Exact inverse of `toBlueprint2D`: maps 2D blueprint screen coordinates back to grid (gx, gy).
 */
export function toGridFrom2D(
  sx: number,
  sy: number,
  viewport: CanvasViewport,
): Point2D {
  const unit = Math.max(1e-6, BASE_2D_UNIT * viewport.zoom);
  return {
    x: (sx - viewport.panX) / unit,
    y: (sy - viewport.panY) / unit,
  };
}

/**
 * Computes the open viewport rectangle and center accounting for HUD / right-panel insets.
 */
export function computeOpenViewportBounds(
  width: number,
  height: number,
  paddingOrInsets: number | ViewportInsets = 36,
): {
  safeW: number;
  safeH: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  availW: number;
  availH: number;
  centerX: number;
  centerY: number;
} {
  const safeW = Math.max(200, width);
  const safeH = Math.max(200, height);
  const insets: ViewportInsets =
    typeof paddingOrInsets === 'number'
      ? {
          top: paddingOrInsets,
          right: paddingOrInsets,
          bottom: paddingOrInsets,
          left: paddingOrInsets,
        }
      : paddingOrInsets;

  const left = insets.left ?? 28;
  const right = insets.right ?? 28;
  const top = insets.top ?? 28;
  const bottom = insets.bottom ?? 28;
  const availW = Math.max(100, safeW - left - right);
  const availH = Math.max(100, safeH - top - bottom);
  return {
    safeW,
    safeH,
    left,
    right,
    top,
    bottom,
    availW,
    availH,
    centerX: left + availW / 2,
    centerY: top + availH / 2,
  };
}

/**
 * Fits the 24x18 venue grid comfortably inside the open area of a canvas (width x height)
 * respecting right-panel inset and HUD padding.
 */
export function fitViewportToCanvas(
  width: number,
  height: number,
  mode: CanvasViewMode,
  paddingOrInsets: number | ViewportInsets = 36,
): CanvasViewport {
  const bounds = computeOpenViewportBounds(width, height, paddingOrInsets);
  const { safeW, safeH, availW, availH, centerX: openCenterX, centerY: openCenterY } = bounds;

  if (mode === '2.5d') {
    // Grid spans x in [-0.6..24.6], y in [-0.6..18.6] -> ~25.4 x 19.4
    const spanX = VENUE_BOUNDS.width + 1.4;
    const spanY = VENUE_BOUNDS.height + 1.4;
    const halfTileW = DEFAULT_TILE_WIDTH / 2;
    const halfTileH = DEFAULT_TILE_HEIGHT / 2;

    // Total projected width = (spanX + spanY) * halfTileW * zoom
    // Total projected height = (spanX + spanY) * halfTileH * zoom + extra headroom for mandap/arcs
    const baseIsoWidth = (spanX + spanY) * halfTileW;
    const baseIsoHeight = (spanX + spanY) * halfTileH + 44;
    const zoom = clampZoom(Math.min(availW / baseIsoWidth, availH / baseIsoHeight));

    const gridCenterX = VENUE_BOUNDS.width / 2;
    const gridCenterY = VENUE_BOUNDS.height / 2;
    const zHalfW = halfTileW * zoom;
    const zHalfH = halfTileH * zoom;

    const panX = openCenterX - (gridCenterX - gridCenterY) * zHalfW;
    const panY = openCenterY + 10 - (gridCenterX + gridCenterY) * zHalfH;

    return {
      width: safeW,
      height: safeH,
      panX,
      panY,
      zoom,
      tileWidth: DEFAULT_TILE_WIDTH,
      tileHeight: DEFAULT_TILE_HEIGHT,
    };
  }

  // 2D blueprint mode: grid spans x in [-0.4..24.4], y in [-0.4..18.4]
  const spanX = VENUE_BOUNDS.width + 1.2;
  const spanY = VENUE_BOUNDS.height + 1.2;
  const zoom = clampZoom(
    Math.min(availW / (spanX * BASE_2D_UNIT), availH / (spanY * BASE_2D_UNIT)),
  );
  const unit = BASE_2D_UNIT * zoom;
  const panX = openCenterX - (VENUE_BOUNDS.width / 2) * unit;
  const panY = openCenterY - (VENUE_BOUNDS.height / 2) * unit;

  return {
    width: safeW,
    height: safeH,
    panX,
    panY,
    zoom,
    tileWidth: DEFAULT_TILE_WIDTH,
    tileHeight: DEFAULT_TILE_HEIGHT,
  };
}

/**
 * Zooms the viewport around a screen anchor point (sx, sy) while keeping the
 * underlying grid point stationary under the pointer.
 */
export function zoomViewportAt(
  viewport: CanvasViewport,
  nextZoomRaw: number,
  screenX: number,
  screenY: number,
  mode: CanvasViewMode,
): CanvasViewport {
  const nextZoom = clampZoom(nextZoomRaw);
  if (Math.abs(nextZoom - viewport.zoom) < 1e-6) {
    return viewport;
  }

  if (mode === '2.5d') {
    const gridPt = toCartesian(screenX, screenY, viewport);
    const nextViewport: CanvasViewport = { ...viewport, zoom: nextZoom };
    const projected = toIso(gridPt.x, gridPt.y, nextViewport);
    return {
      ...nextViewport,
      panX: nextViewport.panX + (screenX - projected.x),
      panY: nextViewport.panY + (screenY - projected.y),
    };
  }

  const gridPt = toGridFrom2D(screenX, screenY, viewport);
  const nextViewport: CanvasViewport = { ...viewport, zoom: nextZoom };
  const projected = toBlueprint2D(gridPt.x, gridPt.y, nextViewport);
  return {
    ...nextViewport,
    panX: nextViewport.panX + (screenX - projected.x),
    panY: nextViewport.panY + (screenY - projected.y),
  };
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return 1;
  }
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * Tests whether a screen point hits any table in 2.5D isometric mode.
 * Resolves overlapping tables front-to-back using Painter's depth (x + y descending).
 */
export function hitTestTableIso(
  sx: number,
  sy: number,
  tables: Table[],
  viewport: CanvasViewport,
  tableRadiusGrid = 0.92,
): Table | null {
  const sortedFrontFirst = [...tables].sort((a, b) => b.x + b.y - (a.x + a.y));
  const rx = tableRadiusGrid * viewport.tileWidth * 0.52 * viewport.zoom;
  const ry = tableRadiusGrid * viewport.tileHeight * 0.58 * viewport.zoom;
  const safeRx = Math.max(10, rx);
  const safeRy = Math.max(6, ry);

  for (const table of sortedFrontFirst) {
    // Check both elevated tabletop ellipse (gz = 0.42) and base footprint (gz = 0)
    const topCenter = toIso3D(table.x, table.y, 0.42, viewport);
    const baseCenter = toIso(table.x, table.y, viewport);

    const dxTop = (sx - topCenter.x) / safeRx;
    const dyTop = (sy - topCenter.y) / safeRy;
    if (dxTop * dxTop + dyTop * dyTop <= 1.0) {
      return table;
    }

    const dxBase = (sx - baseCenter.x) / safeRx;
    const dyBase = (sy - baseCenter.y) / safeRy;
    if (dxBase * dxBase + dyBase * dyBase <= 1.0) {
      return table;
    }

    // Check cylinder body between top and base
    if (
      Math.abs(sx - topCenter.x) <= safeRx * 0.88 &&
      sy >= topCenter.y &&
      sy <= baseCenter.y
    ) {
      return table;
    }
  }

  return null;
}

/**
 * Tests whether a screen point hits any heater tower in 2.5D isometric mode.
 * Checks dome head, tower column, and base footprint front-to-back.
 */
export function hitTestHeaterIso(
  sx: number,
  sy: number,
  heaters: Heater[],
  viewport: CanvasViewport,
): Heater | null {
  const sortedFrontFirst = [...heaters].sort((a, b) => b.x + b.y - (a.x + a.y));
  const baseRadiusX = Math.max(12, 16 * viewport.zoom);
  const baseRadiusY = Math.max(7, 9 * viewport.zoom);
  const domeRadius = Math.max(13, 17 * viewport.zoom);

  for (const heater of sortedFrontFirst) {
    const base = toIso(heater.x, heater.y, viewport);
    const dome = toIso3D(heater.x, heater.y, 1.35, viewport);

    // Dome head check
    if (Math.hypot(sx - dome.x, sy - dome.y) <= domeRadius) {
      return heater;
    }

    // Vertical tower shaft check
    const halfShaft = Math.max(8, 10 * viewport.zoom);
    if (Math.abs(sx - base.x) <= halfShaft && sy >= dome.y - 4 && sy <= base.y + 4) {
      return heater;
    }

    // Ground pedestal check
    const dx = (sx - base.x) / baseRadiusX;
    const dy = (sy - base.y) / baseRadiusY;
    if (dx * dx + dy * dy <= 1.0) {
      return heater;
    }
  }

  return null;
}

/**
 * Tests whether a screen point hits any table in 2D blueprint mode.
 */
export function hitTestTable2D(
  sx: number,
  sy: number,
  tables: Table[],
  viewport: CanvasViewport,
  tableRadiusGrid = 0.92,
): Table | null {
  const gridPt = toGridFrom2D(sx, sy, viewport);
  let best: Table | null = null;
  let bestDist = tableRadiusGrid;

  for (const table of tables) {
    const dist = Math.hypot(gridPt.x - table.x, gridPt.y - table.y);
    if (dist <= bestDist) {
      bestDist = dist;
      best = table;
    }
  }
  return best;
}

/**
 * Tests whether a screen point hits any heater in 2D blueprint mode.
 */
export function hitTestHeater2D(
  sx: number,
  sy: number,
  heaters: Heater[],
  viewport: CanvasViewport,
  heaterRadiusGrid = 0.65,
): Heater | null {
  const gridPt = toGridFrom2D(sx, sy, viewport);
  let best: Heater | null = null;
  let bestDist = heaterRadiusGrid;

  for (const heater of heaters) {
    const dist = Math.hypot(gridPt.x - heater.x, gridPt.y - heater.y);
    if (dist <= bestDist) {
      bestDist = dist;
      best = heater;
    }
  }
  return best;
}

/**
 * Unified mode-aware table hit-test helper.
 */
export function hitTestTable(
  sx: number,
  sy: number,
  tables: Table[],
  viewport: CanvasViewport,
  mode: CanvasViewMode,
  tableRadiusGrid = 0.92,
): Table | null {
  return mode === '2.5d'
    ? hitTestTableIso(sx, sy, tables, viewport, tableRadiusGrid)
    : hitTestTable2D(sx, sy, tables, viewport, tableRadiusGrid);
}

/**
 * Unified mode-aware heater hit-test helper.
 */
export function hitTestHeater(
  sx: number,
  sy: number,
  heaters: Heater[],
  viewport: CanvasViewport,
): Heater | null;
export function hitTestHeater(
  sx: number,
  sy: number,
  heaters: Heater[],
  viewport: CanvasViewport,
  mode: CanvasViewMode,
): Heater | null;
export function hitTestHeater(
  sx: number,
  sy: number,
  heaters: Heater[],
  viewport: CanvasViewport,
  mode: CanvasViewMode = '2.5d',
): Heater | null {
  return mode === '2.5d'
    ? hitTestHeaterIso(sx, sy, heaters, viewport)
    : hitTestHeater2D(sx, sy, heaters, viewport);
}

/**
 * Shared predicate for elder or infant guests needing warm-zone placement.
 */
export function isElderOrInfantGuest(guest: Guest): boolean {
  return (
    guest.ageGroup === 'elder' ||
    guest.ageGroup === 'infant' ||
    guest.tags.includes('elderly') ||
    guest.tags.includes('infant')
  );
}

/**
 * Deterministic semantic table classification shared by 2.5D diorama and 2D blueprint.
 */
export function classifyTableSemantics(
  table: Table,
  occupants: readonly Guest[],
): SemanticTableCategory {
  if (table.isDisabled) return 'disabled';
  if (table.isFrozen) return 'frozen';
  if (
    table.wheelchairSlots > 0 ||
    occupants.some((g) => g.tags.includes('wheelchair'))
  ) {
    return 'accessible';
  }
  if (occupants.some((g) => isElderOrInfantGuest(g) || g.tags.includes('vip'))) {
    return 'elder_vip';
  }
  let brideCount = 0;
  let groomCount = 0;
  for (const g of occupants) {
    if (g.side === 'bride') brideCount += 1;
    else if (g.side === 'groom') groomCount += 1;
  }
  if (brideCount > groomCount) return 'bride';
  return 'groom_mutual';
}

export interface HeatmapScaleInfo {
  title: string;
  minLabel: string;
  maxLabel: string;
  cutoffLabel?: string;
  maxDraught: number;
}

/**
 * Computes real Min/Max/Cutoff metadata for the active heatmap scale bar.
 */
export function computeHeatmapScaleInfo(
  mode: HeatmapOverlayMode,
  draughtZones: readonly DraughtZone[],
  warmZoneThreshold: number,
): HeatmapScaleInfo {
  let maxDraught = 0;
  for (const dz of draughtZones) {
    if (dz.isActive && dz.radius > 0 && dz.intensity > maxDraught) {
      maxDraught = dz.intensity;
    }
  }
  const roundedDraught = Math.round(maxDraught);

  if (mode === 'warmth') {
    return {
      title: 'Warmth Index',
      minLabel: '0',
      maxLabel: '100',
      cutoffLabel: `Cutoff ${warmZoneThreshold}`,
      maxDraught: roundedDraught,
    };
  }
  if (mode === 'draught') {
    return {
      title: 'Draught Penalty',
      minLabel: '0',
      maxLabel: String(roundedDraught),
      maxDraught: roundedDraught,
    };
  }
  return {
    title: 'Acoustic Noise',
    minLabel: '0',
    maxLabel: '100',
    maxDraught: roundedDraught,
  };
}

/**
 * Builds a compact cache key so 2D and 3D heatmap textures only redraw on actual changes.
 */
export function buildHeatmapCacheKey(
  mode: HeatmapOverlayMode,
  heaters: readonly Heater[],
  draughtZones: readonly DraughtZone[],
  djZone: DjZone,
  warmZoneThreshold: number,
): string {
  if (mode === 'off') return 'off';
  if (mode === 'noise') {
    return `noise:${djZone.x},${djZone.y},${djZone.radius},${djZone.intensity}`;
  }
  const dKey = draughtZones
    .map((d) => `${d.id}:${d.x},${d.y},${d.radius},${d.intensity},${d.isActive ? 1 : 0}`)
    .join('|');
  if (mode === 'draught') {
    return `draught:${dKey}`;
  }
  const hKey = heaters
    .map((h) => `${h.id}:${h.x},${h.y},${h.power},${h.isActive ? 1 : 0}`)
    .join('|');
  return `warmth:${warmZoneThreshold}:${hKey};${dKey}`;
}

function lerpChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

/**
 * Paints the 24x18 venue heatmap onto an offscreen canvas using exact thermal.ts formulas.
 */
export function paintHeatmapToCanvas(
  canvas: HTMLCanvasElement,
  mode: HeatmapOverlayMode,
  heaters: readonly Heater[],
  draughtZones: readonly DraughtZone[],
  djZone: DjZone,
  warmZoneThreshold: number,
): void {
  const w = 144;
  const h = 108;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  if (mode === 'off') {
    ctx.clearRect(0, 0, w, h);
    return;
  }

  const activeHeaters = heaters.filter((ht) => ht.isActive);
  const activeDraughts = draughtZones.filter((dz) => dz.isActive && dz.radius > 0);
  const safeDjRadius = Math.max(1, djZone.radius);

  let maxDraught = 0;
  for (const dz of activeDraughts) {
    if (dz.intensity > maxDraught) maxDraught = dz.intensity;
  }

  const img = ctx.createImageData(w, h);
  const data = img.data;
  const threshold = Math.min(95, Math.max(5, warmZoneThreshold));

  for (let py = 0; py < h; py++) {
    const gy = ((py + 0.5) / h) * VENUE_BOUNDS.height;
    for (let px = 0; px < w; px++) {
      const gx = ((px + 0.5) / w) * VENUE_BOUNDS.width;
      const idx = (py * w + px) * 4;

      if (mode === 'warmth') {
        let heaterBoost = 0;
        for (let i = 0; i < activeHeaters.length; i++) {
          const ht = activeHeaters[i]!;
          const dx = gx - ht.x;
          const dy = gy - ht.y;
          heaterBoost += ht.power / (1 + (dx * dx + dy * dy) * 0.18);
        }
        let draughtPenalty = 0;
        for (let i = 0; i < activeDraughts.length; i++) {
          const dz = activeDraughts[i]!;
          const dist = Math.hypot(gx - dz.x, gy - dz.y);
          if (dist < dz.radius) {
            draughtPenalty += dz.intensity * (1 - dist / dz.radius);
          }
        }
        const warmth = Math.min(100, Math.max(0, 35 + heaterBoost - draughtPenalty));

        let r: number;
        let g: number;
        let b: number;
        let a: number;

        if (Math.abs(warmth - threshold) <= 1.6) {
          // Crisp cutoff contour line at warmZoneThreshold
          r = 253;
          g = 224;
          b = 71;
          a = 215;
        } else if (warmth < threshold) {
          const u = warmth / threshold;
          if (u < 0.5) {
            const k = u * 2;
            r = lerpChannel(30, 14, k);
            g = lerpChannel(58, 165, k);
            b = lerpChannel(138, 233, k);
          } else {
            const k = (u - 0.5) * 2;
            r = lerpChannel(14, 56, k);
            g = lerpChannel(165, 189, k);
            b = lerpChannel(233, 248, k);
          }
          a = lerpChannel(155, 125, u);
        } else {
          const u = (warmth - threshold) / (100 - threshold);
          if (u < 0.5) {
            const k = u * 2;
            r = lerpChannel(245, 249, k);
            g = lerpChannel(158, 115, k);
            b = lerpChannel(11, 22, k);
          } else {
            const k = (u - 0.5) * 2;
            r = lerpChannel(249, 239, k);
            g = lerpChannel(115, 68, k);
            b = lerpChannel(22, 68, k);
          }
          a = lerpChannel(150, 220, u);
        }

        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = a;
      } else if (mode === 'draught') {
        let draught = 0;
        for (let i = 0; i < activeDraughts.length; i++) {
          const dz = activeDraughts[i]!;
          const dist = Math.hypot(gx - dz.x, gy - dz.y);
          if (dist < dz.radius) {
            draught += dz.intensity * (1 - dist / dz.radius);
          }
        }
        if (draught <= 0.25 || maxDraught <= 0) {
          data[idx + 3] = 0;
        } else {
          const u = Math.min(1, draught / maxDraught);
          if (u < 0.55) {
            const k = u / 0.55;
            data[idx] = lerpChannel(14, 56, k);
            data[idx + 1] = lerpChannel(116, 189, k);
            data[idx + 2] = lerpChannel(144, 248, k);
          } else {
            const k = (u - 0.55) / 0.45;
            data[idx] = lerpChannel(56, 186, k);
            data[idx + 1] = lerpChannel(189, 230, k);
            data[idx + 2] = lerpChannel(248, 253, k);
          }
          data[idx + 3] = lerpChannel(35, 215, u);
        }
      } else {
        // Noise mode
        const dist = Math.hypot(gx - djZone.x, gy - djZone.y);
        const noise = Math.min(
          100,
          Math.max(0, djZone.intensity * Math.max(0, 1 - dist / safeDjRadius)),
        );
        if (noise <= 0.5) {
          data[idx + 3] = 0;
        } else {
          const u = noise / 100;
          if (u < 0.5) {
            const k = u * 2;
            data[idx] = lerpChannel(109, 217, k);
            data[idx + 1] = lerpChannel(40, 70, k);
            data[idx + 2] = lerpChannel(217, 239, k);
          } else {
            const k = (u - 0.5) * 2;
            data[idx] = lerpChannel(217, 244, k);
            data[idx + 1] = lerpChannel(70, 63, k);
            data[idx + 2] = lerpChannel(239, 94, k);
          }
          data[idx + 3] = lerpChannel(32, 218, u);
        }
      }
    }
  }

  ctx.putImageData(img, 0, 0);
}
