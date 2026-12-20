import {
  getEffectiveCapacity,
  type EventState,
  type Guest,
  type Table,
} from '@shaadi/core-solver';
import {
  BASE_2D_UNIT,
  buildHeatmapCacheKey,
  classifyTableSemantics,
  isElderOrInfantGuest,
  paintHeatmapToCanvas,
  toBlueprint2D,
  VENUE_BOUNDS,
  type CanvasViewport,
  type HeatmapOverlayMode,
  type SemanticTableCategory,
} from './isoMath.js';
import type { HeaterOutageState, MoveAnimationState } from './renderer25D.js';

export interface DragPreviewState {
  guestId: string;
  guestName: string;
  sourceTableId: string | null;
  hoverTableId: string | null;
  screenX: number;
  screenY: number;
}

export interface Render2DState {
  event: EventState;
  viewport: CanvasViewport;
  selectedTableId: string | null;
  selectedGuestId: string | null;
  highlightedTableId: string | null;
  hoveredTableId: string | null;
  hoveredHeaterId: string | null;
  dragTargetTableId?: string | null;
  dragPreview: DragPreviewState | null;
  activeMoveAnimation: MoveAnimationState | null;
  lastHeaterOutage: HeaterOutageState | null;
  heatmapMode?: HeatmapOverlayMode;
  moveDiffOverlayActive?: boolean;
  pointerGridPos?: { x: number; y: number } | null;
  reducedMotion?: boolean;
  nowMs: number;
}

let cachedHeatmapCanvas: HTMLCanvasElement | null = null;
let cachedHeatmapKey = 'off';

function getSemantic2DStyle(category: SemanticTableCategory): {
  fill: string;
  stroke: string;
  motif: string;
  text: string;
  subtext: string;
} {
  switch (category) {
    case 'disabled':
      return {
        fill: '#94A3B8',
        stroke: '#475569',
        motif: 'rgba(15, 23, 42, 0.3)',
        text: '#0F172A',
        subtext: '#1E293B',
      };
    case 'frozen':
      return {
        fill: '#BAE6FD',
        stroke: '#0284C7',
        motif: 'rgba(2, 132, 199, 0.35)',
        text: '#0F172A',
        subtext: '#0C4A6E',
      };
    case 'accessible':
      return {
        fill: '#06B6D4',
        stroke: '#0E7490',
        motif: 'rgba(236, 254, 255, 0.34)',
        text: '#0F172A',
        subtext: '#083344',
      };
    case 'elder_vip':
      return {
        fill: '#F2994A',
        stroke: '#B45309',
        motif: 'rgba(146, 64, 14, 0.24)',
        text: '#0F172A',
        subtext: '#451A03',
      };
    case 'bride':
      return {
        fill: '#D946EF',
        stroke: '#86198F',
        motif: 'rgba(255, 248, 235, 0.34)',
        text: '#0F172A',
        subtext: '#2E1065',
      };
    case 'groom_mutual':
      return {
        fill: '#FFF8EB',
        stroke: '#B45309',
        motif: 'rgba(180, 83, 9, 0.2)',
        text: '#0F172A',
        subtext: '#334155',
      };
  }
}

function drawSemanticTableMotif2D(
  ctx: CanvasRenderingContext2D,
  category: SemanticTableCategory,
  cx: number,
  cy: number,
  r: number,
  motifColor: string,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(2, r - 1.5), 0, Math.PI * 2);
  ctx.clip();

  if (category === 'disabled') {
    ctx.strokeStyle = motifColor;
    ctx.lineWidth = 2.4;
    const step = Math.max(6, r * 0.42);
    for (let d = -r * 2; d <= r * 2; d += step) {
      ctx.beginPath();
      ctx.moveTo(cx + d - r, cy - r);
      ctx.lineTo(cx + d + r, cy + r);
      ctx.stroke();
    }
  } else if (category === 'frozen') {
    ctx.strokeStyle = motifColor;
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(cx + dx * r * 0.22, cy + dy * r * 0.22);
      ctx.lineTo(cx + dx * r * 0.88, cy + dy * r * 0.88);
      ctx.stroke();
      const px = -dy * r * 0.16;
      const py = dx * r * 0.16;
      const bx = cx + dx * r * 0.58;
      const by = cy + dy * r * 0.58;
      ctx.beginPath();
      ctx.moveTo(bx + px + dx * r * 0.1, by + py + dy * r * 0.1);
      ctx.lineTo(bx, by);
      ctx.lineTo(bx - px + dx * r * 0.1, by - py + dy * r * 0.1);
      ctx.stroke();
    }
  } else if (category === 'accessible') {
    ctx.strokeStyle = motifColor;
    ctx.lineWidth = 1.3;
    const step = Math.max(7, r * 0.48);
    for (let d = -r * 2; d <= r * 2; d += step) {
      ctx.beginPath();
      ctx.moveTo(cx + d - r, cy - r);
      ctx.lineTo(cx + d + r, cy + r);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx + d + r, cy - r);
      ctx.lineTo(cx + d - r, cy + r);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(14, 116, 144, 0.92)';
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.65, Math.max(3, r * 0.17), 0, Math.PI * 2);
    ctx.fill();
  } else if (category === 'elder_vip') {
    const rays = 12;
    ctx.fillStyle = motifColor;
    for (let i = 0; i < rays; i++) {
      const a0 = (i / rays) * Math.PI * 2;
      const a1 = a0 + (Math.PI / rays) * 0.7;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r);
      ctx.lineTo(cx + Math.cos(a1) * r, cy + Math.sin(a1) * r);
      ctx.closePath();
      ctx.fill();
    }
  } else if (category === 'bride') {
    ctx.strokeStyle = motifColor;
    ctx.fillStyle = motifColor;
    ctx.lineWidth = 1.1;
    const petals = 10;
    for (let p = 0; p < petals; p++) {
      const ang = (p / petals) * Math.PI * 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.56);
      ctx.quadraticCurveTo(r * 0.14, -r * 0.76, 0, -r * 0.94);
      ctx.quadraticCurveTo(-r * 0.14, -r * 0.76, 0, -r * 0.56);
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.52, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // Groom / Mutual: woven stripe brocade
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-Math.PI / 6);
    ctx.fillStyle = motifColor;
    const step = Math.max(6, r * 0.36);
    for (let x = -r * 1.4; x <= r * 1.4; x += step) {
      ctx.fillRect(x, -r * 1.4, Math.max(2, step * 0.32), r * 2.8);
    }
    ctx.restore();
  }

  ctx.restore();
}

function drawGroundDecal2D(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  text: string,
  border: string,
  fill: string,
  textColor: string,
  rotationRad: number,
  alpha: number,
  fontSize: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  if (rotationRad !== 0) ctx.rotate(rotationRad);
  ctx.fillStyle = fill;
  ctx.strokeStyle = border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, Math.min(8, h * 0.38));
  ctx.fill();
  ctx.stroke();

  ctx.font = `800 ${fontSize}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = textColor;
  ctx.fillText(text, 0, 0.5, Math.max(20, w - 10));
  ctx.restore();
}

function getGuestDotColor(guest: Guest): string {
  if (guest.tags.includes('wheelchair')) return '#06B6D4';
  if (guest.ageGroup === 'elder' || guest.tags.includes('elderly')) return '#F59E0B';
  if (guest.tags.includes('vip')) return '#D946EF';
  if (guest.ageGroup === 'infant' || guest.tags.includes('infant')) return '#10B981';
  if (guest.ageGroup === 'child' || guest.tags.includes('kid')) return '#8B5CF6';
  return '#F8FAFC';
}

function groupTableOccupants(event: EventState): Map<string, Guest[]> {
  const guestById = new Map<string, Guest>();
  for (const g of event.guests) {
    guestById.set(g.id, g);
  }
  const map = new Map<string, Guest[]>();
  for (const t of event.tables) {
    map.set(t.id, []);
  }
  for (const [guestId, tableId] of Object.entries(event.currentPlan.assignments)) {
    const guest = guestById.get(guestId);
    const list = map.get(tableId);
    if (guest && list) {
      list.push(guest);
    }
  }
  return map;
}

/**
 * Computes screen positions of occupied guest dots around a table in 2D blueprint mode
 * so pointer drag can start directly from a selected table's guest seat.
 */
export function getTableGuestSeatPositions2D(
  table: Table,
  occupants: Guest[],
  viewport: CanvasViewport,
): Array<{ guest: Guest; x: number; y: number; radius: number }> {
  const unit = BASE_2D_UNIT * viewport.zoom;
  const center = toBlueprint2D(table.x, table.y, viewport);
  const tableR = Math.max(14, 0.85 * unit);
  const seatCount = Math.max(table.capacity, occupants.length);
  const dotR = Math.max(3, 4.2 * viewport.zoom);

  const result: Array<{ guest: Guest; x: number; y: number; radius: number }> = [];
  for (let i = 0; i < occupants.length; i++) {
    const angle = (i / Math.max(1, seatCount)) * Math.PI * 2 - Math.PI / 2;
    result.push({
      guest: occupants[i]!,
      x: center.x + Math.cos(angle) * (tableR + dotR * 0.9),
      y: center.y + Math.sin(angle) * (tableR + dotR * 0.9),
      radius: dotR,
    });
  }
  return result;
}

/**
 * Mode B — 2D Top-Down Winter Daylight Blueprint renderer (pure HTML5 2D canvas).
 */
export function render2D(
  ctx: CanvasRenderingContext2D,
  state: Render2DState,
): void {
  const { event, viewport, nowMs } = state;
  const unit = BASE_2D_UNIT * viewport.zoom;

  // 1. Vivid AWS Winter Hacks sky-blue architectural blueprint backdrop
  const bgGrad = ctx.createLinearGradient(0, 0, 0, viewport.height);
  bgGrad.addColorStop(0, '#93CDFB');
  bgGrad.addColorStop(0.45, '#B8DFFE');
  bgGrad.addColorStop(1, '#D4ECFF');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  // Subtle frosted ice outer blueprint grid
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 1;
  const outerStep = Math.max(24, unit * 2);
  const topLeft = toBlueprint2D(0, 0, viewport);
  const botRight = toBlueprint2D(VENUE_BOUNDS.width, VENUE_BOUNDS.height, viewport);
  const gridW = botRight.x - topLeft.x;
  const gridH = botRight.y - topLeft.y;
  const ox = ((topLeft.x % outerStep) + outerStep) % outerStep;
  const oy = ((topLeft.y % outerStep) + outerStep) % outerStep;
  for (let x = ox; x < viewport.width; x += outerStep) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, viewport.height);
    ctx.stroke();
  }
  for (let y = oy; y < viewport.height; y += outerStep) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(viewport.width, y);
    ctx.stroke();
  }
  ctx.restore();

  // Sandstone terrace frame around manicured lawn
  const framePad = 0.55 * unit;
  ctx.fillStyle = '#E2E8F0';
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(
    topLeft.x - framePad,
    topLeft.y - framePad,
    gridW + framePad * 2,
    gridH + framePad * 2,
    10,
  );
  ctx.fill();
  ctx.stroke();

  // 2. Lush daytime garden lawn (#2E6F40 / #3B8C4F with subtle mowed turf bands)
  ctx.fillStyle = '#2E6F40';
  ctx.fillRect(topLeft.x, topLeft.y, gridW, gridH);

  ctx.save();
  ctx.beginPath();
  ctx.rect(topLeft.x, topLeft.y, gridW, gridH);
  ctx.clip();

  for (let gx = 0; gx < VENUE_BOUNDS.width; gx += 2) {
    ctx.fillStyle = '#3B8C4F';
    ctx.fillRect(topLeft.x + gx * unit, topLeft.y, unit, gridH);
  }

  // Subtle sun-dappled turf patches
  const lawnGlow = ctx.createRadialGradient(
    topLeft.x + gridW * 0.45,
    topLeft.y + gridH * 0.35,
    unit,
    topLeft.x + gridW * 0.5,
    topLeft.y + gridH * 0.5,
    Math.max(gridW, gridH) * 0.72,
  );
  lawnGlow.addColorStop(0, 'rgba(255, 248, 220, 0.14)');
  lawnGlow.addColorStop(1, 'rgba(15, 23, 42, 0.08)');
  ctx.fillStyle = lawnGlow;
  ctx.fillRect(topLeft.x, topLeft.y, gridW, gridH);

  // Thermal / Draught / Noise heatmap backdrop (cached offscreen layer when heatmapMode !== 'off')
  const heatmapMode: HeatmapOverlayMode = state.heatmapMode ?? 'off';
  if (heatmapMode !== 'off') {
    const key = buildHeatmapCacheKey(
      heatmapMode,
      event.heaters,
      event.draughtZones,
      event.djZone,
      event.config.warmZoneThreshold,
    );
    if (!cachedHeatmapCanvas) {
      cachedHeatmapCanvas = document.createElement('canvas');
    }
    if (key !== cachedHeatmapKey) {
      cachedHeatmapKey = key;
      paintHeatmapToCanvas(
        cachedHeatmapCanvas,
        heatmapMode,
        event.heaters,
        event.draughtZones,
        event.djZone,
        event.config.warmZoneThreshold,
      );
    }
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = 0.82;
    ctx.drawImage(cachedHeatmapCanvas, topLeft.x, topLeft.y, gridW, gridH);
    ctx.restore();
  } else {
    for (const h of event.heaters) {
      if (!h.isActive) continue;
      const p = toBlueprint2D(h.x, h.y, viewport);
      const r = (2.8 + (h.power / 100) * 2.0) * unit;
      const grad = ctx.createRadialGradient(p.x, p.y, r * 0.05, p.x, p.y, r);
      grad.addColorStop(0, 'rgba(245, 158, 11, 0.34)');
      grad.addColorStop(0.55, 'rgba(242, 153, 74, 0.14)');
      grad.addColorStop(1, 'rgba(242, 153, 74, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const dz of event.draughtZones) {
      if (!dz.isActive) continue;
      const p = toBlueprint2D(dz.x, dz.y, viewport);
      const r = dz.radius * unit;
      const grad = ctx.createRadialGradient(p.x, p.y, r * 0.05, p.x, p.y, r);
      grad.addColorStop(0, 'rgba(220, 239, 250, 0.45)');
      grad.addColorStop(0.55, 'rgba(125, 211, 252, 0.22)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // DJ acoustic contour
  const djPt = toBlueprint2D(event.djZone.x, event.djZone.y, viewport);
  ctx.strokeStyle = 'rgba(217, 70, 239, 0.55)';
  ctx.setLineDash([6, 4]);
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(djPt.x, djPt.y, event.djZone.radius * unit, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Soft frosted blueprint grid lines (minor 1-unit, major 4-unit)
  for (let gx = 0; gx <= VENUE_BOUNDS.width; gx++) {
    const x = topLeft.x + gx * unit;
    const isMajor = gx % 4 === 0;
    ctx.strokeStyle = isMajor ? 'rgba(233, 246, 255, 0.36)' : 'rgba(220, 239, 250, 0.14)';
    ctx.lineWidth = isMajor ? 1.1 : 0.7;
    ctx.beginPath();
    ctx.moveTo(x, topLeft.y);
    ctx.lineTo(x, botRight.y);
    ctx.stroke();
  }
  for (let gy = 0; gy <= VENUE_BOUNDS.height; gy++) {
    const y = topLeft.y + gy * unit;
    const isMajor = gy % 4 === 0;
    ctx.strokeStyle = isMajor ? 'rgba(233, 246, 255, 0.36)' : 'rgba(220, 239, 250, 0.14)';
    ctx.lineWidth = isMajor ? 1.1 : 0.7;
    ctx.beginPath();
    ctx.moveTo(topLeft.x, y);
    ctx.lineTo(botRight.x, y);
    ctx.stroke();
  }

  // West stone catering apron
  const westApronTL = toBlueprint2D(0, 2.8, viewport);
  ctx.fillStyle = '#CBD5E1';
  ctx.fillRect(westApronTL.x, westApronTL.y, 1.15 * unit, 11.6 * unit);
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 1;
  ctx.strokeRect(westApronTL.x, westApronTL.y, 1.15 * unit, 11.6 * unit);

  // Warm Cobblestone Center Wheelchair Aisle
  const aisleTL = toBlueprint2D(11.1, 2.1, viewport);
  const aisleW = 1.8 * unit;
  const aisleH = 15.55 * unit;
  ctx.fillStyle = '#E2E8F0';
  ctx.fillRect(aisleTL.x, aisleTL.y, aisleW, aisleH);

  // Subtle cobblestone brick courses + warm marigold runner edge
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 0.8;
  for (let gy = 2.5; gy < 17.4; gy += 0.55) {
    const py = topLeft.y + gy * unit;
    ctx.beginPath();
    ctx.moveTo(aisleTL.x, py);
    ctx.lineTo(aisleTL.x + aisleW, py);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(242, 153, 74, 0.32)';
  ctx.fillRect(aisleTL.x + aisleW * 0.42, aisleTL.y, aisleW * 0.16, aisleH);

  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(aisleTL.x, aisleTL.y, aisleW, aisleH);

  ctx.restore();

  // Grid boundary outline & high-contrast axis ticks
  ctx.strokeStyle = '#64748B';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(topLeft.x, topLeft.y, gridW, gridH);

  ctx.font = '700 10px ui-monospace, SFMono-Regular, monospace';
  ctx.fillStyle = '#1E293B';
  ctx.textAlign = 'center';
  for (let gx = 0; gx <= VENUE_BOUNDS.width; gx += 4) {
    ctx.fillText(String(gx), topLeft.x + gx * unit, topLeft.y - 8);
  }
  ctx.textAlign = 'right';
  for (let gy = 0; gy <= VENUE_BOUNDS.height; gy += 4) {
    ctx.fillText(String(gy), topLeft.x - 8, topLeft.y + gy * unit + 3);
  }

  // 3. Architectural Landmarks & Non-Overlapping Ground-Plane Zone Decals
  const pGrid = state.pointerGridPos ?? null;
  const decalAlpha = (cx: number, cy: number, halfW: number, halfH: number) =>
    pGrid &&
    Math.abs(pGrid.x - cx) <= halfW + 0.55 &&
    Math.abs(pGrid.y - cy) <= halfH + 0.55
      ? 0.22
      : 0.94;
  const decalFont = Math.max(8, Math.round(9.5 * viewport.zoom));

  // West striped food stalls
  const stallPalettes: ReadonlyArray<readonly [string, string]> = [
    ['#06B6D4', '#FFF8EB'],
    ['#E11D48', '#FFF8EB'],
    ['#F2994A', '#FFF8EB'],
    ['#D946EF', '#FFF8EB'],
  ];
  const stallYs = [4.2, 7.1, 10.0, 12.9];
  stallYs.forEach((sy, idx) => {
    const [c1, c2] = stallPalettes[idx % stallPalettes.length] ?? ['#06B6D4', '#FFF8EB'];
    const stallTL = toBlueprint2D(-0.42, sy - 0.85, viewport);
    const sw = 0.92 * unit;
    const sh = 1.7 * unit;
    const stripeH = sh / 5;
    for (let s = 0; s < 5; s++) {
      ctx.fillStyle = s % 2 === 0 ? c1 : c2;
      ctx.fillRect(stallTL.x, stallTL.y + s * stripeH, sw, stripeH + 0.5);
    }
    ctx.strokeStyle = '#78350F';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(stallTL.x, stallTL.y, sw, sh);
  });

  // Festive Mandap North Stage (marigold/gold/rose palette)
  const mandapTL = toBlueprint2D(8.6, 0.25, viewport);
  ctx.fillStyle = '#EDE4D3';
  ctx.strokeStyle = '#D97706';
  ctx.lineWidth = 2;
  ctx.fillRect(mandapTL.x, mandapTL.y, 6.8 * unit, 1.8 * unit);
  ctx.strokeRect(mandapTL.x, mandapTL.y, 6.8 * unit, 1.8 * unit);

  const mandapInnerTL = toBlueprint2D(8.95, 0.45, viewport);
  ctx.fillStyle = '#E11D48';
  ctx.fillRect(mandapInnerTL.x, mandapInnerTL.y, 6.1 * unit, 1.4 * unit);
  ctx.strokeStyle = '#FBBF24';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(mandapInnerTL.x, mandapInnerTL.y, 6.1 * unit, 1.4 * unit);

  const mandapCoreTL = toBlueprint2D(9.5, 0.65, viewport);
  ctx.fillStyle = 'rgba(242, 153, 74, 0.55)';
  ctx.fillRect(mandapCoreTL.x, mandapCoreTL.y, 5.0 * unit, 1.0 * unit);

  // Corner gold Mandap pillars
  const pillarCoords: ReadonlyArray<readonly [number, number]> = [
    [8.85, 0.42],
    [15.15, 0.42],
    [15.15, 1.88],
    [8.85, 1.88],
  ];
  for (const [px, py] of pillarCoords) {
    const pp = toBlueprint2D(px, py, viewport);
    ctx.fillStyle = '#FBBF24';
    ctx.strokeStyle = '#92400E';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(pp.x, pp.y, Math.max(3, 0.14 * unit), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  const mandapDecalPt = toBlueprint2D(12.0, 1.15, viewport);
  drawGroundDecal2D(
    ctx,
    mandapDecalPt.x,
    mandapDecalPt.y,
    3.8 * unit,
    0.72 * unit,
    'MANDAP STAGE',
    '#B45309',
    'rgba(255, 255, 255, 0.92)',
    '#0F172A',
    0,
    decalAlpha(12.0, 1.15, 1.9, 0.5),
    decalFont,
  );

  // East Wood DJ Booth
  const djWoodTL = toBlueprint2D(21.85, 6.9, viewport);
  ctx.fillStyle = '#A1623B';
  ctx.strokeStyle = '#78350F';
  ctx.lineWidth = 1.6;
  ctx.fillRect(djWoodTL.x, djWoodTL.y, 1.75 * unit, 4.2 * unit);
  ctx.strokeRect(djWoodTL.x, djWoodTL.y, 1.75 * unit, 4.2 * unit);

  const djRectTL = toBlueprint2D(event.djZone.x - 0.45, event.djZone.y - 1.2, viewport);
  ctx.fillStyle = '#1E293B';
  ctx.strokeStyle = '#06B6D4';
  ctx.lineWidth = 1.5;
  ctx.fillRect(djRectTL.x, djRectTL.y, 1.05 * unit, 2.4 * unit);
  ctx.strokeRect(djRectTL.x, djRectTL.y, 1.05 * unit, 2.4 * unit);
  ctx.font = `700 ${Math.max(8, Math.round(9.5 * viewport.zoom))}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#E0F2FE';
  ctx.fillText('DJ', djRectTL.x + 0.525 * unit, djRectTL.y + 1.2 * unit);

  const djDecalPt = toBlueprint2D(24.05, 9.0, viewport);
  drawGroundDecal2D(
    ctx,
    djDecalPt.x,
    djDecalPt.y,
    3.8 * unit,
    0.68 * unit,
    'DJ BOOTH · HIGH NOISE',
    '#0E7490',
    'rgba(255, 255, 255, 0.92)',
    '#0F172A',
    -Math.PI / 2,
    decalAlpha(24.05, 9.0, 0.5, 1.9),
    decalFont,
  );

  // South Gate Stone Arch
  const gateTL = toBlueprint2D(10.65, 17.2, viewport);
  ctx.fillStyle = '#CBD5E1';
  ctx.strokeStyle = '#64748B';
  ctx.lineWidth = 1.6;
  ctx.fillRect(gateTL.x, gateTL.y, 2.7 * unit, 0.75 * unit);
  ctx.strokeRect(gateTL.x, gateTL.y, 2.7 * unit, 0.75 * unit);

  for (const gx of [10.65, 13.35]) {
    const gp = toBlueprint2D(gx, 17.58, viewport);
    ctx.fillStyle = '#E2E8F0';
    ctx.strokeStyle = '#B45309';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(gp.x, gp.y, Math.max(4, 0.22 * unit), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  const gateDecalPt = toBlueprint2D(12.0, 18.42, viewport);
  drawGroundDecal2D(
    ctx,
    gateDecalPt.x,
    gateDecalPt.y,
    3.5 * unit,
    0.68 * unit,
    'SOUTH ENTRANCE',
    '#0369A1',
    'rgba(255, 255, 255, 0.92)',
    '#0F172A',
    0,
    decalAlpha(12.0, 18.42, 1.75, 0.45),
    decalFont,
  );

  const aisleDecalPt = toBlueprint2D(12.0, 10.0, viewport);
  drawGroundDecal2D(
    ctx,
    aisleDecalPt.x,
    aisleDecalPt.y,
    4.6 * unit,
    0.72 * unit,
    'MAIN WHEELCHAIR AISLE',
    '#0E7490',
    'rgba(255, 255, 255, 0.92)',
    '#0F172A',
    -Math.PI / 2,
    decalAlpha(12.0, 10.0, 0.5, 2.3),
    Math.max(7.5, Math.round(8.5 * viewport.zoom)),
  );

  // 4. Heaters
  for (const heater of event.heaters) {
    const pt = toBlueprint2D(heater.x, heater.y, viewport);
    const r = Math.max(8, 0.35 * unit);
    const isHovered = state.hoveredHeaterId === heater.id;

    ctx.fillStyle = heater.isActive ? 'rgba(251, 191, 36, 0.9)' : '#CBD5E1';
    ctx.strokeStyle = isHovered
      ? '#0F172A'
      : heater.isActive
        ? '#B45309'
        : '#475569';
    ctx.lineWidth = isHovered ? 2.4 : 1.6;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Inner flame dot
    ctx.fillStyle = heater.isActive ? '#B45309' : '#475569';
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * 0.4, 0, Math.PI * 2);
    ctx.fill();

    // Crisp pill tag above heater for WCAG AA readability over lawn
    const tag = heater.isActive ? 'HTR' : 'OFF';
    ctx.font = `700 ${Math.max(8, Math.round(8.5 * viewport.zoom))}px ui-monospace, monospace`;
    const tagW = ctx.measureText(tag).width + 8;
    const tagH = 12;
    const tagY = pt.y - r - 9;
    ctx.fillStyle = heater.isActive ? 'rgba(255, 248, 235, 0.94)' : 'rgba(241, 245, 249, 0.94)';
    ctx.strokeStyle = heater.isActive ? '#B45309' : '#64748B';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pt.x - tagW / 2, tagY - tagH / 2, tagW, tagH, 4);
    ctx.fill();
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = heater.isActive ? '#92400E' : '#334155';
    ctx.fillText(tag, pt.x, tagY + 0.5);
  }

  // 5. Tables
  const occupantsByTable = groupTableOccupants(event);
  const showAllIdentity = viewport.zoom >= 1.4;

  for (const table of event.tables) {
    const occupants = occupantsByTable.get(table.id) ?? [];
    const wheelchairCount = occupants.filter((g) => g.tags.includes('wheelchair')).length;
    const effectiveCap = getEffectiveCapacity(table, wheelchairCount, event.config);
    const isOverCapacity = occupants.length > effectiveCap;
    const hasElderOrInfant = occupants.some(isElderOrInfantGuest);
    const isChilledElder =
      !table.isDisabled &&
      hasElderOrInfant &&
      table.warmthScore < event.config.warmZoneThreshold;
    const category = classifyTableSemantics(table, occupants);
    const semStyle = getSemantic2DStyle(category);

    const isSelected = state.selectedTableId === table.id;
    const isHighlighted = state.highlightedTableId === table.id;
    const isHovered = state.hoveredTableId === table.id;
    const isDragTarget =
      state.dragTargetTableId === table.id || state.dragPreview?.hoverTableId === table.id;

    const center = toBlueprint2D(table.x, table.y, viewport);
    const tableR = Math.max(14, 0.85 * unit);

    // Accessible cyan wheelchair bounding ring
    if (category === 'accessible') {
      ctx.strokeStyle = 'rgba(6, 182, 212, 0.92)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(center.x, center.y, tableR + 4.5, 0, Math.PI * 2);
      ctx.stroke();
    } else if (category === 'frozen') {
      // Crystalline ice rim cue for frozen tables
      ctx.strokeStyle = 'rgba(233, 246, 255, 0.95)';
      ctx.lineWidth = 2.4;
      ctx.setLineDash([4, 2.5]);
      ctx.beginPath();
      ctx.arc(center.x, center.y, tableR + 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Drag target highlight ring
    if (isDragTarget) {
      const willOverflow = occupants.length + 1 > effectiveCap;
      ctx.strokeStyle = willOverflow ? '#E11D48' : '#10B981';
      ctx.lineWidth = 3.2;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.arc(center.x, center.y, tableR + 8.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Over-capacity / Chilled-elder alert halo ring
    if (isOverCapacity || isChilledElder) {
      ctx.strokeStyle = isOverCapacity ? '#E11D48' : '#0284C7';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(center.x, center.y, tableR + 3.8, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Selection / highlight / hover ring
    if (isSelected || isHighlighted || isHovered) {
      ctx.strokeStyle = isSelected
        ? '#10B981'
        : isHighlighted
          ? '#D97706'
          : '#0F172A';
      ctx.lineWidth = isSelected ? 3 : 2.2;
      ctx.beginPath();
      ctx.arc(center.x, center.y, tableR + 6.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Subtle soft drop shadow on lawn
    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.beginPath();
    ctx.arc(center.x + 1.5, center.y + 2, tableR, 0, Math.PI * 2);
    ctx.fill();

    // Semantic Table Circle + Non-Color Motif
    ctx.fillStyle = semStyle.fill;
    ctx.strokeStyle = semStyle.stroke;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(center.x, center.y, tableR, 0, Math.PI * 2);
    ctx.fill();
    drawSemanticTableMotif2D(ctx, category, center.x, center.y, tableR, semStyle.motif);
    ctx.beginPath();
    ctx.arc(center.x, center.y, tableR, 0, Math.PI * 2);
    ctx.stroke();

    // Seat dots
    const seatPositions = getTableGuestSeatPositions2D(table, occupants, viewport);
    for (const seat of seatPositions) {
      const isSelectedGuest = state.selectedGuestId === seat.guest.id;
      ctx.fillStyle = getGuestDotColor(seat.guest);
      ctx.strokeStyle = isSelectedGuest ? '#059669' : '#0F172A';
      ctx.lineWidth = isSelectedGuest ? 2.2 : 0.9;
      ctx.beginPath();
      ctx.arc(seat.x, seat.y, isSelectedGuest ? seat.radius * 1.4 : seat.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Interior labels: Table ID, occupancy, warmth/noise (all >= 4.5:1 contrast)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const labelSize = Math.max(8, Math.round(9.5 * viewport.zoom));
    ctx.font = `700 ${labelSize}px ui-monospace, monospace`;
    ctx.fillStyle = semStyle.text;
    ctx.fillText(table.label, center.x, center.y - labelSize * 0.68);

    const occSize = Math.max(8, Math.round(8.5 * viewport.zoom));
    ctx.font = `700 ${occSize}px ui-monospace, monospace`;
    ctx.fillStyle = isOverCapacity ? '#9F1239' : semStyle.subtext;
    ctx.fillText(`${occupants.length}/${effectiveCap}`, center.x, center.y + 1);

    const statSize = Math.max(7, Math.round(7.5 * viewport.zoom));
    ctx.font = `600 ${statSize}px ui-monospace, monospace`;
    ctx.fillStyle = semStyle.subtext;
    ctx.fillText(`W:${table.warmthScore} N:${table.noiseScore}`, center.x, center.y + labelSize * 0.8);

    // Table Identity Label ("T-14 · 10/10") on hover OR when zoom >= 140% on active tables
    const showIdentityPill = isHovered || (showAllIdentity && !table.isDisabled);
    if (showIdentityPill) {
      const idText = `${table.label} · ${occupants.length}/${effectiveCap}`;
      ctx.font = '700 10px ui-monospace, SFMono-Regular, monospace';
      const pillW = ctx.measureText(idText).width + 12;
      const pillH = 16;
      const pillY = center.y - tableR - 13;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.strokeStyle = isSelected ? '#059669' : isHovered ? '#D97706' : '#64748B';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.roundRect(center.x - pillW / 2, pillY - pillH / 2, pillW, pillH, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0F172A';
      ctx.fillText(idText, center.x, pillY + 0.5);
    }

    // Over Capacity / Frozen / Disabled badge
    const statusOffsetY = showIdentityPill ? 28 : 13;
    if (isOverCapacity) {
      const badgeW = Math.max(66, 74 * viewport.zoom);
      const badgeH = 14;
      ctx.fillStyle = '#E11D48';
      ctx.beginPath();
      ctx.roundRect(center.x - badgeW / 2, center.y - tableR - statusOffsetY - 5, badgeW, badgeH, 4);
      ctx.fill();
      ctx.font = '700 8px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText('OVER CAPACITY', center.x, center.y - tableR - statusOffsetY + 2);
    } else if (table.isFrozen) {
      const badgeW = 46;
      const badgeH = 13;
      ctx.fillStyle = 'rgba(224, 242, 254, 0.95)';
      ctx.strokeStyle = '#0284C7';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(center.x - badgeW / 2, center.y - tableR - statusOffsetY - 4, badgeW, badgeH, 4);
      ctx.fill();
      ctx.stroke();
      ctx.font = '700 8px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = '#0369A1';
      ctx.fillText('FROZEN', center.x, center.y - tableR - statusOffsetY + 2.5);
    } else if (table.isDisabled) {
      const badgeW = 54;
      const badgeH = 13;
      ctx.fillStyle = 'rgba(241, 245, 249, 0.95)';
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(center.x - badgeW / 2, center.y - tableR - statusOffsetY - 4, badgeW, badgeH, 4);
      ctx.fill();
      ctx.stroke();
      ctx.font = '700 8px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = '#334155';
      ctx.fillText('DISABLED', center.x, center.y - tableR - statusOffsetY + 2.5);
    }
  }

  // 5b. Crimson Keep-Apart Conflict Lines (KEEP_APART_BROKEN / TRANSITIVE_CYCLE)
  const keepApartViolations = event.currentPlan.violations.filter(
    (v) => v.code === 'KEEP_APART_BROKEN' || v.code === 'TRANSITIVE_CYCLE',
  );
  if (keepApartViolations.length > 0) {
    const tableMap = new Map(event.tables.map((t) => [t.id, t]));
    const seenConflictPairs = new Set<string>();
    ctx.save();
    for (const v of keepApartViolations) {
      if (v.affectedGuestIds.length < 2) continue;
      const gA = v.affectedGuestIds[0]!;
      const gB = v.affectedGuestIds[1]!;
      const tAId = event.currentPlan.assignments[gA] ?? v.affectedTableIds[0];
      const tBId = event.currentPlan.assignments[gB] ?? v.affectedTableIds[1] ?? tAId;
      const tA = tAId ? tableMap.get(tAId) : undefined;
      const tB = tBId ? tableMap.get(tBId) : undefined;
      if (!tA || !tB) continue;

      const pairKey = [tA.id, tB.id, v.code].sort().join(':');
      if (seenConflictPairs.has(pairKey)) continue;
      seenConflictPairs.add(pairKey);

      const pA = toBlueprint2D(tA.x, tA.y, viewport);
      const pB = toBlueprint2D(tB.x, tB.y, viewport);
      const dx = pB.x - pA.x;
      const dy = pB.y - pA.y;
      const midX = (pA.x + pB.x) * 0.5;
      const midY = (pA.y + pB.y) * 0.5;

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 4;
      ctx.setLineDash([7, 5]);
      ctx.lineDashOffset = state.reducedMotion ? 0 : -(nowMs * 0.03);
      ctx.beginPath();
      if (tA.id === tB.id) {
        ctx.arc(pA.x, pA.y, Math.max(18, 1.05 * unit), 0, Math.PI * 2);
      } else {
        ctx.moveTo(pA.x, pA.y);
        ctx.quadraticCurveTo(midX - dy * 0.12, midY + dx * 0.12, pB.x, pB.y);
      }
      ctx.stroke();

      ctx.strokeStyle = '#E11D48';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.setLineDash([]);

      const constraint = event.constraints.find(
        (c) =>
          (c.guestAId === gA && c.guestBId === gB) ||
          (c.guestAId === gB && c.guestBId === gA),
      );
      const conflictText = constraint?.reason
        ? `Keep-Apart (${constraint.reason})`
        : v.code === 'TRANSITIVE_CYCLE'
          ? 'Constraint Cycle'
          : 'Keep-Apart';
      const pillX = tA.id === tB.id ? pA.x : midX - dy * 0.06;
      const pillY = tA.id === tB.id ? pA.y - Math.max(24, 1.25 * unit) : midY + dx * 0.06;
      ctx.font = '700 9.5px ui-sans-serif, system-ui, sans-serif';
      const cw = ctx.measureText(conflictText).width + 12;
      ctx.fillStyle = 'rgba(255, 241, 242, 0.96)';
      ctx.strokeStyle = '#E11D48';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(pillX - cw / 2, pillY - 9, cw, 18, 9);
      ctx.fill();
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#9F1239';
      ctx.fillText(conflictText, pillX, pillY + 0.5);
    }
    ctx.restore();
  }

  // 6. Persistent Move Diff Overlay (color-coded by move reason)
  const diffMoves = state.moveDiffOverlayActive
    ? (event.currentPlan.diff?.movedGuests ?? [])
    : [];
  if (diffMoves.length > 0) {
    const tableById = new Map(event.tables.map((t) => [t.id, t]));
    const guestById = new Map(event.guests.map((g) => [g.id, g]));
    const headLen = Math.max(7, 9 * viewport.zoom);

    ctx.save();
    for (let i = 0; i < diffMoves.length; i++) {
      const m = diffMoves[i]!;
      const fromT = m.fromTableId ? tableById.get(m.fromTableId) : undefined;
      const toT = m.toTableId ? tableById.get(m.toTableId) : undefined;
      const start = toBlueprint2D(
        fromT ? fromT.x : VENUE_BOUNDS.gatePos.x,
        fromT ? fromT.y : VENUE_BOUNDS.gatePos.y,
        viewport,
      );
      const end = toBlueprint2D(
        toT ? toT.x : VENUE_BOUNDS.gatePos.x,
        toT ? toT.y : VENUE_BOUNDS.gatePos.y,
        viewport,
      );

      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 4) continue;

      const guest = guestById.get(m.guestId);
      const isThermalRescue =
        m.fromTableId !== null &&
        Boolean(guest && isElderOrInfantGuest(guest)) &&
        Boolean(fromT && toT && toT.warmthScore > fromT.warmthScore);

      const color =
        m.fromTableId === null
          ? '#059669'
          : isThermalRescue
            ? '#D97706'
            : '#0284C7';

      const inv = 1 / dist;
      const bow = (0.14 + ((i % 3) - 1) * 0.05) * Math.min(dist, 240);
      const cpx = (start.x + end.x) * 0.5 - dy * inv * bow;
      const cpy = (start.y + end.y) * 0.5 + dx * inv * bow;

      const pull = toT ? Math.min(dist * 0.45, Math.max(12, 0.85 * unit) + 4) : 4;
      const tipT = Math.max(0.55, 1 - pull * inv);
      const omt = 1 - tipT;
      const tipX = omt * omt * start.x + 2 * omt * tipT * cpx + tipT * tipT * end.x;
      const tipY = omt * omt * start.y + 2 * omt * tipT * cpy + tipT * tipT * end.y;
      const tanX = 2 * omt * (cpx - start.x) + 2 * tipT * (end.x - cpx);
      const tanY = 2 * omt * (cpy - start.y) + 2 * tipT * (end.y - cpy);
      const ang = Math.atan2(tanY, tanX);

      // Soft white halo for crisp contrast over daylight green lawn
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 4;
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.quadraticCurveTo(cpx, cpy, tipX, tipY);
      ctx.stroke();

      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.94;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.quadraticCurveTo(cpx, cpy, tipX, tipY);
      ctx.stroke();

      // Origin marker
      ctx.beginPath();
      ctx.arc(start.x, start.y, 3.2, 0, Math.PI * 2);
      ctx.fill();

      // Arrowhead
      ctx.globalAlpha = 0.98;
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(
        tipX - headLen * Math.cos(ang - Math.PI / 6),
        tipY - headLen * Math.sin(ang - Math.PI / 6),
      );
      ctx.lineTo(
        tipX - headLen * Math.cos(ang + Math.PI / 6),
        tipY - headLen * Math.sin(ang + Math.PI / 6),
      );
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // 7. Active Move Animation overlay in 2D mode
  const anim = state.activeMoveAnimation;
  if (anim && anim.moves.length > 0) {
    const elapsed = nowMs - anim.startedAt;
    if (elapsed >= 0 && elapsed <= anim.durationMs + 450) {
      const p = state.reducedMotion ? 1 : Math.min(1, elapsed / Math.max(1, anim.durationMs));
      const tableById = new Map(event.tables.map((t) => [t.id, t]));
      for (const move of anim.moves) {
        const fromT = move.fromTableId ? tableById.get(move.fromTableId) : undefined;
        const toT = move.toTableId ? tableById.get(move.toTableId) : undefined;
        const start = toBlueprint2D(
          fromT ? fromT.x : VENUE_BOUNDS.gatePos.x,
          fromT ? fromT.y : VENUE_BOUNDS.gatePos.y,
          viewport,
        );
        const end = toBlueprint2D(
          toT ? toT.x : VENUE_BOUNDS.gatePos.x,
          toT ? toT.y : VENUE_BOUNDS.gatePos.y,
          viewport,
        );

        ctx.strokeStyle = '#D97706';
        ctx.lineWidth = 2.4;
        ctx.setLineDash([6, 4]);
        ctx.lineDashOffset = state.reducedMotion ? 0 : -(nowMs * 0.05);
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
        ctx.setLineDash([]);

        const hx = start.x + (end.x - start.x) * p;
        const hy = start.y + (end.y - start.y) * p;
        ctx.fillStyle = '#F59E0B';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(hx, hy, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  // 8. Drag-and-drop preview (vector line + frosted ghost guest pill)
  if (state.dragPreview) {
    const dp = state.dragPreview;
    if (dp.sourceTableId) {
      const srcTable = event.tables.find((t) => t.id === dp.sourceTableId);
      if (srcTable) {
        const srcPt = toBlueprint2D(srcTable.x, srcTable.y, viewport);
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(srcPt.x, srcPt.y);
        ctx.lineTo(dp.screenX, dp.screenY);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    const hoverTable = dp.hoverTableId
      ? event.tables.find((t) => t.id === dp.hoverTableId)
      : null;
    const label = hoverTable
      ? `${dp.guestName} -> ${hoverTable.label}`
      : dp.guestName;
    ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
    const w = ctx.measureText(label).width + 20;
    const x = dp.screenX - w / 2;
    const y = dp.screenY - 30;

    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.strokeStyle = hoverTable ? '#059669' : '#B45309';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(x, y, w, 24, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#0F172A';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, dp.screenX, y + 12);
  }
}
