import * as THREE from 'three';

export interface HeatDomeFx {
  group: THREE.Group;
  update(elapsedSec: number, isActive: boolean, reducedMotion: boolean): void;
  dispose(): void;
}

export interface WinterFogEmitterFx {
  group: THREE.Group;
  update(
    elapsedSec: number,
    activeIntensity: number,
    originWorld: THREE.Vector3,
    radius: number,
    reducedMotion: boolean,
  ): void;
  dispose(): void;
}

export interface MoveArcInput {
  id: string;
  fromWorld: THREE.Vector3;
  toWorld: THREE.Vector3;
  colorHex: number;
  guestName: string;
  reason: 'rsvp' | 'thermal' | 'rebalance';
}

export interface MoveArcsFx {
  group: THREE.Group;
  sync(
    arcs: MoveArcInput[],
    startedAtMs: number | null,
    durationMs: number,
    persistent: boolean,
  ): void;
  update(nowMs: number, elapsedSec: number, reducedMotion: boolean): void;
  dispose(): void;
}

export interface ConflictTetherInput {
  id: string;
  fromWorld: THREE.Vector3;
  toWorld: THREE.Vector3;
  label: string;
  isResolved?: boolean;
}

export interface ConflictTethersFx {
  group: THREE.Group;
  sync(tethers: ConflictTetherInput[]): void;
  update(elapsedSec: number, reducedMotion: boolean): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Shared Math & Safety Helpers
// ---------------------------------------------------------------------------

function safeFinite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isValidVec3(v: THREE.Vector3 | null | undefined): v is THREE.Vector3 {
  return (
    v != null &&
    Number.isFinite(v.x) &&
    Number.isFinite(v.y) &&
    Number.isFinite(v.z)
  );
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Ensures a curve never collapses to zero length (which produces NaN Frenet frames in TubeGeometry).
 */
function buildSafeArcCurve(
  fromWorld: THREE.Vector3,
  toWorld: THREE.Vector3,
  minLift: number,
  distanceLiftScale: number,
  maxLift: number,
): THREE.QuadraticBezierCurve3 {
  const start = fromWorld.clone();
  const end = toWorld.clone();
  const dist = start.distanceTo(end);

  if (dist < 0.05) {
    end.x += 0.08;
    end.z += 0.08;
  }

  const lift = minLift + Math.min(maxLift, dist * distanceLiftScale);
  const mid = start.clone().lerp(end, 0.5);
  mid.y = Math.max(start.y, end.y) + lift;
  return new THREE.QuadraticBezierCurve3(start, mid, end);
}

// ---------------------------------------------------------------------------
// 1. Heater Volumetric Heat Dome & Thermal Ground Ring
// ---------------------------------------------------------------------------

const HEAT_DOME_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uMotion;
  varying vec3 vViewNormal;
  varying vec3 vViewPos;
  varying float vHeight;
  varying vec3 vLocalPos;
  varying float vIsPerspective;

  void main() {
    float normY = clamp(position.y / 2.65, 0.0, 1.0);
    float shimmerMask = smoothstep(0.06, 0.9, normY);

    float waveA = sin(position.x * 3.1 + uTime * 2.9) * cos(position.z * 2.8 - uTime * 2.2);
    float waveB = sin((position.x + position.z) * 4.4 - uTime * 3.6);
    float shimmer = (waveA * 0.65 + waveB * 0.35) * uMotion * shimmerMask;

    vec3 displaced = position;
    displaced.y += shimmer * 0.095;
    displaced.xz += normalize(position.xz + vec2(0.0001)) * (shimmer * 0.045);

    vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
    vViewNormal = normalize(normalMatrix * normal);
    vViewPos = mvPos.xyz;
    vHeight = normY;
    vLocalPos = displaced;
    vIsPerspective = projectionMatrix[2][3] == -1.0 ? 1.0 : 0.0;

    gl_Position = projectionMatrix * mvPos;
  }
`;

const HEAT_DOME_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform float uMotion;
  uniform vec3 uColorCore;
  uniform vec3 uColorMid;
  uniform vec3 uColorOuter;

  varying vec3 vViewNormal;
  varying vec3 vViewPos;
  varying float vHeight;
  varying vec3 vLocalPos;
  varying float vIsPerspective;

  void main() {
    if (uOpacity <= 0.002) discard;

    // Support both OrthographicCamera and PerspectiveCamera accurately
    vec3 viewDir = vIsPerspective > 0.5
      ? normalize(-vViewPos)
      : vec3(0.0, 0.0, 1.0);

    float ndotv = abs(dot(normalize(vViewNormal), viewDir));
    float fresnel = pow(1.0 - clamp(ndotv, 0.0, 1.0), 1.9);

    // Smooth ground fade so the dome blends softly into the winter lawn
    float groundFade = smoothstep(0.0, 0.18, vHeight);
    float apexFade = 1.0 - smoothstep(0.84, 1.0, vHeight) * 0.32;

    // Subtle rising convection shimmer bands
    float convection = 0.86 + 0.14 * sin(vHeight * 13.0 - uTime * 3.1 * uMotion + vLocalPos.x * 1.4);
    float breath = 0.92 + 0.08 * sin(uTime * 2.2 * uMotion);

    vec3 shellCol = mix(uColorOuter, uColorMid, smoothstep(0.0, 0.55, vHeight));
    vec3 finalCol = mix(shellCol, uColorCore, smoothstep(0.42, 0.95, vHeight) * 0.65 + (1.0 - fresnel) * 0.25);

    float alpha = clamp((fresnel * 0.42 + 0.12) * groundFade * apexFade * convection * breath * uOpacity, 0.0, 0.85);
    gl_FragColor = vec4(finalCol, alpha);
  }
`;

const HEAT_RING_VERT = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HEAT_RING_FRAG = /* glsl */ `
  uniform sampler2D uGlowMap;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uMotion;
  uniform vec3 uColorCore;
  uniform vec3 uColorMid;
  uniform vec3 uColorOuter;

  varying vec2 vUv;

  void main() {
    if (uOpacity <= 0.002) discard;

    vec2 centered = vUv - 0.5;
    float dist = length(centered) * 2.0; // 0 at center, 1 at edge
    if (dist >= 1.0) discard;

    vec4 texGlow = texture2D(uGlowMap, vUv);

    // Core thermal pool falloff + outer Fresnel perimeter ring
    float pool = exp(-dist * dist * 3.6);
    float outerRing = exp(-pow((dist - 0.78) * 11.5, 2.0));

    // Dual expanding thermal ripples
    float phaseA = fract(uTime * 0.42 * uMotion);
    float phaseB = fract(uTime * 0.42 * uMotion + 0.5);
    float rA = mix(0.16, 0.94, phaseA);
    float rB = mix(0.16, 0.94, phaseB);
    float waveA = exp(-pow((dist - rA) * 18.0, 2.0)) * (1.0 - phaseA);
    float waveB = exp(-pow((dist - rB) * 18.0, 2.0)) * (1.0 - phaseB);
    float waves = mix(outerRing * 0.65, waveA + waveB, uMotion);

    float edgeFade = 1.0 - smoothstep(0.84, 1.0, dist);
    vec3 col = mix(uColorOuter, uColorMid, pool);
    col = mix(col, uColorCore, clamp(pool * 0.75 + waves * 0.55, 0.0, 1.0));

    float intensity = (pool * 0.42 + texGlow.a * 0.22 + outerRing * 0.34 + waves * 0.48) * edgeFade * uOpacity;
    gl_FragColor = vec4(col, clamp(intensity * 0.68, 0.0, 0.82));
  }
`;

export function createHeaterHeatDomeFx(glowTexture: THREE.Texture): HeatDomeFx {
  const group = new THREE.Group();
  group.name = 'HeaterHeatDomeFx';

  const domeGeo = new THREE.SphereGeometry(2.65, 36, 20, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const domeMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uMotion: { value: 1 },
      uColorCore: { value: new THREE.Color(0xfde68a) },
      uColorMid: { value: new THREE.Color(0xf59e0b) },
      uColorOuter: { value: new THREE.Color(0xf2994a) },
    },
    vertexShader: HEAT_DOME_VERT,
    fragmentShader: HEAT_DOME_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });

  const domeMesh = new THREE.Mesh(domeGeo, domeMat);
  domeMesh.position.y = 0.02;
  domeMesh.scale.set(1.0, 0.86, 1.0);
  domeMesh.renderOrder = 4;
  group.add(domeMesh);

  const ringGeo = new THREE.PlaneGeometry(6.2, 6.2);
  const ringMat = new THREE.ShaderMaterial({
    uniforms: {
      uGlowMap: { value: glowTexture },
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uMotion: { value: 1 },
      uColorCore: { value: new THREE.Color(0xfde68a) },
      uColorMid: { value: new THREE.Color(0xf59e0b) },
      uColorOuter: { value: new THREE.Color(0xf2994a) },
    },
    vertexShader: HEAT_RING_VERT,
    fragmentShader: HEAT_RING_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.position.y = 0.026;
  ringMesh.renderOrder = 3;
  group.add(ringMesh);

  let currentOpacity = 0;
  let lastElapsed = 0;
  let hasInitialized = false;
  let isDisposed = false;

  return {
    group,
    update(elapsedSec: number, isActive: boolean, reducedMotion: boolean): void {
      if (isDisposed) return;
      const t = safeFinite(elapsedSec, lastElapsed);
      const dt = clamp(Math.abs(t - lastElapsed), 0, 0.12);
      lastElapsed = t;

      const target = isActive ? 1 : 0;
      if (!hasInitialized || reducedMotion) {
        currentOpacity = target;
        hasInitialized = true;
      } else {
        const lerpRate = 1 - Math.exp(-dt * 5.5);
        currentOpacity += (target - currentOpacity) * lerpRate;
        if (Math.abs(target - currentOpacity) < 0.003) {
          currentOpacity = target;
        }
      }

      const motion = isActive && !reducedMotion ? 1 : 0;
      const animTime = reducedMotion ? 0 : t;

      domeMat.uniforms.uTime!.value = animTime;
      domeMat.uniforms.uOpacity!.value = currentOpacity;
      domeMat.uniforms.uMotion!.value = motion;

      ringMat.uniforms.uTime!.value = animTime;
      ringMat.uniforms.uOpacity!.value = currentOpacity;
      ringMat.uniforms.uMotion!.value = motion;

      group.visible = currentOpacity > 0.003;
    },
    dispose(): void {
      if (isDisposed) return;
      isDisposed = true;
      domeGeo.dispose();
      domeMat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
      group.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Winter Draught Fog Emitter (Instanced GPU Billboard Quads, <= 260)
// ---------------------------------------------------------------------------

const FOG_PARTICLE_COUNT = 220;

const WINTER_FOG_VERT = /* glsl */ `
  attribute vec4 aSeed; // x: phase, y: lane [-1..1], z: speedMul, w: sizeMul
  attribute vec3 aMeta; // x: spinRate, y: heightJitter, z: colorMix

  uniform float uTime;
  uniform float uIntensity;
  uniform vec3 uOrigin;
  uniform float uRadius;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vColorMix;

  void main() {
    vUv = uv;
    vColorMix = aMeta.z;

    float cycle = fract(aSeed.x + uTime * (0.085 * aSeed.z));
    float safeRadius = max(0.25, uRadius);

    // Fan gently outward from South Entrance (uOrigin) northward (-Z) into the lawn
    float spread = (0.16 + 0.84 * cycle) * safeRadius * 0.72;
    float swirlX = sin(cycle * 6.2831853 + aSeed.x * 11.3) * (0.35 + 0.42 * cycle);
    float swirlZ = cos(cycle * 4.7123889 + aSeed.y * 5.2) * 0.28;

    vec3 worldCenter = vec3(
      uOrigin.x + aSeed.y * spread + swirlX,
      max(0.06, uOrigin.y + 0.14 + sin(cycle * 3.1415926) * 0.38 + aMeta.y * 0.16),
      uOrigin.z - cycle * (safeRadius * 1.06) + swirlZ
    );

    float sizeScale = clamp(safeRadius / 5.5, 0.55, 1.45);
    float pSize = (1.35 + cycle * 1.95) * aSeed.w * sizeScale;

    float angle = aMeta.x * uTime + aSeed.x * 6.2831853;
    float ca = cos(angle);
    float sa = sin(angle);
    vec2 spun = vec2(
      position.x * ca - position.y * sa,
      position.x * sa + position.y * ca
    ) * pSize;

    vec4 mvCenter = modelViewMatrix * vec4(worldCenter, 1.0);
    mvCenter.xy += spun;
    gl_Position = projectionMatrix * mvCenter;

    float fadeIn = smoothstep(0.0, 0.18, cycle);
    float fadeOut = 1.0 - smoothstep(0.62, 1.0, cycle);
    vAlpha = fadeIn * fadeOut * uIntensity * 0.34;
  }
`;

const WINTER_FOG_FRAG = /* glsl */ `
  uniform sampler2D uFogMap;
  uniform vec3 uColorIce;
  uniform vec3 uColorFrost;
  uniform vec3 uColorCyan;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vColorMix;

  void main() {
    if (vAlpha <= 0.002) discard;

    vec4 tex = texture2D(uFogMap, vUv);
    float radial = smoothstep(0.5, 0.14, length(vUv - 0.5));
    float alpha = tex.a * radial * vAlpha;
    if (alpha <= 0.002) discard;

    vec3 col = mix(uColorIce, uColorFrost, smoothstep(0.0, 0.55, vColorMix));
    col = mix(col, uColorCyan, smoothstep(0.45, 1.0, vColorMix) * 0.65);

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.55));
  }
`;

export function createWinterFogEmitterFx(fogTexture: THREE.Texture): WinterFogEmitterFx {
  const group = new THREE.Group();
  group.name = 'WinterFogEmitterFx';

  const baseQuad = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = baseQuad.index ? baseQuad.index.clone() : null;
  geo.setAttribute('position', baseQuad.attributes.position!.clone());
  geo.setAttribute('uv', baseQuad.attributes.uv!.clone());
  baseQuad.dispose();

  const seeds = new Float32Array(FOG_PARTICLE_COUNT * 4);
  const metas = new Float32Array(FOG_PARTICLE_COUNT * 3);
  const rng = createRng(7419);

  for (let i = 0; i < FOG_PARTICLE_COUNT; i++) {
    const sIdx = i * 4;
    seeds[sIdx] = (i / FOG_PARTICLE_COUNT + rng() * 0.07) % 1;
    seeds[sIdx + 1] = rng() * 2 - 1;
    seeds[sIdx + 2] = 0.72 + rng() * 0.65;
    seeds[sIdx + 3] = 0.75 + rng() * 0.62;

    const mIdx = i * 3;
    metas[mIdx] = (rng() - 0.5) * 0.48;
    metas[mIdx + 1] = rng();
    metas[mIdx + 2] = rng();
  }

  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(metas, 3));
  geo.instanceCount = FOG_PARTICLE_COUNT;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFogMap: { value: fogTexture },
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uOrigin: { value: new THREE.Vector3(0, 0, 8.5) },
      uRadius: { value: 6.0 },
      uColorIce: { value: new THREE.Color(0xdceffa) },
      uColorFrost: { value: new THREE.Color(0xe9f6ff) },
      uColorCyan: { value: new THREE.Color(0xbae6fd) },
    },
    vertexShader: WINTER_FOG_VERT,
    fragmentShader: WINTER_FOG_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  group.add(mesh);

  let currentIntensity = 0;
  let lastElapsed = 0;
  let hasInitialized = false;
  let isDisposed = false;

  return {
    group,
    update(
      elapsedSec: number,
      activeIntensity: number,
      originWorld: THREE.Vector3,
      radius: number,
      reducedMotion: boolean,
    ): void {
      if (isDisposed) return;

      const t = safeFinite(elapsedSec, lastElapsed);
      const dt = clamp(Math.abs(t - lastElapsed), 0, 0.12);
      lastElapsed = t;

      const safeRadius = safeFinite(radius, 0);
      const rawIntensity = safeRadius > 0.05 ? clamp(safeFinite(activeIntensity, 0), 0, 1.5) : 0;

      if (!hasInitialized || reducedMotion) {
        currentIntensity = rawIntensity;
        hasInitialized = true;
      } else {
        const lerpRate = 1 - Math.exp(-dt * 4.5);
        currentIntensity += (rawIntensity - currentIntensity) * lerpRate;
        if (Math.abs(rawIntensity - currentIntensity) < 0.003) {
          currentIntensity = rawIntensity;
        }
      }

      if (isValidVec3(originWorld)) {
        (mat.uniforms.uOrigin!.value as THREE.Vector3).copy(originWorld);
      }
      mat.uniforms.uRadius!.value = Math.max(0.25, safeRadius);
      mat.uniforms.uIntensity!.value = currentIntensity;
      mat.uniforms.uTime!.value = reducedMotion ? 0 : t;

      group.visible = currentIntensity > 0.003 && safeRadius > 0.05;
    },
    dispose(): void {
      if (isDisposed) return;
      isDisposed = true;
      geo.dispose();
      mat.dispose();
      group.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Parabolic Move Arcs + Energy Pulse & Riding Particle Trail
// ---------------------------------------------------------------------------

const MOVE_ARC_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vViewNormal;
  varying vec3 vViewPos;
  varying float vIsPerspective;

  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewNormal = normalize(normalMatrix * normal);
    vViewPos = mvPos.xyz;
    vIsPerspective = projectionMatrix[2][3] == -1.0 ? 1.0 : 0.0;
    gl_Position = projectionMatrix * mvPos;
  }
`;

const MOVE_ARC_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uProgress;
  uniform float uOpacity;
  uniform float uPersistent;
  uniform float uReducedMotion;
  uniform float uIsHalo;
  uniform vec3 uColorBase;
  uniform vec3 uColorHighlight;

  varying vec2 vUv;
  varying vec3 vViewNormal;
  varying vec3 vViewPos;
  varying float vIsPerspective;

  void main() {
    if (uOpacity <= 0.002) discard;

    vec3 viewDir = vIsPerspective > 0.5
      ? normalize(-vViewPos)
      : vec3(0.0, 0.0, 1.0);
    float ndotv = abs(dot(normalize(vViewNormal), viewDir));
    float coreProfile = pow(clamp(ndotv, 0.0, 1.0), uIsHalo > 0.5 ? 0.8 : 1.15);

    float s = vUv.x;
    float endTaper = smoothstep(0.0, 0.06, s) * smoothstep(1.0, 0.94, s);

    // Animated dash / energy wave along curve
    float flowSpeed = mix(1.35, 0.0, uReducedMotion);
    float dashPhase = fract(s * 6.5 - uTime * flowSpeed);
    float dashWave = smoothstep(0.08, 0.25, dashPhase) * (1.0 - smoothstep(0.62, 0.85, dashPhase));
    float dashBoost = mix(0.45 + 0.55 * dashWave, 0.82, uReducedMotion);

    float progressMask = 1.0;
    float headPulse = 0.0;
    if (uPersistent < 0.5) {
      float revealed = 1.0 - smoothstep(uProgress - 0.04, uProgress + 0.02, s);
      float trailFade = smoothstep(max(0.0, uProgress - 0.65), uProgress, s);
      progressMask = revealed * mix(0.28, 1.0, trailFade);
      headPulse = exp(-pow((s - uProgress) * 14.0, 2.0));
    } else {
      headPulse = dashWave * 0.45;
    }

    vec3 col = mix(uColorBase, uColorHighlight, clamp(headPulse + coreProfile * 0.45, 0.0, 1.0));
    float baseAlpha = uIsHalo > 0.5 ? 0.34 : 0.86;
    float alpha = baseAlpha * coreProfile * endTaper * dashBoost * progressMask * uOpacity;
    if (alpha <= 0.002) discard;

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  }
`;

interface BuiltMoveArc {
  curve: THREE.QuadraticBezierCurve3;
  stagger: number;
  tubeMesh: THREE.Mesh;
  tubeMat: THREE.ShaderMaterial;
  haloMesh: THREE.Mesh;
  haloMat: THREE.ShaderMaterial;
  headSprite: THREE.Sprite;
  embers: THREE.Sprite[];
}

export function createMoveArcsFx(glowTexture: THREE.Texture): MoveArcsFx {
  const group = new THREE.Group();
  group.name = 'MoveArcsFx';

  let builtArcs: BuiltMoveArc[] = [];
  let activeStartedAtMs: number | null = null;
  let activeDurationMs = 1400;
  let activePersistent = false;
  let isDisposed = false;

  const tmpPos = new THREE.Vector3();

  function clearArcs(): void {
    for (const item of builtArcs) {
      item.tubeMesh.geometry.dispose();
      item.tubeMat.dispose();
      item.haloMesh.geometry.dispose();
      item.haloMat.dispose();
      (item.headSprite.material as THREE.SpriteMaterial).dispose();
      for (const ember of item.embers) {
        (ember.material as THREE.SpriteMaterial).dispose();
      }
      group.remove(item.tubeMesh);
      group.remove(item.haloMesh);
      group.remove(item.headSprite);
      for (const ember of item.embers) {
        group.remove(ember);
      }
    }
    builtArcs = [];
  }

  return {
    group,
    sync(
      arcs: MoveArcInput[],
      startedAtMs: number | null,
      durationMs: number,
      persistent: boolean,
    ): void {
      if (isDisposed) return;

      clearArcs();
      activeStartedAtMs =
        startedAtMs !== null && Number.isFinite(startedAtMs) ? startedAtMs : null;
      activeDurationMs = Math.max(1, safeFinite(durationMs, 1400));
      activePersistent = Boolean(persistent);

      if (!Array.isArray(arcs) || arcs.length === 0) {
        group.visible = false;
        return;
      }

      const validArcs = arcs.filter(
        (a) => a && isValidVec3(a.fromWorld) && isValidVec3(a.toWorld),
      );
      if (validArcs.length === 0) {
        group.visible = false;
        return;
      }

      const total = validArcs.length;
      for (let i = 0; i < total; i++) {
        const arc = validArcs[i]!;
        const curve = buildSafeArcCurve(arc.fromWorld, arc.toWorld, 1.8, 0.25, 4.2);

        const resolvedHex =
          typeof arc.colorHex === 'number' &&
          Number.isFinite(arc.colorHex) &&
          arc.colorHex > 0
            ? arc.colorHex
            : 0xf59e0b;
        const baseColor = new THREE.Color(resolvedHex);
        const highlightColor = new THREE.Color(0xfde047).lerp(baseColor, 0.22);

        const tubeGeo = new THREE.TubeGeometry(curve, 36, 0.068, 8, false);
        const tubeMat = new THREE.ShaderMaterial({
          uniforms: {
            uTime: { value: 0 },
            uProgress: { value: 1 },
            uOpacity: { value: 0 },
            uPersistent: { value: activePersistent ? 1 : 0 },
            uReducedMotion: { value: 0 },
            uIsHalo: { value: 0 },
            uColorBase: { value: baseColor.clone() },
            uColorHighlight: { value: highlightColor.clone() },
          },
          vertexShader: MOVE_ARC_VERT,
          fragmentShader: MOVE_ARC_FRAG,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
        tubeMesh.renderOrder = 8;
        group.add(tubeMesh);

        const haloGeo = new THREE.TubeGeometry(curve, 36, 0.145, 8, false);
        const haloMat = new THREE.ShaderMaterial({
          uniforms: {
            uTime: { value: 0 },
            uProgress: { value: 1 },
            uOpacity: { value: 0 },
            uPersistent: { value: activePersistent ? 1 : 0 },
            uReducedMotion: { value: 0 },
            uIsHalo: { value: 1 },
            uColorBase: { value: baseColor.clone() },
            uColorHighlight: { value: highlightColor.clone() },
          },
          vertexShader: MOVE_ARC_VERT,
          fragmentShader: MOVE_ARC_FRAG,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const haloMesh = new THREE.Mesh(haloGeo, haloMat);
        haloMesh.renderOrder = 7;
        group.add(haloMesh);

        const headMat = new THREE.SpriteMaterial({
          map: glowTexture,
          color: highlightColor,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const headSprite = new THREE.Sprite(headMat);
        headSprite.scale.set(1.25, 1.25, 1);
        headSprite.renderOrder = 9;
        group.add(headSprite);

        const embers: THREE.Sprite[] = [];
        for (let e = 0; e < 3; e++) {
          const eMat = new THREE.SpriteMaterial({
            map: glowTexture,
            color: baseColor,
            transparent: true,
            opacity: 0,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          });
          const ember = new THREE.Sprite(eMat);
          ember.scale.setScalar(0.76 - e * 0.16);
          ember.renderOrder = 9;
          group.add(ember);
          embers.push(ember);
        }

        builtArcs.push({
          curve,
          stagger: total > 1 ? (i / (total - 1)) * 0.24 : 0,
          tubeMesh,
          tubeMat,
          haloMesh,
          haloMat,
          headSprite,
          embers,
        });
      }

      group.visible = true;
    },

    update(nowMs: number, elapsedSec: number, reducedMotion: boolean): void {
      if (isDisposed || builtArcs.length === 0) {
        group.visible = false;
        return;
      }

      const safeNow = safeFinite(nowMs, 0);
      const safeElapsed = safeFinite(elapsedSec, 0);
      const animTime = reducedMotion ? 0 : safeElapsed;

      let globalProgress = 1;
      let fadeEnvelope = 1;

      if (!activePersistent) {
        if (activeStartedAtMs === null) {
          group.visible = false;
          return;
        }
        const elapsedSinceStart = Math.max(0, safeNow - activeStartedAtMs);
        globalProgress = reducedMotion
          ? 1
          : clamp(elapsedSinceStart / activeDurationMs, 0, 1);
        fadeEnvelope = reducedMotion
          ? 1
          : elapsedSinceStart > activeDurationMs
            ? clamp(1 - (elapsedSinceStart - activeDurationMs) / 450, 0, 1)
            : 1;
      }

      if (fadeEnvelope <= 0.002) {
        group.visible = false;
        return;
      }
      group.visible = true;

      for (const item of builtArcs) {
        const localU = activePersistent
          ? reducedMotion
            ? 0.78
            : (safeElapsed * 0.44 + item.stagger * 1.8) % 1
          : clamp((globalProgress - item.stagger) / Math.max(0.1, 1 - item.stagger * 0.85), 0, 1);

        const introFade = activePersistent ? 1 : smoothStep01(0, 0.08, localU);
        const opacity = fadeEnvelope * introFade;

        for (const mat of [item.tubeMat, item.haloMat]) {
          mat.uniforms.uTime!.value = animTime;
          mat.uniforms.uProgress!.value = localU;
          mat.uniforms.uOpacity!.value = opacity;
          mat.uniforms.uPersistent!.value = activePersistent ? 1 : 0;
          mat.uniforms.uReducedMotion!.value = reducedMotion ? 1 : 0;
        }

        item.curve.getPoint(localU, tmpPos);
        item.headSprite.position.copy(tmpPos);
        (item.headSprite.material as THREE.SpriteMaterial).opacity =
          (activePersistent ? 0.75 : 0.96) * opacity;

        for (let e = 0; e < item.embers.length; e++) {
          const ember = item.embers[e]!;
          const et = Math.max(0, localU - (e + 1) * 0.045);
          item.curve.getPoint(et, tmpPos);
          ember.position.copy(tmpPos);
          (ember.material as THREE.SpriteMaterial).opacity =
            (0.78 - e * 0.19) * opacity * (activePersistent ? 0.7 : 1);
        }
      }
    },

    dispose(): void {
      if (isDisposed) return;
      isDisposed = true;
      clearArcs();
      group.clear();
    },
  };
}

function smoothStep01(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// 4. Conflict Tethers (Crimson / Emerald Dashed 3D Arc + High-DPI Pill)
// ---------------------------------------------------------------------------

const CONFLICT_TETHER_VERT = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CONFLICT_TETHER_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uMotion;
  uniform float uIsResolved;
  uniform float uDashCount;
  uniform vec3 uColorPrimary;
  uniform vec3 uColorGlow;

  varying vec2 vUv;

  void main() {
    float s = vUv.x;
    float endFade = smoothstep(0.0, 0.05, s) * smoothstep(1.0, 0.95, s);

    float speed = mix(0.85, 0.25, uIsResolved) * uMotion;
    float phase = fract(s * uDashCount - uTime * speed);
    float dash = smoothstep(0.06, 0.14, phase) * (1.0 - smoothstep(0.54, 0.64, phase));
    if (dash <= 0.01) discard;

    float pulse = mix(
      0.78 + 0.22 * sin(uTime * 4.2 * uMotion),
      0.92,
      uIsResolved
    );

    // Soft radial glow across tube circumference
    float radial = 0.6 + 0.4 * sin(vUv.y * 3.1415926);
    vec3 col = mix(uColorPrimary, uColorGlow, dash * 0.45);
    float alpha = dash * endFade * pulse * radial * mix(0.95, 0.78, uIsResolved);

    gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
  }
`;

function createPillSpriteTexture(
  label: string,
  isResolved: boolean,
): { texture: THREE.CanvasTexture | null; aspect: number } {
  const cleanLabel = label.trim() || (isResolved ? 'Resolved' : 'Conflict');

  if (typeof document === 'undefined') {
    return { texture: null, aspect: 4.5 };
  }

  const dpr = 2;
  const heightPx = 42;
  const fontSpec = '700 18px Inter, ui-sans-serif, system-ui, -apple-system, sans-serif';

  const probeCanvas = document.createElement('canvas');
  const probeCtx = probeCanvas.getContext('2d');
  if (!probeCtx) {
    return { texture: null, aspect: 4.5 };
  }
  probeCtx.font = fontSpec;
  const textWidth = Math.ceil(probeCtx.measureText(cleanLabel).width);
  const widthPx = clamp(textWidth + 56, 150, 480);

  probeCanvas.width = widthPx * dpr;
  probeCanvas.height = heightPx * dpr;

  const ctx = probeCanvas.getContext('2d');
  if (!ctx) {
    return { texture: null, aspect: 4.5 };
  }

  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, widthPx, heightPx);

  const pad = 2;
  const pillW = widthPx - pad * 2;
  const pillH = heightPx - pad * 2;
  const radius = pillH / 2;

  // High-contrast frosted dark pill background so label stays legible over snow, lawn, and tables
  ctx.fillStyle = isResolved ? 'rgba(6, 38, 28, 0.92)' : 'rgba(28, 10, 18, 0.92)';
  ctx.strokeStyle = isResolved ? '#10B981' : '#E11D48';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(pad, pad, pillW, pillH, radius);
  ctx.fill();
  ctx.stroke();

  // Status indicator dot on left
  const dotX = pad + 18;
  const dotY = heightPx / 2;
  ctx.fillStyle = isResolved ? '#34D399' : '#EF4444';
  ctx.beginPath();
  ctx.arc(dotX, dotY, 5, 0, Math.PI * 2);
  ctx.fill();

  // Crisp label text
  ctx.font = fontSpec;
  ctx.fillStyle = isResolved ? '#ECFDF5' : '#FFF1F2';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(cleanLabel, dotX + 12, dotY + 0.5, widthPx - (dotX + 24));

  const texture = new THREE.CanvasTexture(probeCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;

  return { texture, aspect: widthPx / heightPx };
}

interface BuiltTether {
  signature: string;
  tubeMesh: THREE.Mesh;
  tubeMat: THREE.ShaderMaterial;
  pillSprite: THREE.Sprite;
  pillTexture: THREE.CanvasTexture | null;
}

function buildTetherSignature(t: ConflictTetherInput): string {
  const r = t.isResolved ? 1 : 0;
  return `${t.id}|${t.fromWorld.x.toFixed(3)},${t.fromWorld.y.toFixed(3)},${t.fromWorld.z.toFixed(3)}|${t.toWorld.x.toFixed(3)},${t.toWorld.y.toFixed(3)},${t.toWorld.z.toFixed(3)}|${t.label}|${r}`;
}

export function createConflictTethersFx(): ConflictTethersFx {
  const group = new THREE.Group();
  group.name = 'ConflictTethersFx';

  let builtTethers: BuiltTether[] = [];
  let lastListSignature = '';
  let isDisposed = false;

  function clearTethers(): void {
    for (const item of builtTethers) {
      item.tubeMesh.geometry.dispose();
      item.tubeMat.dispose();
      (item.pillSprite.material as THREE.SpriteMaterial).dispose();
      item.pillTexture?.dispose();
      group.remove(item.tubeMesh);
      group.remove(item.pillSprite);
    }
    builtTethers = [];
    lastListSignature = '';
  }

  return {
    group,
    sync(tethers: ConflictTetherInput[]): void {
      if (isDisposed) return;

      if (!Array.isArray(tethers) || tethers.length === 0) {
        clearTethers();
        group.visible = false;
        return;
      }

      const validTethers = tethers.filter(
        (t) => t && isValidVec3(t.fromWorld) && isValidVec3(t.toWorld),
      );

      if (validTethers.length === 0) {
        clearTethers();
        group.visible = false;
        return;
      }

      const nextSignature = validTethers.map(buildTetherSignature).join(';;');
      if (nextSignature === lastListSignature) {
        group.visible = true;
        return;
      }

      clearTethers();
      lastListSignature = nextSignature;

      for (const tether of validTethers) {
        const isResolved = Boolean(tether.isResolved);
        const curve = buildSafeArcCurve(tether.fromWorld, tether.toWorld, 0.85, 0.16, 2.6);
        const arcLength = Math.max(0.5, curve.getLength());
        const dashCount = clamp(Math.round(arcLength * 1.9), 4, 24);

        const primaryCol = new THREE.Color(isResolved ? 0x10b981 : 0xe11d48);
        const glowCol = new THREE.Color(isResolved ? 0x6ee7b7 : 0xef4444);

        const tubeGeo = new THREE.TubeGeometry(curve, 36, 0.036, 6, false);
        const tubeMat = new THREE.ShaderMaterial({
          uniforms: {
            uTime: { value: 0 },
            uMotion: { value: 1 },
            uIsResolved: { value: isResolved ? 1 : 0 },
            uDashCount: { value: dashCount },
            uColorPrimary: { value: primaryCol },
            uColorGlow: { value: glowCol },
          },
          vertexShader: CONFLICT_TETHER_VERT,
          fragmentShader: CONFLICT_TETHER_FRAG,
          transparent: true,
          depthWrite: false,
          blending: THREE.NormalBlending,
        });

        const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
        tubeMesh.renderOrder = 10;
        group.add(tubeMesh);

        const { texture: pillTexture, aspect } = createPillSpriteTexture(
          tether.label ?? '',
          isResolved,
        );
        const pillMat = new THREE.SpriteMaterial({
          map: pillTexture ?? undefined,
          transparent: true,
          opacity: pillTexture ? 1 : 0,
          depthTest: false,
          depthWrite: false,
        });
        const pillSprite = new THREE.Sprite(pillMat);
        const worldHeight = 0.48;
        pillSprite.scale.set(worldHeight * aspect, worldHeight, 1);

        const apex = curve.getPoint(0.5);
        pillSprite.position.set(apex.x, apex.y + 0.36, apex.z);
        pillSprite.renderOrder = 12;
        group.add(pillSprite);

        builtTethers.push({
          signature: buildTetherSignature(tether),
          tubeMesh,
          tubeMat,
          pillSprite,
          pillTexture,
        });
      }

      group.visible = true;
    },

    update(elapsedSec: number, reducedMotion: boolean): void {
      if (isDisposed || builtTethers.length === 0) {
        group.visible = false;
        return;
      }

      const t = safeFinite(elapsedSec, 0);
      const motion = reducedMotion ? 0 : 1;
      const animTime = reducedMotion ? 0 : t;

      for (const item of builtTethers) {
        item.tubeMat.uniforms.uTime!.value = animTime;
        item.tubeMat.uniforms.uMotion!.value = motion;
      }
      group.visible = true;
    },

    dispose(): void {
      if (isDisposed) return;
      isDisposed = true;
      clearTethers();
      group.clear();
    },
  };
}
