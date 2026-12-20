import { useEffect, useRef } from 'react';

interface SnowfallOverlayProps {
  enabled: boolean;
}

interface SnowflakeParticle {
  x: number;
  y: number;
  radius: number;
  layer: 0 | 1 | 2;
  speedY: number;
  driftX: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  alpha: number;
  isCrystal: boolean;
  angle: number;
  spin: number;
}

/**
 * Deterministic Mulberry32 PRNG so snowfall layout stays consistent without Math.random().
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

function computeFlakeCount(width: number, height: number): number {
  return Math.min(180, Math.max(48, Math.round((width * height) / 14500)));
}

function buildParticles(width: number, height: number): SnowflakeParticle[] {
  const count = computeFlakeCount(width, height);
  const rng = createRng(20261219);
  const list: SnowflakeParticle[] = [];

  for (let i = 0; i < count; i++) {
    const roll = rng();
    const layer: 0 | 1 | 2 = roll < 0.52 ? 0 : roll < 0.86 ? 1 : 2;
    const isCrystal = layer === 2 && i % 2 === 0;

    const radius =
      layer === 0
        ? 1.0 + rng() * 0.9
        : layer === 1
          ? 2.0 + rng() * 1.4
          : isCrystal
            ? 4.2 + rng() * 2.0
            : 3.4 + rng() * 1.8;

    const speedY =
      layer === 0
        ? 18 + rng() * 14
        : layer === 1
          ? 28 + rng() * 20
          : 40 + rng() * 24;

    list.push({
      x: rng() * width,
      y: rng() * height,
      radius,
      layer,
      speedY,
      driftX: (rng() - 0.35) * (layer === 0 ? 6 : 12),
      swayAmp: layer === 0 ? 6 + rng() * 6 : 10 + rng() * 14,
      swayFreq: 0.45 + rng() * 0.65,
      phase: rng() * Math.PI * 2,
      alpha:
        layer === 0
          ? 0.42 + rng() * 0.28
          : layer === 1
            ? 0.62 + rng() * 0.26
            : 0.72 + rng() * 0.22,
      isCrystal,
      angle: rng() * Math.PI * 2,
      spin: (rng() - 0.5) * 0.85,
    });
  }

  return list;
}

function drawCrystalFlake(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  angle: number,
  alpha: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
  ctx.shadowColor = 'rgba(56, 189, 248, 0.55)';
  ctx.shadowBlur = 4;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1, r * 0.2);

  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate((i / 6) * Math.PI * 2);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -r);
    ctx.stroke();

    const branchY = -r * 0.6;
    const arm = r * 0.32;
    ctx.beginPath();
    ctx.moveTo(-arm * 0.7, branchY - arm * 0.55);
    ctx.lineTo(0, branchY);
    ctx.lineTo(arm * 0.7, branchY - arm * 0.55);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

/**
 * Full-viewport LeetCode-style ambient winter snowfall canvas (`pointer-events-none`).
 * Respects `prefers-reduced-motion`, tab visibility, and `devicePixelRatio` <= 2.
 */
export function SnowfallOverlay({ enabled }: SnowfallOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!enabled) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    const motionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let reducedMotion = motionQuery?.matches ?? false;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let particles = buildParticles(width, height);
    let rafId: number | null = null;
    let lastTime = performance.now();
    let elapsed = 0;

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      particles = buildParticles(width, height);
    };

    const drawFrame = (dtSec: number) => {
      ctx.clearRect(0, 0, width, height);

      for (const p of particles) {
        if (!reducedMotion && dtSec > 0) {
          p.y += p.speedY * dtSec;
          p.x += (p.driftX + Math.sin(elapsed * p.swayFreq + p.phase) * p.swayAmp) * dtSec;
          p.angle += p.spin * dtSec;

          if (p.y - p.radius > height + 8) {
            p.y = -p.radius - 6;
            p.x = ((p.x % width) + width) % width;
          }
          if (p.x > width + 12) p.x = -10;
          if (p.x < -12) p.x = width + 10;
        }

        if (p.isCrystal) {
          drawCrystalFlake(ctx, p.x, p.y, p.radius, p.angle, p.alpha);
        } else if (p.layer === 0) {
          ctx.fillStyle = `rgba(255, 255, 255, ${p.alpha})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Soft white core with subtle glacial blue edge so snow pops on both glass & dark turf
          ctx.save();
          ctx.fillStyle = `rgba(255, 255, 255, ${p.alpha})`;
          ctx.shadowColor = 'rgba(56, 189, 248, 0.42)';
          ctx.shadowBlur = p.layer === 2 ? 6 : 3;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    };

    const tick = (now: number) => {
      if (document.hidden || reducedMotion) {
        rafId = null;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      elapsed += dt;
      drawFrame(dt);
      rafId = window.requestAnimationFrame(tick);
    };

    const startOrStop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (reducedMotion) {
        drawFrame(0);
      } else if (!document.hidden) {
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const handleVisibilityChange = () => {
      startOrStop();
    };

    const handleMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      startOrStop();
    };

    resize();
    startOrStop();

    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    motionQuery?.addEventListener('change', handleMotionChange);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      motionQuery?.removeEventListener('change', handleMotionChange);
    };
  }, [enabled]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="snowfall-overlay"
      aria-hidden="true"
      style={{ pointerEvents: 'none' }}
      className="no-print pointer-events-none fixed inset-0 z-50 select-none"
    />
  );
}
