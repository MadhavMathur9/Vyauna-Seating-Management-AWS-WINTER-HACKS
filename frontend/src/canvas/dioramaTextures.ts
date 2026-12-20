import * as THREE from 'three';

/**
 * Deterministic Mulberry32 PRNG for procedural texture generation.
 * Never uses Math.random() so every diorama surface is identical across sessions.
 */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D context for procedural diorama texture');
  }
  return { canvas, ctx };
}

function toTexture(
  canvas: HTMLCanvasElement,
  options?: {
    srgb?: boolean;
    repeatX?: number;
    repeatY?: number;
    anisotropy?: number;
    clamp?: boolean;
  },
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = options?.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.wrapS = options?.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = options?.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  if (options?.repeatX !== undefined && options?.repeatY !== undefined) {
    tex.repeat.set(options.repeatX, options.repeatY);
  }
  tex.anisotropy = options?.anisotropy ?? 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Vivid AWS Winter Hacks sky-blue backdrop gradient (#8AC6FA -> #A8D7FD -> #C5E4FF -> #D8EEFF).
 */
function buildSkyBackdropTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(64, 512);
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#8ac6fa');
  grad.addColorStop(0.35, '#a8d7fd');
  grad.addColorStop(0.75, '#c5e4ff');
  grad.addColorStop(1, '#d8eeff');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 512);
  return toTexture(canvas, { srgb: true, clamp: true, anisotropy: 1 });
}

/**
 * Draws a faint delicate 6-point winter frost crystal / snowflake motif.
 */
function drawDelicateSnowflake(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  alpha: number,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = `rgba(255, 255, 255, ${Math.min(0.9, alpha * 1.45)})`;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1, radius * 0.08);
  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * Math.PI * 2;
    ctx.save();
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -radius);
    ctx.stroke();

    const b1 = radius * 0.45;
    const b2 = radius * 0.72;
    for (const r of [b1, b2]) {
      const arm = radius * 0.22;
      ctx.beginPath();
      ctx.moveTo(-arm, -r - arm * 0.7);
      ctx.lineTo(0, -r);
      ctx.lineTo(arm, -r - arm * 0.7);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

/**
 * Seamless frosted snow clearing texture for the grounds surrounding the manicured garden.
 */
function buildSnowClearingTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size, size);
  const rng = createRng(1904);

  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, '#a7d7fe');
  grad.addColorStop(0.5, '#bee3ff');
  grad.addColorStop(1, '#d4edff');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Soft snowdrift undulations (wrapped for seamless tiling)
  for (let i = 0; i < 42; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 36 + rng() * 68;
    const cool = rng() > 0.45;
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px + r < 0 || px - r > size || py + r < 0 || py - r > size) continue;
        const g = ctx.createRadialGradient(px, py, 0, px, py, r);
        g.addColorStop(0, cool ? 'rgba(125, 198, 252, 0.32)' : 'rgba(255, 255, 255, 0.42)');
        g.addColorStop(1, 'rgba(190, 227, 255, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Crisp white and cobalt-ice snowflake frost motifs etched into the snow clearing
  for (let i = 0; i < 16; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rad = 14 + rng() * 20;
    const alpha = 0.28 + rng() * 0.16;
    const useCobaltTint = i % 3 === 0;
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px + rad < 0 || px - rad > size || py + rad < 0 || py - rad > size) continue;
        if (useCobaltTint) {
          ctx.save();
          ctx.translate(px, py);
          ctx.strokeStyle = `rgba(59, 130, 246, ${alpha * 0.55})`;
          ctx.lineCap = 'round';
          ctx.lineWidth = Math.max(1, rad * 0.08);
          for (let s = 0; s < 6; s++) {
            ctx.save();
            ctx.rotate((s / 6) * Math.PI * 2);
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(0, -rad);
            ctx.stroke();
            for (const r of [rad * 0.45, rad * 0.72]) {
              const arm = rad * 0.22;
              ctx.beginPath();
              ctx.moveTo(-arm, -r - arm * 0.7);
              ctx.lineTo(0, -r);
              ctx.lineTo(arm, -r - arm * 0.7);
              ctx.stroke();
            }
            ctx.restore();
          }
          ctx.restore();
        } else {
          drawDelicateSnowflake(ctx, px, py, rad, alpha);
        }
      }
    }
  }

  // Subtle crystalline frost sparkles
  for (let i = 0; i < 420; i++) {
    const x = rng() * size;
    const y = rng() * size;
    ctx.fillStyle = rng() > 0.35 ? 'rgba(255, 255, 255, 0.5)' : 'rgba(186, 230, 253, 0.45)';
    ctx.fillRect(x, y, 1.5, 1.5);
  }

  return toTexture(canvas, { srgb: true, repeatX: 10, repeatY: 10, anisotropy: 4 });
}

/**
 * Rich natural winter daylight manicured lawn turf texture (#2E6F40, #3B8C4F)
 * with subtle organic blade variation and low specular sheen.
 */
function buildLawnTexture(): THREE.CanvasTexture {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size, size);
  const rng = createRng(4201);

  // Rich natural garden grass base (#2E6F40)
  ctx.fillStyle = '#2e6f40';
  ctx.fillRect(0, 0, size, size);

  // Subtle mowed daylight turf bands alternating #3B8C4F and #2A673B
  const bandCount = 4;
  const bandW = size / bandCount;
  for (let i = 0; i < bandCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(59, 140, 79, 0.28)' : 'rgba(34, 88, 49, 0.22)';
    ctx.fillRect(i * bandW, 0, bandW, size);
  }

  // Soft organic lawn clover/sun-dapple patches (seamless)
  for (let i = 0; i < 180; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 10 + rng() * 28;
    const warm = rng() > 0.42;
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px + r < 0 || px - r > size || py + r < 0 || py - r > size) continue;
        const g = ctx.createRadialGradient(px, py, 0, px, py, r);
        g.addColorStop(0, warm ? 'rgba(72, 160, 92, 0.16)' : 'rgba(33, 84, 46, 0.16)');
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Fine deterministic grass blades (wrapped at edges for seamless tiling)
  for (let i = 0; i < 7200; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 3 + rng() * 5;
    const lean = (rng() - 0.5) * 2.4;
    const tone = rng();
    ctx.strokeStyle =
      tone > 0.7
        ? 'rgba(92, 176, 108, 0.28)'
        : tone > 0.34
          ? 'rgba(59, 140, 79, 0.3)'
          : 'rgba(30, 76, 42, 0.28)';
    ctx.lineWidth = 0.8 + rng() * 0.7;

    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px < -10 || px > size + 10 || py < -10 || py > size + 10) continue;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + lean, py - len);
        ctx.stroke();
      }
    }
  }

  return toTexture(canvas, { srgb: true, repeatX: 5, repeatY: 4, anisotropy: 8 });
}

/**
 * Draws a crisp painted wheelchair accessibility emblem onto a 2D canvas context.
 */
function drawWheelchairEmblem(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
): void {
  const half = size / 2;
  ctx.save();

  // Blue accessibility plaque
  ctx.fillStyle = 'rgba(8, 145, 178, 0.94)';
  ctx.strokeStyle = 'rgba(240, 249, 255, 0.95)';
  ctx.lineWidth = Math.max(1.5, size * 0.06);
  ctx.beginPath();
  ctx.roundRect(cx - half, cy - half, size, size, size * 0.18);
  ctx.fill();
  ctx.stroke();

  // Crisp white ISA wheelchair pictogram
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, size * 0.09);

  // Head
  ctx.beginPath();
  ctx.arc(cx - size * 0.03, cy - size * 0.24, size * 0.08, 0, Math.PI * 2);
  ctx.fill();

  // Back + seat + leg
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.04, cy - size * 0.12);
  ctx.lineTo(cx - size * 0.04, cy + size * 0.08);
  ctx.lineTo(cx + size * 0.17, cy + size * 0.08);
  ctx.lineTo(cx + size * 0.24, cy + size * 0.27);
  ctx.stroke();

  // Arm reach
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.04, cy - size * 0.02);
  ctx.lineTo(cx + size * 0.13, cy - size * 0.02);
  ctx.stroke();

  // Wheel arc
  ctx.beginPath();
  ctx.arc(cx - size * 0.06, cy + size * 0.12, size * 0.19, 0.35, Math.PI * 1.48);
  ctx.stroke();

  ctx.restore();
}

/**
 * Daylight sandstone cobblestone main wheelchair aisle texture with interlocking pavers,
 * warm marigold/gold trim curbs, and crisp painted wheelchair accessibility emblems.
 */
function buildAisleTexture(): THREE.CanvasTexture {
  const width = 256;
  const height = 1024;
  const { canvas, ctx } = makeCanvas(width, height);
  const rng = createRng(7719);

  // Warm stone mortar bed
  ctx.fillStyle = '#8b96a3';
  ctx.fillRect(0, 0, width, height);

  // Interlocking sunlit limestone & sandstone cobblestones
  const rows = 28;
  const rowH = height / rows;
  for (let r = 0; r < rows; r++) {
    const cols = r % 2 === 0 ? 4 : 5;
    const colW = (width - 28) / cols;
    const offset = r % 2 === 0 ? 14 : 14 - colW * 0.25;
    for (let c = -1; c <= cols; c++) {
      const px = offset + c * colW + 2;
      const py = r * rowH + 2;
      const pw = colW - 4;
      const ph = rowH - 4;
      if (px + pw < 14 || px > width - 14) continue;
      const clippedX = Math.max(14, px);
      const clippedW = Math.min(width - 14, px + pw) - clippedX;
      if (clippedW <= 4) continue;

      const base = 198 + Math.floor(rng() * 26);
      const warmShift = rng() > 0.5 ? 6 : -4;
      ctx.fillStyle = `rgb(${base + warmShift}, ${base - 2}, ${base - 12})`;
      ctx.beginPath();
      ctx.roundRect(clippedX, py, clippedW, ph, 4);
      ctx.fill();

      // Subtle bevel highlight
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  // Warm sandstone & gold side runner curbs
  ctx.fillStyle = '#d49b38';
  ctx.fillRect(0, 0, 12, height);
  ctx.fillRect(width - 12, 0, 12, height);
  ctx.fillStyle = 'rgba(254, 240, 138, 0.65)';
  ctx.fillRect(11, 0, 2, height);
  ctx.fillRect(width - 13, 0, 2, height);

  // Subtle festive marigold runner accent down center
  ctx.fillStyle = 'rgba(242, 153, 74, 0.16)';
  ctx.fillRect(width * 0.36, 0, width * 0.28, height);

  // Crisp painted wheelchair emblems at 4 stations along the aisle
  for (const frac of [0.16, 0.4, 0.64, 0.86]) {
    drawWheelchairEmblem(ctx, width / 2, height * frac, 48);
  }

  return toTexture(canvas, { srgb: true, repeatX: 1, repeatY: 1, anisotropy: 8 });
}

/**
 * Manicured sandstone courtyard stone walkway texture for garden border paths.
 */
function buildStoneWalkwayTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const rng = createRng(6311);

  ctx.fillStyle = '#9aa4b0';
  ctx.fillRect(0, 0, size, size);

  const rows = 6;
  const rowH = size / rows;
  for (let r = 0; r < rows; r++) {
    const cols = 4;
    const colW = size / cols;
    const offset = r % 2 === 0 ? 0 : -colW * 0.5;
    for (let c = -1; c <= cols; c++) {
      const x = offset + c * colW + 2;
      const y = r * rowH + 2;
      const w = colW - 4;
      const h = rowH - 4;
      const shade = 205 + Math.floor(rng() * 24);
      ctx.fillStyle = `rgb(${shade + 4}, ${shade}, ${shade - 9})`;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 3);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  return toTexture(canvas, { srgb: true, repeatX: 6, repeatY: 1, anisotropy: 4 });
}

/**
 * Warm hardwood timber deck planks for the East DJ booth platform.
 */
function buildWoodDeckTexture(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const rng = createRng(5209);

  ctx.fillStyle = '#7c4d2b';
  ctx.fillRect(0, 0, size, size);

  const planks = 8;
  const pw = size / planks;
  for (let p = 0; p < planks; p++) {
    const x = p * pw;
    const tone = 115 + Math.floor(rng() * 26);
    ctx.fillStyle = `rgb(${tone + 18}, ${Math.round(tone * 0.72)}, ${Math.round(tone * 0.44)})`;
    ctx.fillRect(x + 1, 0, pw - 2, size);

    // Wood grain streaks
    for (let g = 0; g < 18; g++) {
      const gx = x + 2 + rng() * (pw - 4);
      ctx.fillStyle = rng() > 0.5 ? 'rgba(60, 32, 14, 0.14)' : 'rgba(255, 224, 185, 0.1)';
      ctx.fillRect(gx, 0, 1.2, size);
    }

    ctx.fillStyle = 'rgba(42, 22, 10, 0.55)';
    ctx.fillRect(x, 0, 1.5, size);
  }

  return toTexture(canvas, { srgb: true, repeatX: 1, repeatY: 2, anisotropy: 4 });
}

type ClothMotifKind = 'sunburst' | 'accessible' | 'lotus' | 'stripe' | 'snowflake' | 'hatch';

interface ClothPalette {
  inner: string;
  outer: string;
  trim: string;
  motif: string;
  petal: string;
  motifKind: ClothMotifKind;
}

function drawClothMotif(
  ctx: CanvasRenderingContext2D,
  palette: ClothPalette,
  cx: number,
  cy: number,
  size: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.44, 0, Math.PI * 2);
  ctx.clip();

  if (palette.motifKind === 'sunburst') {
    // 16 bold alternating sunburst rays radiating from center (Elder / VIP Marigold)
    const rays = 16;
    for (let i = 0; i < rays; i++) {
      const a0 = (i / rays) * Math.PI * 2;
      const a1 = a0 + (Math.PI / rays) * 0.85;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 251, 235, 0.36)' : 'rgba(146, 64, 14, 0.25)';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a0) * 114, cy + Math.sin(a0) * 114);
      ctx.lineTo(cx + Math.cos(a1) * 114, cy + Math.sin(a1) * 114);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(255, 247, 204, 0.85)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, 48, 0, Math.PI * 2);
    ctx.stroke();
  } else if (palette.motifKind === 'accessible') {
    // Crisp diamond lattice grid + dual wheelchair emblems flanking centerpiece (Peacock Teal)
    ctx.strokeStyle = 'rgba(236, 254, 255, 0.42)';
    ctx.lineWidth = 2.4;
    const step = 28;
    for (let d = -size; d <= size * 2; d += step) {
      ctx.beginPath();
      ctx.moveTo(d, 0);
      ctx.lineTo(d + size, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(d, size);
      ctx.lineTo(d + size, 0);
      ctx.stroke();
    }
    // Diamond perimeter ring
    ctx.strokeStyle = palette.trim;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 88);
    ctx.lineTo(cx + 88, cy);
    ctx.lineTo(cx, cy + 88);
    ctx.lineTo(cx - 88, cy);
    ctx.closePath();
    ctx.stroke();

    drawWheelchairEmblem(ctx, cx - 44, cy, 34);
    drawWheelchairEmblem(ctx, cx + 44, cy, 34);
  } else if (palette.motifKind === 'lotus') {
    // Double lotus ring motif (12 outer pointed petals + 8 inner petals) for Bride Fuchsia
    const outerPetals = 12;
    for (let p = 0; p < outerPetals; p++) {
      const ang = (p / outerPetals) * Math.PI * 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ang);
      ctx.fillStyle = 'rgba(254, 240, 138, 0.45)';
      ctx.strokeStyle = 'rgba(255, 241, 242, 0.72)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, -48);
      ctx.quadraticCurveTo(14, -70, 0, -92);
      ctx.quadraticCurveTo(-14, -70, 0, -48);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    const innerPetals = 8;
    for (let p = 0; p < innerPetals; p++) {
      const ang = (p / innerPetals) * Math.PI * 2 + Math.PI / innerPetals;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ang);
      ctx.fillStyle = 'rgba(253, 230, 248, 0.62)';
      ctx.beginPath();
      ctx.moveTo(0, -20);
      ctx.quadraticCurveTo(11, -38, 0, -54);
      ctx.quadraticCurveTo(-11, -38, 0, -20);
      ctx.fill();
      ctx.restore();
    }
  } else if (palette.motifKind === 'stripe') {
    // Woven stripe brocade motif for Groom / Mutual Warm Cream
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-Math.PI / 6);
    for (let x = -140; x <= 140; x += 22) {
      ctx.fillStyle = 'rgba(217, 119, 6, 0.22)';
      ctx.fillRect(x, -140, 7, 280);
      ctx.fillStyle = 'rgba(180, 83, 9, 0.42)';
      ctx.fillRect(x + 9, -140, 2, 280);
    }
    ctx.fillStyle = 'rgba(146, 64, 14, 0.14)';
    for (let y = -130; y <= 130; y += 18) {
      ctx.fillRect(-140, y, 280, 2);
    }
    ctx.restore();
  } else if (palette.motifKind === 'snowflake') {
    // Bold 6-arm crystalline snowflake for Frozen tables
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ang);
      ctx.lineWidth = 5.5;
      ctx.beginPath();
      ctx.moveTo(0, -18);
      ctx.lineTo(0, -92);
      ctx.stroke();

      ctx.lineWidth = 3.5;
      for (const r of [42, 68]) {
        ctx.beginPath();
        ctx.moveTo(-16, -r - 12);
        ctx.lineTo(0, -r);
        ctx.lineTo(16, -r - 12);
        ctx.stroke();
      }
      ctx.restore();
    }
  } else {
    // Diagonal slate hatch for disabled tables
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.58)';
    ctx.lineWidth = 9;
    for (let d = -size; d <= size * 2; d += 26) {
      ctx.beginPath();
      ctx.moveTo(d, 0);
      ctx.lineTo(d + size, size);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(244, 63, 94, 0.48)';
    ctx.lineWidth = 3;
    for (let d = -size + 13; d <= size * 2; d += 26) {
      ctx.beginPath();
      ctx.moveTo(d, 0);
      ctx.lineTo(d + size, size);
      ctx.stroke();
    }
  }

  ctx.restore();
}

function buildTableclothTexture(palette: ClothPalette, seed: number): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const rng = createRng(seed);
  const cx = size / 2;
  const cy = size / 2;

  const grad = ctx.createRadialGradient(cx - 22, cy - 22, 12, cx, cy, size * 0.52);
  grad.addColorStop(0, palette.inner);
  grad.addColorStop(1, palette.outer);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle woven linen micro-grain
  for (let i = 0; i < 900; i++) {
    const x = rng() * size;
    const y = rng() * size;
    ctx.fillStyle = rng() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.035)';
    ctx.fillRect(x, y, 2, 1);
  }

  // Distinct non-color geometric motif
  drawClothMotif(ctx, palette, cx, cy, size);

  // Subtle pleated radial shadows near outer rim
  for (let a = 0; a < 24; a++) {
    const ang = (a / 24) * Math.PI * 2;
    ctx.strokeStyle = a % 2 === 0 ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * 76, cy + Math.sin(ang) * 76);
    ctx.lineTo(cx + Math.cos(ang) * 128, cy + Math.sin(ang) * 128);
    ctx.stroke();
  }

  // Concentric zari gold brocade mandala ring
  ctx.strokeStyle = palette.trim;
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.42, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = palette.motif;
  ctx.lineWidth = 1.8;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.37, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Center seal ring
  ctx.fillStyle = palette.trim;
  ctx.beginPath();
  ctx.arc(cx, cy, 10, 0, Math.PI * 2);
  ctx.fill();

  return toTexture(canvas, { srgb: true, anisotropy: 4 });
}

/**
 * Architectural ground-plane plaque CanvasTexture for zone decals lying flush on the floor.
 */
export function createGroundDecalTexture(
  title: string,
  tone: 'gold' | 'cyan' | 'aisle' | 'gate',
  aspectRatio = 4.2,
): THREE.CanvasTexture {
  const height = 128;
  const width = Math.max(256, Math.round(height * aspectRatio));
  const { canvas, ctx } = makeCanvas(width, height);

  const palette =
    tone === 'gold'
      ? {
          bg: 'rgba(15, 23, 42, 0.88)',
          border: 'rgba(245, 158, 11, 0.92)',
          inner: 'rgba(242, 153, 74, 0.22)',
          text: '#fef3c7',
        }
      : tone === 'cyan'
        ? {
            bg: 'rgba(15, 23, 42, 0.9)',
            border: 'rgba(6, 182, 212, 0.94)',
            inner: 'rgba(6, 182, 212, 0.22)',
            text: '#cffafe',
          }
        : tone === 'aisle'
          ? {
              bg: 'rgba(15, 23, 42, 0.86)',
              border: 'rgba(56, 189, 248, 0.88)',
              inner: 'rgba(6, 182, 212, 0.18)',
              text: '#e0f2fe',
            }
          : {
              bg: 'rgba(15, 23, 42, 0.88)',
              border: 'rgba(147, 197, 253, 0.9)',
              inner: 'rgba(59, 130, 246, 0.22)',
              text: '#e0f2fe',
            };

  ctx.clearRect(0, 0, width, height);

  const pad = 6;
  ctx.fillStyle = palette.bg;
  ctx.beginPath();
  ctx.roundRect(pad, pad, width - pad * 2, height - pad * 2, 24);
  ctx.fill();

  ctx.fillStyle = palette.inner;
  ctx.beginPath();
  ctx.roundRect(pad + 6, pad + 6, width - (pad + 6) * 2, height - (pad + 6) * 2, 18);
  ctx.fill();

  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(pad, pad, width - pad * 2, height - pad * 2, 24);
  ctx.stroke();

  ctx.font = '800 42px ui-sans-serif, system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = palette.text;
  ctx.fillText(title, width / 2, height / 2 + 2, width - 56);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function buildCanopyTexture(primary: string, stripe: string): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const rng = createRng(771);
  const stripes = 8;
  const sw = size / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? primary : stripe;
    ctx.fillRect(i * sw, 0, sw, size);
  }
  // Fine canvas weave grain
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = rng() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.035)';
    ctx.fillRect(rng() * size, rng() * size, 2, 1);
  }
  // Antique gold woven trim band along eave edge
  ctx.fillStyle = '#d4a24c';
  ctx.fillRect(0, size - 18, size, 18);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
  ctx.fillRect(0, size - 22, size, 4);

  return toTexture(canvas, { srgb: true, anisotropy: 4 });
}

function buildSandstoneTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const { canvas, ctx } = makeCanvas(size, size);
  const { canvas: bumpCanvas, ctx: bctx } = makeCanvas(size, size);
  const rng = createRng(3104);

  ctx.fillStyle = '#ddd0bc';
  ctx.fillRect(0, 0, size, size);
  bctx.fillStyle = 'rgb(138, 138, 138)';
  bctx.fillRect(0, 0, size, size);

  const rows = 4;
  const cols = 4;
  const rh = size / rows;
  const cw = size / cols;
  for (let r = 0; r < rows; r++) {
    const stagger = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x = c * cw + stagger;
      const y = r * rh;
      const shade = Math.round((rng() - 0.5) * 14);
      ctx.fillStyle = `rgb(${222 + shade}, ${208 + shade}, ${188 + shade})`;
      ctx.fillRect(x + 2, y + 2, cw - 4, rh - 4);

      ctx.strokeStyle = 'rgba(116, 100, 80, 0.34)';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(x, y, cw, rh);

      bctx.fillStyle = `rgb(${132 + shade}, ${132 + shade}, ${132 + shade})`;
      bctx.fillRect(x + 3, y + 3, cw - 6, rh - 6);
      bctx.strokeStyle = 'rgb(64, 64, 64)';
      bctx.lineWidth = 3;
      bctx.strokeRect(x, y, cw, rh);
    }
  }

  for (let i = 0; i < 3200; i++) {
    const px = rng() * size;
    const py = rng() * size;
    const d = rng() > 0.5;
    ctx.fillStyle = d ? 'rgba(255, 250, 240, 0.08)' : 'rgba(92, 78, 60, 0.08)';
    ctx.fillRect(px, py, 2, 2);
    bctx.fillStyle = d ? 'rgba(210, 210, 210, 0.22)' : 'rgba(80, 80, 80, 0.22)';
    bctx.fillRect(px, py, 2, 2);
  }

  return {
    map: toTexture(canvas, { srgb: true, repeatX: 2, repeatY: 2, anisotropy: 4 }),
    bumpMap: toTexture(bumpCanvas, { srgb: false, repeatX: 2, repeatY: 2, anisotropy: 4 }),
  };
}

function buildFoliageTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const { canvas: bumpCanvas, ctx: bctx } = makeCanvas(size, size);
  const rng = createRng(5512);

  ctx.fillStyle = '#1e4629';
  ctx.fillRect(0, 0, size, size);
  bctx.fillStyle = 'rgb(75, 75, 75)';
  bctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 680; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = 5 + rng() * 9;
    const ry = 3 + rng() * 5;
    const rot = rng() * Math.PI;
    const light = rng();
    const fill =
      light > 0.72 ? '#3f7c4c' : light > 0.38 ? '#2b5e38' : '#1b4024';
    const bVal = light > 0.72 ? 210 : light > 0.38 ? 155 : 95;

    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px + rx < 0 || px - rx > size || py + ry < 0 || py - ry > size) continue;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        bctx.save();
        bctx.translate(px, py);
        bctx.rotate(rot);
        bctx.fillStyle = `rgb(${bVal}, ${bVal}, ${bVal})`;
        bctx.beginPath();
        bctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        bctx.fill();
        bctx.restore();
      }
    }
  }

  return {
    map: toTexture(canvas, { srgb: true, repeatX: 2, repeatY: 2, anisotropy: 4 }),
    bumpMap: toTexture(bumpCanvas, { srgb: false, repeatX: 2, repeatY: 2, anisotropy: 4 }),
  };
}

function buildFabricBumpMap(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const cx = size / 2;
  const cy = size / 2;

  ctx.fillStyle = 'rgb(128, 128, 128)';
  ctx.fillRect(0, 0, size, size);

  // Radial cloth fold height relief toward outer draped skirt
  for (let a = 0; a < 32; a++) {
    const ang = (a / 32) * Math.PI * 2;
    ctx.strokeStyle = a % 2 === 0 ? 'rgba(215, 215, 215, 0.38)' : 'rgba(62, 62, 62, 0.38)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * 70, cy + Math.sin(ang) * 70);
    ctx.lineTo(cx + Math.cos(ang) * 140, cy + Math.sin(ang) * 140);
    ctx.stroke();
  }

  // Fine woven linen threads
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  for (let i = 0; i < size; i += 4) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  return toTexture(canvas, { srgb: false, anisotropy: 4 });
}

function buildLawnBumpMap(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const rng = createRng(4202);
  ctx.fillStyle = 'rgb(122, 122, 122)';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 3200; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const v = rng() > 0.45 ? 182 : 84;
    ctx.strokeStyle = `rgba(${v}, ${v}, ${v}, 0.45)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rng() - 0.5) * 2.4, y - 3 - rng() * 4);
    ctx.stroke();
  }
  return toTexture(canvas, { srgb: false, repeatX: 5, repeatY: 4, anisotropy: 4 });
}

function buildAisleBumpMap(): THREE.CanvasTexture {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  ctx.fillStyle = 'rgb(70, 70, 70)';
  ctx.fillRect(0, 0, size, size);

  const rows = 8;
  const cols = 4;
  const rh = size / rows;
  const cw = size / cols;
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? 'rgb(176, 176, 176)' : 'rgb(156, 156, 156)';
      ctx.fillRect(c * cw + off + 3, r * rh + 3, cw - 6, rh - 6);
    }
  }
  return toTexture(canvas, { srgb: false, repeatX: 1, repeatY: 4, anisotropy: 4 });
}

function buildCarpetTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const { canvas, ctx } = makeCanvas(w, h);
  const rng = createRng(8842);

  ctx.fillStyle = '#8b1d2c';
  ctx.fillRect(0, 0, w, h);

  // Subtle velvet nap grain
  for (let i = 0; i < 2000; i++) {
    ctx.fillStyle = rng() > 0.5 ? 'rgba(255,220,200,0.03)' : 'rgba(20,0,8,0.045)';
    ctx.fillRect(rng() * w, rng() * h, 2, 2);
  }

  // Ornate Mughal gold brocade border & inner saffron frame
  ctx.strokeStyle = '#d4a24c';
  ctx.lineWidth = 8;
  ctx.strokeRect(14, 14, w - 28, h - 28);
  ctx.strokeStyle = '#d97724';
  ctx.lineWidth = 4;
  ctx.strokeRect(26, 26, w - 52, h - 52);

  // Center lotus medallion
  const cx = w / 2;
  const cy = h / 2;
  ctx.strokeStyle = 'rgba(212, 162, 76, 0.72)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(cx, cy, 86, 54, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(217, 119, 36, 0.35)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, 62, 38, 0, 0, Math.PI * 2);
  ctx.fill();

  return toTexture(canvas, { srgb: true, clamp: true, anisotropy: 4 });
}

function buildContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, 'rgba(8, 22, 14, 0.52)');
  grad.addColorStop(0.55, 'rgba(8, 22, 14, 0.28)');
  grad.addColorStop(0.84, 'rgba(8, 22, 14, 0.08)');
  grad.addColorStop(1, 'rgba(8, 22, 14, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return toTexture(canvas, { srgb: true, clamp: true, anisotropy: 2 });
}

/**
 * Crisp billboard circular badge texture for seated guest role indicators.
 */
function buildGuestDotSprite(): THREE.CanvasTexture {
  const size = 64;
  const { canvas, ctx } = makeCanvas(size, size);
  const c = size / 2;

  // Soft outer halo for legibility over bright daylight cloths
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.beginPath();
  ctx.arc(c, c, 26, 0, Math.PI * 2);
  ctx.fill();

  // Pure white inner disk (tinted by InstancedMesh instanceColor)
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(c, c, 20, 0, Math.PI * 2);
  ctx.fill();

  // Specular glint
  ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.beginPath();
  ctx.arc(c - 6, c - 6, 5, 0, Math.PI * 2);
  ctx.fill();

  return toTexture(canvas, { srgb: true, clamp: true, anisotropy: 2 });
}

/**
 * Soft radial additive glow sprite for fairy lights, heater radiance, and sparks.
 */
function buildGlowSprite(): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.18, 'rgba(255, 244, 200, 0.85)');
  grad.addColorStop(0.45, 'rgba(251, 191, 36, 0.34)');
  grad.addColorStop(0.75, 'rgba(245, 158, 11, 0.08)');
  grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  return toTexture(canvas, { srgb: true, anisotropy: 2 });
}

/**
 * Soft multi-lobe volumetric winter mist/fog cloud sprite.
 */
function buildMistSprite(seed: number, tintRgb: string): THREE.CanvasTexture {
  const size = 128;
  const { canvas, ctx } = makeCanvas(size, size);
  const rng = createRng(seed);

  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2 + rng() * 0.4;
    const dist = i === 0 ? 0 : 12 + rng() * 18;
    const cx = size / 2 + Math.cos(angle) * dist;
    const cy = size / 2 + Math.sin(angle) * dist * 0.72;
    const r = 24 + rng() * 20;
    const grad = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
    grad.addColorStop(0, `rgba(${tintRgb}, 0.36)`);
    grad.addColorStop(0.55, `rgba(${tintRgb}, 0.14)`);
    grad.addColorStop(1, `rgba(${tintRgb}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  return toTexture(canvas, { srgb: true, anisotropy: 2 });
}

export interface DioramaTexturePack {
  skyBackdropTexture: THREE.CanvasTexture;
  snowGroundTexture: THREE.CanvasTexture;
  lawnTexture: THREE.CanvasTexture;
  lawnBumpMap: THREE.CanvasTexture;
  aisleTexture: THREE.CanvasTexture;
  aisleBumpMap: THREE.CanvasTexture;
  stoneWalkwayTexture: THREE.CanvasTexture;
  sandstoneTexture: THREE.CanvasTexture;
  sandstoneBumpMap: THREE.CanvasTexture;
  foliageTexture: THREE.CanvasTexture;
  foliageBumpMap: THREE.CanvasTexture;
  fabricBumpMap: THREE.CanvasTexture;
  carpetTexture: THREE.CanvasTexture;
  contactShadowTexture: THREE.CanvasTexture;
  woodDeckTexture: THREE.CanvasTexture;
  clothMarigold: THREE.CanvasTexture;
  clothCrimson: THREE.CanvasTexture;
  clothTeal: THREE.CanvasTexture;
  clothIvory: THREE.CanvasTexture;
  clothFrozen: THREE.CanvasTexture;
  clothDisabled: THREE.CanvasTexture;
  canopyTeal: THREE.CanvasTexture;
  canopyCrimson: THREE.CanvasTexture;
  canopyMarigold: THREE.CanvasTexture;
  canopyCoral: THREE.CanvasTexture;
  guestDotSprite: THREE.CanvasTexture;
  glowSprite: THREE.CanvasTexture;
  fogSprite: THREE.CanvasTexture;
  smokeSprite: THREE.CanvasTexture;
  dispose: () => void;
}

export function createDioramaTextures(): DioramaTexturePack {
  const skyBackdropTexture = buildSkyBackdropTexture();
  const snowGroundTexture = buildSnowClearingTexture();
  const lawnTexture = buildLawnTexture();
  const lawnBumpMap = buildLawnBumpMap();
  const aisleTexture = buildAisleTexture();
  const aisleBumpMap = buildAisleBumpMap();
  const stoneWalkwayTexture = buildStoneWalkwayTexture();
  const sandstone = buildSandstoneTextures();
  const sandstoneTexture = sandstone.map;
  const sandstoneBumpMap = sandstone.bumpMap;
  const foliage = buildFoliageTextures();
  const foliageTexture = foliage.map;
  const foliageBumpMap = foliage.bumpMap;
  const fabricBumpMap = buildFabricBumpMap();
  const carpetTexture = buildCarpetTexture();
  const contactShadowTexture = buildContactShadowTexture();
  const woodDeckTexture = buildWoodDeckTexture();

  // Calibrated editorial wedding silk & linen palettes (rich, cohesive daylight tones)
  const clothMarigold = buildTableclothTexture(
    {
      inner: '#eca544',
      outer: '#d27c27',
      trim: 'rgba(250, 242, 225, 0.92)',
      motif: 'rgba(130, 56, 12, 0.56)',
      petal: 'rgba(196, 102, 16, 0.52)',
      motifKind: 'sunburst',
    },
    101,
  );
  const clothCrimson = buildTableclothTexture(
    {
      inner: '#cb4893',
      outer: '#9b2769',
      trim: 'rgba(253, 230, 138, 0.9)',
      motif: 'rgba(253, 224, 138, 0.5)',
      petal: 'rgba(175, 29, 72, 0.58)',
      motifKind: 'lotus',
    },
    202,
  );
  const clothTeal = buildTableclothTexture(
    {
      inner: '#1da5ba',
      outer: '#127688',
      trim: 'rgba(232, 250, 252, 0.92)',
      motif: 'rgba(207, 250, 254, 0.5)',
      petal: 'rgba(14, 140, 160, 0.58)',
      motifKind: 'accessible',
    },
    303,
  );
  const clothIvory = buildTableclothTexture(
    {
      inner: '#f8f2e6',
      outer: '#e3d5bd',
      trim: 'rgba(158, 99, 36, 0.85)',
      motif: 'rgba(158, 99, 36, 0.48)',
      petal: 'rgba(210, 134, 62, 0.56)',
      motifKind: 'stripe',
    },
    404,
  );
  const clothFrozen = buildTableclothTexture(
    {
      inner: '#e4f3fd',
      outer: '#80c4ee',
      trim: 'rgba(255, 255, 255, 0.96)',
      motif: 'rgba(14, 116, 144, 0.52)',
      petal: 'rgba(186, 230, 253, 0.8)',
      motifKind: 'snowflake',
    },
    505,
  );
  const clothDisabled = buildTableclothTexture(
    {
      inner: '#7a8a9d',
      outer: '#475569',
      trim: 'rgba(203, 213, 225, 0.52)',
      motif: 'rgba(148, 163, 184, 0.45)',
      petal: 'rgba(148, 163, 184, 0.45)',
      motifKind: 'hatch',
    },
    606,
  );

  const canopyTeal = buildCanopyTexture('#127688', '#f8f2e6');
  const canopyCrimson = buildCanopyTexture('#a61e3e', '#f8f2e6');
  const canopyMarigold = buildCanopyTexture('#d27c27', '#f8f2e6');
  const canopyCoral = buildCanopyTexture('#9b2769', '#f8f2e6');

  const guestDotSprite = buildGuestDotSprite();
  const glowSprite = buildGlowSprite();
  const fogSprite = buildMistSprite(808, '196, 232, 255');
  const smokeSprite = buildMistSprite(909, '165, 178, 196');

  const all = [
    skyBackdropTexture,
    snowGroundTexture,
    lawnTexture,
    lawnBumpMap,
    aisleTexture,
    aisleBumpMap,
    stoneWalkwayTexture,
    sandstoneTexture,
    sandstoneBumpMap,
    foliageTexture,
    foliageBumpMap,
    fabricBumpMap,
    carpetTexture,
    contactShadowTexture,
    woodDeckTexture,
    clothMarigold,
    clothCrimson,
    clothTeal,
    clothIvory,
    clothFrozen,
    clothDisabled,
    canopyTeal,
    canopyCrimson,
    canopyMarigold,
    canopyCoral,
    guestDotSprite,
    glowSprite,
    fogSprite,
    smokeSprite,
  ];

  return {
    skyBackdropTexture,
    snowGroundTexture,
    lawnTexture,
    lawnBumpMap,
    aisleTexture,
    aisleBumpMap,
    stoneWalkwayTexture,
    sandstoneTexture,
    sandstoneBumpMap,
    foliageTexture,
    foliageBumpMap,
    fabricBumpMap,
    carpetTexture,
    contactShadowTexture,
    woodDeckTexture,
    clothMarigold,
    clothCrimson,
    clothTeal,
    clothIvory,
    clothFrozen,
    clothDisabled,
    canopyTeal,
    canopyCrimson,
    canopyMarigold,
    canopyCoral,
    guestDotSprite,
    glowSprite,
    fogSprite,
    smokeSprite,
    dispose: () => {
      for (const tex of all) {
        tex.dispose();
      }
    },
  };
}
