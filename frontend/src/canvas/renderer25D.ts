import {
  getEffectiveCapacity,
  type EventState,
  type Guest,
  type Heater,
  type MoveRecord,
  type Table,
} from '@shaadi/core-solver';
import {
  toIso,
  toIso3D,
  VENUE_BOUNDS,
  type CanvasViewport,
  type Point2D,
} from './isoMath.js';

export interface MoveAnimationState {
  moves: MoveRecord[];
  startedAt: number;
  durationMs: number;
}

export interface HeaterOutageState {
  heaterId: string;
  x: number;
  y: number;
  at: number;
}

export interface Render25DState {
  event: EventState;
  viewport: CanvasViewport;
  selectedTableId: string | null;
  selectedGuestId: string | null;
  highlightedTableId: string | null;
  hoveredTableId: string | null;
  hoveredHeaterId: string | null;
  dragTargetTableId?: string | null;
  activeMoveAnimation: MoveAnimationState | null;
  lastHeaterOutage: HeaterOutageState | null;
  nowMs: number;
}

function isElderOrInfant(guest: Guest): boolean {
  return (
    guest.ageGroup === 'elder' ||
    guest.ageGroup === 'infant' ||
    guest.tags.includes('elderly') ||
    guest.tags.includes('infant')
  );
}

function getGuestDotColor(guest: Guest): { fill: string; stroke: string } {
  if (guest.tags.includes('wheelchair')) {
    return { fill: '#06B6D4', stroke: '#0F172A' }; // Peacock cyan
  }
  if (guest.ageGroup === 'elder' || guest.tags.includes('elderly')) {
    return { fill: '#F59E0B', stroke: '#0F172A' }; // Warm marigold
  }
  if (guest.tags.includes('vip')) {
    return { fill: '#D946EF', stroke: '#0F172A' }; // Fuchsia VIP
  }
  if (guest.ageGroup === 'infant' || guest.tags.includes('infant')) {
    return { fill: '#10B981', stroke: '#0F172A' }; // Emerald
  }
  if (guest.ageGroup === 'child' || guest.tags.includes('kid')) {
    return { fill: '#8B5CF6', stroke: '#0F172A' }; // Violet
  }
  return { fill: '#F8FAFC', stroke: '#334155' }; // Crisp pearl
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

function drawIsoQuad(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  viewport: CanvasViewport,
  z = 0,
): void {
  const p0 = toIso3D(x0, y0, z, viewport);
  const p1 = toIso3D(x1, y0, z, viewport);
  const p2 = toIso3D(x1, y1, z, viewport);
  const p3 = toIso3D(x0, y1, z, viewport);
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.lineTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.lineTo(p3.x, p3.y);
  ctx.closePath();
}

function drawIsoEllipse(
  ctx: CanvasRenderingContext2D,
  center: Point2D,
  radiusGrid: number,
  viewport: CanvasViewport,
): void {
  const rx = radiusGrid * viewport.tileWidth * 0.52 * viewport.zoom;
  const ry = radiusGrid * viewport.tileHeight * 0.52 * viewport.zoom;
  ctx.beginPath();
  ctx.ellipse(center.x, center.y, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
}

function drawLawnAndAisle(
  ctx: CanvasRenderingContext2D,
  state: Render25DState,
): void {
  const { viewport, nowMs } = state;
  const xMin = -0.7;
  const yMin = -0.7;
  const xMax = VENUE_BOUNDS.width + 0.7;
  const yMax = VENUE_BOUNDS.height + 0.7;

  // 3D sandstone terrace slab thickness along south-west and south-east edges
  const swTop = toIso(xMin, yMax, viewport);
  const seTop = toIso(xMax, yMax, viewport);
  const neTop = toIso(xMax, yMin, viewport);
  const slabDepth = Math.max(6, 12 * viewport.zoom);

  ctx.fillStyle = '#CBD5E1';
  ctx.beginPath();
  ctx.moveTo(swTop.x, swTop.y);
  ctx.lineTo(seTop.x, seTop.y);
  ctx.lineTo(seTop.x, seTop.y + slabDepth);
  ctx.lineTo(swTop.x, swTop.y + slabDepth);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#E2E8F0';
  ctx.beginPath();
  ctx.moveTo(seTop.x, seTop.y);
  ctx.lineTo(neTop.x, neTop.y);
  ctx.lineTo(neTop.x, neTop.y + slabDepth);
  ctx.lineTo(seTop.x, seTop.y + slabDepth);
  ctx.closePath();
  ctx.fill();

  // Main lush daylight winter garden lawn (#2E6F40 / #3B8C4F)
  const topCorner = toIso(xMin, yMin, viewport);
  const bottomCorner = toIso(xMax, yMax, viewport);
  const lawnGrad = ctx.createLinearGradient(
    topCorner.x,
    topCorner.y,
    bottomCorner.x,
    bottomCorner.y,
  );
  lawnGrad.addColorStop(0, '#3B8C4F');
  lawnGrad.addColorStop(0.55, '#337E47');
  lawnGrad.addColorStop(1, '#2E6F40');
  drawIsoQuad(ctx, xMin, yMin, xMax, yMax, viewport);
  ctx.fillStyle = lawnGrad;
  ctx.fill();

  // Subtle mowed turf bands
  ctx.save();
  drawIsoQuad(ctx, xMin, yMin, xMax, yMax, viewport);
  ctx.clip();
  for (let gx = 0; gx < 24; gx += 2) {
    drawIsoQuad(ctx, gx, yMin, gx + 1, yMax, viewport);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.055)';
    ctx.fill();
  }

  // Subtle frosted isometric grid lines
  ctx.strokeStyle = 'rgba(233, 246, 255, 0.18)';
  ctx.lineWidth = 1;
  for (let gx = 0; gx <= 24; gx += 2) {
    const a = toIso(gx, 0, viewport);
    const b = toIso(gx, 18, viewport);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  for (let gy = 0; gy <= 18; gy += 2) {
    const a = toIso(0, gy, viewport);
    const b = toIso(24, gy, viewport);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();

  // Lawn border trim + warm fairy lights
  drawIsoQuad(ctx, xMin, yMin, xMax, yMax, viewport);
  ctx.strokeStyle = '#D6CBB8';
  ctx.lineWidth = 2;
  ctx.stroke();

  const pulseBase = nowMs * 0.003;
  for (let i = 0; i <= 24; i += 2) {
    for (const edgeY of [yMin + 0.15, yMax - 0.15]) {
      const pt = toIso(i, edgeY, viewport);
      const twinkle = 0.65 + 0.35 * Math.sin(pulseBase + i * 0.8 + edgeY);
      ctx.fillStyle = `rgba(251, 191, 36, ${twinkle.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, Math.max(1.2, 1.8 * viewport.zoom), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Cobblestone wheelchair aisle (x = 11.15 .. 12.85, y = 2.1 .. 17.6)
  drawIsoQuad(ctx, 11.15, 2.1, 12.85, 17.6, viewport);
  ctx.fillStyle = '#E2E8F0';
  ctx.fill();
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Cobblestone brick pattern along the center aisle
  ctx.strokeStyle = 'rgba(100, 116, 139, 0.38)';
  ctx.lineWidth = 0.9;
  for (let y = 2.5; y < 17.5; y += 0.65) {
    const pLeft = toIso(11.2, y, viewport);
    const pRight = toIso(12.8, y, viewport);
    ctx.beginPath();
    ctx.moveTo(pLeft.x, pLeft.y);
    ctx.lineTo(pRight.x, pRight.y);
    ctx.stroke();

    const midX = Math.floor(y * 2) % 2 === 0 ? 11.8 : 12.2;
    const m0 = toIso(midX, y, viewport);
    const m1 = toIso(midX, Math.min(17.5, y + 0.65), viewport);
    ctx.beginPath();
    ctx.moveTo(m0.x, m0.y);
    ctx.lineTo(m1.x, m1.y);
    ctx.stroke();
  }

  // Marigold runner strip down aisle center
  drawIsoQuad(ctx, 11.82, 2.2, 12.18, 17.4, viewport);
  ctx.fillStyle = 'rgba(242, 153, 74, 0.38)';
  ctx.fill();
}

function drawGroundPhysicsAuras(
  ctx: CanvasRenderingContext2D,
  state: Render25DState,
): void {
  const { event, viewport, nowMs } = state;

  // 1. DJ Sound Wave Rings
  const djCenter = toIso(event.djZone.x, event.djZone.y, viewport);
  const maxRx = event.djZone.radius * viewport.tileWidth * 0.48 * viewport.zoom;
  const maxRy = event.djZone.radius * viewport.tileHeight * 0.48 * viewport.zoom;
  for (let r = 0; r < 3; r++) {
    const phase = ((nowMs * 0.00055 + r / 3) % 1);
    const alpha = (1 - phase) * 0.34;
    ctx.strokeStyle = r % 2 === 0
      ? `rgba(168, 85, 247, ${alpha.toFixed(3)})`
      : `rgba(34, 211, 238, ${alpha.toFixed(3)})`;
    ctx.lineWidth = Math.max(1.2, 2.2 * viewport.zoom * (1 - phase * 0.5));
    ctx.beginPath();
    ctx.ellipse(
      djCenter.x,
      djCenter.y,
      Math.max(4, maxRx * phase),
      Math.max(2, maxRy * phase),
      0,
      0,
      Math.PI * 2,
    );
    ctx.stroke();
  }

  // 2. Cold Draught Zone Ground Wash
  for (const dz of event.draughtZones) {
    if (!dz.isActive) continue;
    const c = toIso(dz.x, dz.y, viewport);
    const rx = dz.radius * viewport.tileWidth * 0.52 * viewport.zoom;
    const ry = dz.radius * viewport.tileHeight * 0.52 * viewport.zoom;

    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.scale(1, ry / Math.max(1, rx));
    const grad = ctx.createRadialGradient(0, 0, rx * 0.08, 0, 0, rx);
    grad.addColorStop(0, 'rgba(125, 211, 252, 0.28)');
    grad.addColorStop(0.55, 'rgba(56, 189, 248, 0.12)');
    grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 3. Active Heater Warm Radial Gradients (globalCompositeOperation = 'screen')
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < event.heaters.length; i++) {
    const heater = event.heaters[i]!;
    if (!heater.isActive) continue;
    const pulse = 0.92 + 0.08 * Math.sin(nowMs * 0.0045 + i * 1.4);
    const c = toIso(heater.x, heater.y, viewport);
    const radiusGrid = (2.8 + (heater.power / 100) * 1.8) * pulse;
    const rx = radiusGrid * viewport.tileWidth * 0.55 * viewport.zoom;
    const ry = radiusGrid * viewport.tileHeight * 0.55 * viewport.zoom;

    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.scale(1, ry / Math.max(1, rx));
    const grad = ctx.createRadialGradient(0, 0, rx * 0.05, 0, 0, rx);
    grad.addColorStop(0, 'rgba(251, 191, 36, 0.42)');
    grad.addColorStop(0.4, 'rgba(245, 158, 11, 0.24)');
    grad.addColorStop(0.75, 'rgba(234, 88, 12, 0.09)');
    grad.addColorStop(1, 'rgba(234, 88, 12, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function drawMandapStage(
  ctx: CanvasRenderingContext2D,
  viewport: CanvasViewport,
  nowMs: number,
): void {
  const x0 = 8.6;
  const x1 = 15.4;
  const y0 = 0.25;
  const y1 = 2.05;
  const platZ = 0.38;

  // Front-left and front-right 3D platform sides
  const bl = toIso(x0, y1, viewport);
  const br = toIso(x1, y1, viewport);
  const tr = toIso(x1, y0, viewport);
  const blTop = toIso3D(x0, y1, platZ, viewport);
  const brTop = toIso3D(x1, y1, platZ, viewport);
  const trTop = toIso3D(x1, y0, platZ, viewport);

  ctx.fillStyle = '#7f1d1d';
  ctx.beginPath();
  ctx.moveTo(bl.x, bl.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(brTop.x, brTop.y);
  ctx.lineTo(blTop.x, blTop.y);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#991b1b';
  ctx.beginPath();
  ctx.moveTo(br.x, br.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(trTop.x, trTop.y);
  ctx.lineTo(brTop.x, brTop.y);
  ctx.closePath();
  ctx.fill();

  // Crimson carpet top
  drawIsoQuad(ctx, x0, y0, x1, y1, viewport, platZ);
  ctx.fillStyle = '#b91c1c';
  ctx.fill();
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = Math.max(1.2, 1.8 * viewport.zoom);
  ctx.stroke();

  // Inner gold carpet
  drawIsoQuad(ctx, x0 + 0.5, y0 + 0.25, x1 - 0.5, y1 - 0.25, viewport, platZ);
  ctx.strokeStyle = 'rgba(253, 224, 71, 0.55)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // 4 Mandap pillars & marigold garlands
  const pillarZ = 2.0;
  const corners: Array<[number, number]> = [
    [x0 + 0.35, y0 + 0.2],
    [x1 - 0.35, y0 + 0.2],
    [x1 - 0.35, y1 - 0.2],
    [x0 + 0.35, y1 - 0.2],
  ];

  for (const [px, py] of corners) {
    const base = toIso3D(px, py, platZ, viewport);
    const top = toIso3D(px, py, pillarZ, viewport);
    ctx.strokeStyle = '#fde68a';
    ctx.lineWidth = Math.max(2.5, 4 * viewport.zoom);
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(top.x, top.y);
    ctx.stroke();

    // Marigold wrap rings along pillar
    for (const frac of [0.3, 0.55, 0.8]) {
      const mx = base.x;
      const my = base.y + (top.y - base.y) * frac;
      ctx.fillStyle = frac === 0.55 ? '#fb923c' : '#f59e0b';
      ctx.beginPath();
      ctx.arc(mx, my, Math.max(2, 3.2 * viewport.zoom), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Canopy roof & marigold toran swags
  drawIsoQuad(ctx, x0 + 0.25, y0 + 0.12, x1 - 0.25, y1 - 0.12, viewport, pillarZ);
  ctx.fillStyle = 'rgba(217, 119, 6, 0.35)';
  ctx.fill();
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = Math.max(1.5, 2.2 * viewport.zoom);
  ctx.stroke();

  // Marigold festoon beads along front edge
  const swagStart = toIso3D(x0 + 0.35, y1 - 0.2, pillarZ, viewport);
  const swagEnd = toIso3D(x1 - 0.35, y1 - 0.2, pillarZ, viewport);
  const beadCount = 11;
  for (let i = 0; i <= beadCount; i++) {
    const t = i / beadCount;
    const sag = Math.sin(t * Math.PI) * 9 * viewport.zoom;
    const bx = swagStart.x + (swagEnd.x - swagStart.x) * t;
    const by = swagStart.y + (swagEnd.y - swagStart.y) * t + sag;
    ctx.fillStyle = i % 2 === 0 ? '#f59e0b' : '#fb923c';
    ctx.beginPath();
    ctx.arc(bx, by, Math.max(1.8, 2.8 * viewport.zoom), 0, Math.PI * 2);
    ctx.fill();
  }

  // Glowing sacred fire / diya at center
  const firePt = toIso3D(12, 1.15, platZ + 0.15, viewport);
  const flicker = 0.85 + 0.15 * Math.sin(nowMs * 0.012);
  ctx.fillStyle = `rgba(251, 146, 60, ${(0.85 * flicker).toFixed(2)})`;
  ctx.beginPath();
  ctx.arc(firePt.x, firePt.y, Math.max(3, 5 * viewport.zoom * flicker), 0, Math.PI * 2);
  ctx.fill();

  // Label with frosted white pill for >=4.5:1 contrast over sky
  const labelPt = toIso3D(12, 1.1, pillarZ + 0.45, viewport);
  ctx.font = `700 ${Math.max(9, Math.round(10.5 * viewport.zoom))}px ui-sans-serif, system-ui, sans-serif`;
  const mText = 'MANDAP STAGE';
  const mw = ctx.measureText(mText).width + 12;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.strokeStyle = '#B45309';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(labelPt.x - mw / 2, labelPt.y - 9, mw, 18, 9);
  ctx.fill();
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0F172A';
  ctx.fillText(mText, labelPt.x, labelPt.y + 0.5);
}

function drawDjBooth(
  ctx: CanvasRenderingContext2D,
  event: EventState,
  viewport: CanvasViewport,
  nowMs: number,
): void {
  const cx = event.djZone.x + 0.3;
  const cy = event.djZone.y;
  const x0 = cx - 0.65;
  const x1 = cx + 0.65;
  const y0 = cy - 1.3;
  const y1 = cy + 1.3;
  const h = 1.1;

  // Box sides
  const bl = toIso(x0, y1, viewport);
  const br = toIso(x1, y1, viewport);
  const tl = toIso(x0, y0, viewport);
  const blTop = toIso3D(x0, y1, h, viewport);
  const brTop = toIso3D(x1, y1, h, viewport);
  const tlTop = toIso3D(x0, y0, h, viewport);

  ctx.fillStyle = '#78350F';
  ctx.beginPath();
  ctx.moveTo(bl.x, bl.y);
  ctx.lineTo(tl.x, tl.y);
  ctx.lineTo(tlTop.x, tlTop.y);
  ctx.lineTo(blTop.x, blTop.y);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#9A6B42';
  ctx.beginPath();
  ctx.moveTo(bl.x, bl.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(brTop.x, brTop.y);
  ctx.lineTo(blTop.x, blTop.y);
  ctx.closePath();
  ctx.fill();

  // Top console deck
  drawIsoQuad(ctx, x0, y0, x1, y1, viewport, h);
  ctx.fillStyle = '#1E293B';
  ctx.fill();
  ctx.strokeStyle = '#06B6D4';
  ctx.lineWidth = Math.max(1.2, 1.6 * viewport.zoom);
  ctx.stroke();

  // Animated EQ bars on the West-facing front panel
  for (let b = 0; b < 5; b++) {
    const t = (b + 0.5) / 5;
    const bx = tl.x + (bl.x - tl.x) * t;
    const by = tl.y + (bl.y - tl.y) * t;
    const barH =
      (0.3 + 0.65 * Math.abs(Math.sin(nowMs * 0.008 + b * 1.1))) *
      h *
      viewport.tileHeight *
      viewport.zoom;
    ctx.strokeStyle = b % 2 === 0 ? '#06B6D4' : '#D946EF';
    ctx.lineWidth = Math.max(2, 3 * viewport.zoom);
    ctx.beginPath();
    ctx.moveTo(bx, by - 2);
    ctx.lineTo(bx, by - 2 - barH);
    ctx.stroke();
  }

  const labelPt = toIso3D(cx, cy, h + 0.55, viewport);
  ctx.font = `700 ${Math.max(9, Math.round(10 * viewport.zoom))}px ui-sans-serif, system-ui, sans-serif`;
  const djText = 'DJ BOOTH';
  const djw = ctx.measureText(djText).width + 12;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.strokeStyle = '#0E7490';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(labelPt.x - djw / 2, labelPt.y - 9, djw, 18, 9);
  ctx.fill();
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0F172A';
  ctx.fillText(djText, labelPt.x, labelPt.y + 0.5);
}

function drawSouthGate(
  ctx: CanvasRenderingContext2D,
  viewport: CanvasViewport,
  nowMs: number,
): void {
  const leftX = 10.65;
  const rightX = 13.35;
  const gy = 17.6;
  const archZ = 1.95;

  for (const px of [leftX, rightX]) {
    const base = toIso(px, gy, viewport);
    const top = toIso3D(px, gy, archZ, viewport);
    ctx.strokeStyle = '#fef3c7';
    ctx.lineWidth = Math.max(3, 5 * viewport.zoom);
    ctx.beginPath();
    ctx.moveTo(base.x, base.y);
    ctx.lineTo(top.x, top.y);
    ctx.stroke();

    // Warm lantern glow on pillar top
    const pulse = 0.8 + 0.2 * Math.sin(nowMs * 0.005 + px);
    ctx.fillStyle = `rgba(251, 191, 36, ${pulse.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(top.x, top.y, Math.max(2.5, 4 * viewport.zoom), 0, Math.PI * 2);
    ctx.fill();
  }

  // Ornate arch span
  const leftTop = toIso3D(leftX, gy, archZ, viewport);
  const rightTop = toIso3D(rightX, gy, archZ, viewport);
  const midArch = toIso3D(12, gy, archZ + 0.75, viewport);

  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = Math.max(2.2, 3.6 * viewport.zoom);
  ctx.beginPath();
  ctx.moveTo(leftTop.x, leftTop.y);
  ctx.quadraticCurveTo(midArch.x, midArch.y, rightTop.x, rightTop.y);
  ctx.stroke();

  ctx.font = `700 ${Math.max(8, Math.round(9.5 * viewport.zoom))}px ui-sans-serif, system-ui, sans-serif`;
  const gateText = 'SOUTH ENTRANCE GATE';
  const gw = ctx.measureText(gateText).width + 12;
  const gateY = midArch.y - 10 * viewport.zoom;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.strokeStyle = '#0369A1';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(midArch.x - gw / 2, gateY - 9, gw, 18, 9);
  ctx.fill();
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0F172A';
  ctx.fillText(gateText, midArch.x, gateY + 0.5);
}

function drawTableEntity(
  ctx: CanvasRenderingContext2D,
  table: Table,
  occupants: Guest[],
  state: Render25DState,
  dimmedForMoveArc: boolean,
): void {
  const { event, viewport, nowMs } = state;
  const base = toIso(table.x, table.y, viewport);
  const tableElev = 0.42;
  const top = toIso3D(table.x, table.y, tableElev, viewport);
  const radiusGrid = 0.88;
  const rx = Math.max(9, radiusGrid * viewport.tileWidth * 0.52 * viewport.zoom);
  const ry = Math.max(5, radiusGrid * viewport.tileHeight * 0.52 * viewport.zoom);

  const wheelchairCount = occupants.filter((g) => g.tags.includes('wheelchair')).length;
  const effectiveCap = getEffectiveCapacity(table, wheelchairCount, event.config);
  const isOverCapacity = occupants.length > effectiveCap;
  const hasElderOrInfant = occupants.some(isElderOrInfant);
  const isChilledElder =
    !table.isDisabled &&
    hasElderOrInfant &&
    table.warmthScore < event.config.warmZoneThreshold;

  const isSelected = state.selectedTableId === table.id;
  const isHighlighted = state.highlightedTableId === table.id;
  const isHovered = state.hoveredTableId === table.id;
  const isDragTarget = state.dragTargetTableId === table.id;

  ctx.save();
  if (dimmedForMoveArc && !isSelected && !isHighlighted) {
    ctx.globalAlpha = 0.72;
  }

  // Drop shadow on grass
  ctx.fillStyle = 'rgba(2, 6, 23, 0.45)';
  ctx.beginPath();
  ctx.ellipse(base.x + 2 * viewport.zoom, base.y + 3 * viewport.zoom, rx * 1.08, ry * 1.08, 0, 0, Math.PI * 2);
  ctx.fill();

  // Warm / cool ambient rim glow on ground
  if (!table.isDisabled) {
    const isWarm = table.warmthScore >= event.config.warmZoneThreshold;
    ctx.strokeStyle = isWarm
      ? 'rgba(251, 191, 36, 0.35)'
      : 'rgba(125, 211, 252, 0.32)';
    ctx.lineWidth = Math.max(1.5, 2.5 * viewport.zoom);
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, rx * 1.18, ry * 1.18, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Chilled elder flash ring (blue/amber alert)
  if (isChilledElder) {
    const flash = 0.5 + 0.5 * Math.sin(nowMs * 0.008);
    ctx.strokeStyle =
      flash > 0.5
        ? `rgba(56, 189, 248, ${(0.55 + 0.4 * flash).toFixed(2)})`
        : `rgba(245, 158, 11, ${(0.55 + 0.4 * (1 - flash)).toFixed(2)})`;
    ctx.lineWidth = Math.max(2, 3 * viewport.zoom);
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, rx * 1.32, ry * 1.32, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Over-capacity crimson warning ring
  if (isOverCapacity) {
    const pulse = 0.55 + 0.45 * Math.sin(nowMs * 0.01);
    ctx.strokeStyle = `rgba(239, 68, 68, ${pulse.toFixed(2)})`;
    ctx.lineWidth = Math.max(2.2, 3.2 * viewport.zoom);
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, rx * 1.36, ry * 1.36, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Selection / highlight / drag-target ring
  if (isDragTarget) {
    ctx.strokeStyle = '#10B981';
    ctx.lineWidth = Math.max(2.6, 3.6 * viewport.zoom);
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, rx * 1.44, ry * 1.44, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  if (isSelected || isHighlighted || isHovered) {
    ctx.strokeStyle = isSelected
      ? '#10B981'
      : isHighlighted
        ? '#D97706'
        : '#0F172A';
    ctx.lineWidth = Math.max(2, (isSelected ? 3 : 2.2) * viewport.zoom);
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, rx * 1.34, ry * 1.34, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  const isBrideTable =
    occupants.filter((g) => g.side === 'bride').length >
    occupants.filter((g) => g.side === 'groom').length;

  // 3D Draped Tablecloth skirt (cylinder connecting top ellipse to ground ellipse)
  const skirtBottomY = base.y - ry * 0.12;
  ctx.fillStyle = table.isDisabled
    ? '#475569'
    : table.isFrozen
      ? '#0284C7'
      : table.wheelchairSlots > 0 || wheelchairCount > 0
        ? '#0E7490'
        : hasElderOrInfant || occupants.some((g) => g.tags.includes('vip'))
          ? '#B45309'
          : isBrideTable
            ? '#86198F'
            : '#92400E';
  ctx.beginPath();
  ctx.moveTo(top.x - rx, top.y);
  ctx.lineTo(top.x - rx * 0.92, skirtBottomY);
  ctx.ellipse(base.x, skirtBottomY, rx * 0.92, ry * 0.92, 0, Math.PI, 0, true);
  ctx.lineTo(top.x + rx, top.y);
  ctx.closePath();
  ctx.fill();

  // Tabletop draped cloth
  const clothGrad = ctx.createRadialGradient(
    top.x - rx * 0.25,
    top.y - ry * 0.25,
    rx * 0.1,
    top.x,
    top.y,
    rx,
  );
  if (table.isDisabled) {
    clothGrad.addColorStop(0, '#94A3B8');
    clothGrad.addColorStop(1, '#64748B');
  } else if (table.isFrozen) {
    clothGrad.addColorStop(0, '#E0F2FE');
    clothGrad.addColorStop(1, '#BAE6FD');
  } else if (table.wheelchairSlots > 0 || wheelchairCount > 0) {
    clothGrad.addColorStop(0, '#22D3EE');
    clothGrad.addColorStop(1, '#06B6D4');
  } else if (hasElderOrInfant || occupants.some((g) => g.tags.includes('vip'))) {
    clothGrad.addColorStop(0, '#FBBF24');
    clothGrad.addColorStop(1, '#F2994A');
  } else if (isBrideTable) {
    clothGrad.addColorStop(0, '#E879F9');
    clothGrad.addColorStop(1, '#D946EF');
  } else {
    clothGrad.addColorStop(0, '#FFF8EB');
    clothGrad.addColorStop(1, '#EAD9BC');
  }

  ctx.fillStyle = clothGrad;
  ctx.beginPath();
  ctx.ellipse(top.x, top.y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = table.isFrozen ? '#06b6d4' : '#d97706';
  ctx.lineWidth = Math.max(1.1, 1.5 * viewport.zoom);
  ctx.stroke();

  // Centerpiece marigold / candle accent
  if (!table.isDisabled) {
    ctx.fillStyle = table.warmthScore >= event.config.warmZoneThreshold ? '#f59e0b' : '#64748b';
    ctx.beginPath();
    ctx.ellipse(top.x, top.y, Math.max(2, rx * 0.22), Math.max(1.2, ry * 0.22), 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Chair / Guest dots around perimeter
  const seatTotal = Math.max(table.capacity, occupants.length);
  const dotRadius = Math.max(2.2, 3.2 * viewport.zoom);
  for (let s = 0; s < seatTotal; s++) {
    const angle = (s / Math.max(1, seatTotal)) * Math.PI * 2 - Math.PI / 2;
    const sx = top.x + Math.cos(angle) * rx * 1.12;
    const sy = top.y + Math.sin(angle) * ry * 1.12;
    const guest = occupants[s];

    if (guest) {
      const color = getGuestDotColor(guest);
      const isSelectedGuest = state.selectedGuestId === guest.id;
      ctx.fillStyle = color.fill;
      ctx.strokeStyle = isSelectedGuest ? '#22c55e' : color.stroke;
      ctx.lineWidth = isSelectedGuest ? 2.2 : 1;
      ctx.beginPath();
      ctx.arc(sx, sy, isSelectedGuest ? dotRadius * 1.45 : dotRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(sx, sy, dotRadius * 0.72, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  // Compact frosted table label & status pill (>= 4.5:1 contrast)
  const fontSize = Math.max(8, Math.round(9.5 * viewport.zoom));
  ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, monospace`;
  const tagText = `${table.label} ${occupants.length}/${effectiveCap}`;
  const textW = ctx.measureText(tagText).width;
  const pillW = textW + 8;
  const pillH = fontSize + 5;
  const pillX = top.x - pillW / 2;
  const pillY = top.y - ry - pillH - 3 * viewport.zoom;

  ctx.fillStyle = isOverCapacity
    ? '#E11D48'
    : isChilledElder
      ? '#0369A1'
      : 'rgba(255, 255, 255, 0.92)';
  ctx.strokeStyle = isOverCapacity
    ? '#9F1239'
    : isChilledElder
      ? '#075985'
      : '#64748B';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 4);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = isOverCapacity || isChilledElder ? '#FFFFFF' : '#0F172A';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagText, top.x, pillY + pillH / 2 + 0.5);

  // Freeze / Lock / Over-cap micro-badge
  if (table.isFrozen) {
    ctx.font = `700 ${Math.max(7, fontSize - 1)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillStyle = '#0369A1';
    ctx.fillText('FROZEN', top.x, pillY - 6);
  } else if (isOverCapacity) {
    ctx.font = `700 ${Math.max(7, fontSize - 1)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillStyle = '#9F1239';
    ctx.fillText('OVER CAP', top.x, pillY - 6);
  } else if (isChilledElder) {
    ctx.font = `700 ${Math.max(7, fontSize - 1)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillStyle = '#0369A1';
    ctx.fillText('CHILL', top.x, pillY - 6);
  }

  ctx.restore();
}

function drawHeaterEntity(
  ctx: CanvasRenderingContext2D,
  heater: Heater,
  state: Render25DState,
): void {
  const { viewport, hoveredHeaterId, lastHeaterOutage, nowMs } = state;
  const base = toIso(heater.x, heater.y, viewport);
  const neck = toIso3D(heater.x, heater.y, 1.15, viewport);
  const dome = toIso3D(heater.x, heater.y, 1.38, viewport);
  const isHovered = hoveredHeaterId === heater.id;

  // Base pedestal
  ctx.fillStyle = '#1e293b';
  ctx.strokeStyle = isHovered ? '#fde047' : '#64748b';
  ctx.lineWidth = isHovered ? 2 : 1.2;
  drawIsoEllipse(ctx, base, 0.34, viewport);
  ctx.fill();
  ctx.stroke();

  // Pole
  ctx.strokeStyle = heater.isActive ? '#cbd5e1' : '#475569';
  ctx.lineWidth = Math.max(2, 3.2 * viewport.zoom);
  ctx.beginPath();
  ctx.moveTo(base.x, base.y);
  ctx.lineTo(neck.x, neck.y);
  ctx.stroke();

  // Burner cage
  const cageR = Math.max(3.5, 5.2 * viewport.zoom);
  if (heater.isActive) {
    const flicker = 0.88 + 0.12 * Math.sin(nowMs * 0.015 + heater.x);
    ctx.fillStyle = `rgba(251, 146, 60, ${flicker.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(neck.x, (neck.y + dome.y) / 2, cageR, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = '#334155';
    ctx.beginPath();
    ctx.arc(neck.x, (neck.y + dome.y) / 2, cageR * 0.85, 0, Math.PI * 2);
    ctx.fill();
  }

  // Conical mushroom reflector hood
  const hoodW = Math.max(8, 12 * viewport.zoom);
  const hoodH = Math.max(4, 6 * viewport.zoom);
  ctx.fillStyle = heater.isActive ? '#d97706' : '#475569';
  ctx.strokeStyle = isHovered
    ? '#fef08a'
    : heater.isActive
      ? '#fbbf24'
      : '#64748b';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(dome.x, dome.y - hoodH * 0.65);
  ctx.lineTo(dome.x + hoodW, dome.y + hoodH * 0.45);
  ctx.quadraticCurveTo(dome.x, dome.y + hoodH * 0.85, dome.x - hoodW, dome.y + hoodH * 0.45);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Outage smoke puff if recently toggled OFF
  if (
    !heater.isActive &&
    lastHeaterOutage &&
    lastHeaterOutage.heaterId === heater.id &&
    nowMs - lastHeaterOutage.at < 4500
  ) {
    const age = (nowMs - lastHeaterOutage.at) / 4500;
    for (let s = 0; s < 6; s++) {
      const p = (age * 1.4 + s * 0.14) % 1;
      const driftX = Math.sin(s * 2.1 + nowMs * 0.002) * (6 + p * 14) * viewport.zoom;
      const riseY = p * 38 * viewport.zoom;
      const smokeR = (5 + p * 12) * viewport.zoom;
      const alpha = Math.max(0, (1 - age) * (1 - p) * 0.55);
      ctx.fillStyle = `rgba(148, 163, 184, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(dome.x + driftX, dome.y - riseY, smokeR, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (!heater.isActive || isHovered) {
    const label = heater.isActive ? heater.label.split(' ')[0] ?? 'Heater' : 'HEATER OFF';
    ctx.font = `700 ${Math.max(8, Math.round(9 * viewport.zoom))}px ui-sans-serif, system-ui, sans-serif`;
    const hw = ctx.measureText(label).width + 10;
    const hy = dome.y - hoodH - 9 * viewport.zoom;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.strokeStyle = heater.isActive ? '#B45309' : '#64748B';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(dome.x - hw / 2, hy - 7, hw, 14, 5);
    ctx.fill();
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = heater.isActive ? '#92400E' : '#334155';
    ctx.fillText(label, dome.x, hy + 0.5);
  }
}

function drawDraughtFogParticles(
  ctx: CanvasRenderingContext2D,
  state: Render25DState,
): void {
  const { event, viewport, nowMs } = state;
  for (const dz of event.draughtZones) {
    if (!dz.isActive) continue;
    const count = 30;
    for (let i = 0; i < count; i++) {
      const seed = i * 1.6180339;
      const cycle = (nowMs * 0.00022 + (i % 10) * 0.1 + seed * 0.07) % 1;
      // Weave northward (decreasing y) and sideways across south tables
      const startX = dz.x + Math.sin(seed * 3.1) * (dz.radius * 0.55);
      const startY = dz.y - 0.1;
      const gx = startX + Math.sin(cycle * Math.PI * 2 + seed) * 1.35;
      const gy = startY - cycle * (dz.radius * 0.85);
      const gz = 0.2 + Math.sin(cycle * Math.PI) * 0.35;

      const pt = toIso3D(gx, gy, gz, viewport);
      const alpha = Math.sin(cycle * Math.PI) * 0.32;
      const r = (5 + (i % 4) * 3.5) * viewport.zoom * (0.7 + cycle * 0.6);

      ctx.fillStyle = `rgba(186, 230, 253, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(pt.x, pt.y, r * 1.45, r * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawMoveAnimationArcs(
  ctx: CanvasRenderingContext2D,
  state: Render25DState,
): void {
  const anim = state.activeMoveAnimation;
  if (!anim || anim.moves.length === 0) return;

  const elapsed = state.nowMs - anim.startedAt;
  if (elapsed < 0 || elapsed > anim.durationMs + 450) return;

  const { event, viewport, nowMs } = state;
  const tableById = new Map<string, Table>();
  for (const t of event.tables) {
    tableById.set(t.id, t);
  }

  const totalMoves = anim.moves.length;
  const globalP = Math.min(1, elapsed / Math.max(1, anim.durationMs));

  for (let idx = 0; idx < totalMoves; idx++) {
    const move = anim.moves[idx]!;
    const fromTable = move.fromTableId ? tableById.get(move.fromTableId) : undefined;
    const toTable = move.toTableId ? tableById.get(move.toTableId) : undefined;

    const startX = fromTable ? fromTable.x : VENUE_BOUNDS.gatePos.x;
    const startY = fromTable ? fromTable.y : VENUE_BOUNDS.gatePos.y;
    const endX = toTable ? toTable.x : VENUE_BOUNDS.gatePos.x;
    const endY = toTable ? toTable.y : VENUE_BOUNDS.gatePos.y + 0.5;

    // Slight stagger across batch so moves cascade smoothly
    const stagger = totalMoves > 1 ? (idx / (totalMoves - 1)) * 0.24 : 0;
    const localU = Math.max(0, Math.min(1, (globalP - stagger) / (1 - stagger * 0.85)));

    const dist = Math.hypot(endX - startX, endY - startY);
    const peakZ = 2.0 + Math.min(3.5, dist * 0.22);

    const sampleArc = (t: number): Point2D => {
      const gx = startX + (endX - startX) * t;
      const gy = startY + (endY - startY) * t;
      const gz = 0.45 + 4 * peakZ * t * (1 - t);
      return toIso3D(gx, gy, gz, viewport);
    };

    // Sample 24 points along full parabolic arc
    const steps = 24;
    ctx.save();

    // Base faint amber parabola guide
    ctx.strokeStyle = 'rgba(217, 119, 6, 0.35)';
    ctx.lineWidth = Math.max(1.2, 1.8 * viewport.zoom);
    ctx.beginPath();
    for (let s = 0; s <= steps; s++) {
      const pt = sampleArc(s / steps);
      if (s === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();

    // Animated moving dashed golden trail up to localU
    if (localU > 0.01) {
      ctx.strokeStyle = '#D97706';
      ctx.lineWidth = Math.max(2.2, 3.0 * viewport.zoom);
      ctx.setLineDash([7 * viewport.zoom, 5 * viewport.zoom]);
      ctx.lineDashOffset = -(nowMs * 0.06);
      ctx.beginPath();
      const activeSteps = Math.max(2, Math.round(steps * localU));
      for (let s = 0; s <= activeSteps; s++) {
        const t = (s / activeSteps) * localU;
        const pt = sampleArc(t);
        if (s === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Spark head + trailing embers
      const head = sampleArc(localU);
      const flareR = Math.max(6, 10 * viewport.zoom);
      const glow = ctx.createRadialGradient(head.x, head.y, 1, head.x, head.y, flareR);
      glow.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      glow.addColorStop(0.35, 'rgba(245, 158, 11, 0.9)');
      glow.addColorStop(1, 'rgba(217, 119, 6, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(head.x, head.y, flareR, 0, Math.PI * 2);
      ctx.fill();

      for (let sp = 1; sp <= 3; sp++) {
        const trailT = Math.max(0, localU - sp * 0.045);
        const tp = sampleArc(trailT);
        ctx.fillStyle = `rgba(217, 119, 6, ${(0.85 - sp * 0.22).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(tp.x, tp.y, Math.max(1.5, (3.2 - sp * 0.6) * viewport.zoom), 0, Math.PI * 2);
        ctx.fill();
      }

      // Guest name label on active flyer (cap labels to first 14 for readability)
      if (idx < 14 && localU < 0.98) {
        const shortName = move.guestName.split(' ')[0] ?? move.guestName;
        ctx.font = `700 ${Math.max(8, Math.round(9.5 * viewport.zoom))}px ui-sans-serif, system-ui, sans-serif`;
        const nw = ctx.measureText(shortName).width + 10;
        const ny = head.y - 14 * viewport.zoom;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.strokeStyle = '#B45309';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(head.x - nw / 2, ny - 7, nw, 14, 7);
        ctx.fill();
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#0F172A';
        ctx.fillText(shortName, head.x, ny + 0.5);
      }
    }

    ctx.restore();
  }
}

interface DepthRenderItem {
  depth: number;
  draw: () => void;
}

/**
 * Mode A — 2.5D Isometric Animated Diorama renderer (pure HTML5 2D canvas).
 */
export function render25D(
  ctx: CanvasRenderingContext2D,
  state: Render25DState,
): void {
  const { event, viewport, nowMs } = state;

  // 1. Vivid AWS Winter Hacks sky-blue backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, viewport.height);
  bg.addColorStop(0, '#93CDFB');
  bg.addColorStop(0.45, '#B8DFFE');
  bg.addColorStop(1, '#D4ECFF');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  // 2. Lawn, turf pattern, fairy lights & cobblestone wheelchair aisle
  drawLawnAndAisle(ctx, state);

  // 3. Ground thermal/draught/acoustic auras
  drawGroundPhysicsAuras(ctx, state);

  // 4. Collect Painter's Algorithm depth-sorted diorama items (x + y ascending)
  const occupantsByTable = groupTableOccupants(event);
  const anim = state.activeMoveAnimation;
  const isAnimatingMoves =
    Boolean(anim) &&
    anim !== null &&
    anim.moves.length > 0 &&
    nowMs - anim.startedAt >= 0 &&
    nowMs - anim.startedAt <= anim.durationMs + 450;

  const movingTableIds = new Set<string>();
  if (isAnimatingMoves && anim) {
    for (const m of anim.moves) {
      if (m.fromTableId) movingTableIds.add(m.fromTableId);
      if (m.toTableId) movingTableIds.add(m.toTableId);
    }
  }

  const items: DepthRenderItem[] = [];

  items.push({
    depth: VENUE_BOUNDS.mandapPos.x + VENUE_BOUNDS.mandapPos.y,
    draw: () => drawMandapStage(ctx, viewport, nowMs),
  });

  items.push({
    depth: event.djZone.x + event.djZone.y,
    draw: () => drawDjBooth(ctx, event, viewport, nowMs),
  });

  items.push({
    depth: VENUE_BOUNDS.gatePos.x + VENUE_BOUNDS.gatePos.y,
    draw: () => drawSouthGate(ctx, viewport, nowMs),
  });

  for (const table of event.tables) {
    const occupants = occupantsByTable.get(table.id) ?? [];
    const dimmed = isAnimatingMoves && !movingTableIds.has(table.id);
    items.push({
      depth: table.x + table.y,
      draw: () => drawTableEntity(ctx, table, occupants, state, dimmed),
    });
  }

  for (const heater of event.heaters) {
    items.push({
      depth: heater.x + heater.y + 0.05,
      draw: () => drawHeaterEntity(ctx, heater, state),
    });
  }

  items.sort((a, b) => a.depth - b.depth);
  for (const item of items) {
    item.draw();
  }

  // 5. Drifting pale-blue fog/draught particles weaving across South Entrance tables
  drawDraughtFogParticles(ctx, state);

  // 6. 3D golden parabolic Bézier move arcs
  drawMoveAnimationArcs(ctx, state);
}
