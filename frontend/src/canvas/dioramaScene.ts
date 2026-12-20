import {
  getEffectiveCapacity,
  type EventState,
  type Guest,
  type Heater,
  type Table,
  type Violation,
} from '@shaadi/core-solver';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  createConflictTethersFx,
  createHeaterHeatDomeFx,
  createMoveArcsFx,
  createWinterFogEmitterFx,
  type ConflictTetherInput,
  type ConflictTethersFx,
  type HeatDomeFx,
  type MoveArcInput,
  type MoveArcsFx,
  type WinterFogEmitterFx,
} from './dioramaShaders';
import {
  createDioramaTextures,
  createGroundDecalTexture,
  type DioramaTexturePack,
} from './dioramaTextures';
import {
  buildHeatmapCacheKey,
  classifyTableSemantics,
  isElderOrInfantGuest,
  MAX_ZOOM,
  MIN_ZOOM,
  paintHeatmapToCanvas,
  VENUE_BOUNDS,
  type HeatmapOverlayMode,
  type SemanticTableCategory,
} from './isoMath';
import type { HeaterOutageState, MoveAnimationState } from './renderer25D';

export interface DioramaInputState {
  event: EventState;
  selectedTableId: string | null;
  selectedGuestId: string | null;
  highlightedTableId: string | null;
  activeMoveAnimation: MoveAnimationState | null;
  lastHeaterOutage: HeaterOutageState | null;
  heatmapMode?: HeatmapOverlayMode;
  moveDiffOverlayActive?: boolean;
}

export interface DioramaHoverHit {
  kind: 'table' | 'heater';
  id: string;
  screenX: number;
  screenY: number;
}

export interface ProjectedLabel {
  id: string;
  text: string;
  tone: 'landmark' | 'aisle' | 'identity' | 'selected' | 'crimson' | 'amber' | 'cyan';
  x: number;
  y: number;
  visible: boolean;
}

export interface DioramaCallbacks {
  onFps?: (fps: number) => void;
  onZoomChange?: (zoomPct: number) => void;
  onHoverChange?: (hit: DioramaHoverHit | null) => void;
  onTableSelect?: (tableId: string | null) => void;
  onHeaterToggle?: (heaterId: string) => void;
  onProjectedLabels?: (labels: ProjectedLabel[]) => void;
  onContextLost?: () => void;
}

const WORLD_CENTER_X = VENUE_BOUNDS.width / 2; // 12
const WORLD_CENTER_Z = VENUE_BOUNDS.height / 2; // 9
const DESKTOP_BREAKPOINT_PX = 1024;
const DEFAULT_RIGHT_PANEL_RESERVE_PX = 356;

const MAX_TABLES = 64;
const MAX_CHAIRS = 640;
const MAX_PLATES = 640;
const MAX_GUESTS = 640;
const MAX_LOCKS = 640;

const SEMANTIC_CATEGORIES: readonly SemanticTableCategory[] = [
  'elder_vip',
  'accessible',
  'bride',
  'groom_mutual',
  'frozen',
  'disabled',
];

function gridToWorld(gx: number, gy: number, gz = 0, target = new THREE.Vector3()): THREE.Vector3 {
  return target.set(gx - WORLD_CENTER_X, gz, gy - WORLD_CENTER_Z);
}

function guestMarkerColor(guest: Guest): number {
  if (guest.tags.includes('wheelchair')) return 0x0e9bb0; // Peacock Teal
  if (guest.ageGroup === 'elder' || guest.tags.includes('elderly')) return 0xd9822b; // Warm Marigold
  if (guest.tags.includes('vip')) return 0xb83280; // Royal Berry VIP
  if (guest.ageGroup === 'infant' || guest.tags.includes('infant')) return 0x16805a; // Emerald
  if (guest.ageGroup === 'child' || guest.tags.includes('kid')) return 0x6d4fc2; // Soft Amethyst
  return 0xf1ede4; // Warm Ivory
}

const GENERAL_ATTIRE_PALETTE = [
  0x7c2d3b, // Deep Burgundy Sherwani / Lehenga
  0x1e3a5f, // Midnight Royal Blue
  0x9a5b25, // Antique Copper Silk
  0x365b4c, // Sage Emerald
  0x8b4a5e, // Rosewood Silk
  0xd6cbb8, // Champagne Ivory
  0x4f3a65, // Mulberry Velvet
];

const HAIR_CROWN_PALETTE = [0x241914, 0x33221a, 0x422d22, 0x2c201a];
const ELDER_HAIR_PALETTE = [0xc8cdd4, 0xb8bec8, 0xd8dce2];

function hashStringDeterministic(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function guestAttireColor(guest: Guest): number {
  if (guest.tags.includes('wheelchair')) return 0x147d8f;
  if (guest.tags.includes('vip')) return 0x8f2454;
  if (guest.ageGroup === 'elder' || guest.tags.includes('elderly')) return 0xc77d32;
  if (guest.ageGroup === 'infant' || guest.tags.includes('infant')) return 0x388563;
  if (guest.ageGroup === 'child' || guest.tags.includes('kid')) return 0x604c96;
  const idx = hashStringDeterministic(guest.id) % GENERAL_ATTIRE_PALETTE.length;
  return GENERAL_ATTIRE_PALETTE[idx] ?? 0x7c2d3b;
}

function guestHairColor(guest: Guest): number {
  const h = hashStringDeterministic(guest.id);
  if (guest.ageGroup === 'elder' || guest.tags.includes('elderly')) {
    return ELDER_HAIR_PALETTE[h % ELDER_HAIR_PALETTE.length] ?? 0xc8cdd4;
  }
  return HAIR_CROWN_PALETTE[h % HAIR_CROWN_PALETTE.length] ?? 0x241914;
}

function tableCategoryAccentColor(category: SemanticTableCategory): number {
  switch (category) {
    case 'elder_vip':
      return 0xd9822b;
    case 'accessible':
      return 0x17869a;
    case 'bride':
      return 0xa83279;
    case 'groom_mutual':
      return 0xefe5d2;
    case 'frozen':
      return 0xa8d8f5;
    case 'disabled':
      return 0x64748b;
  }
}

function getHeaterDomeHex(isActive: boolean, isHovered: boolean): number {
  if (isActive) {
    return isHovered ? 0xfef08a : 0xd9a84e;
  }
  return isHovered ? 0x64748b : 0x334155;
}

function createSeededNoise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface FairyBulbEntry {
  basePos: THREE.Vector3;
  phase: number;
  halo: THREE.Sprite;
}

interface HeaterVisual {
  id: string;
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  burnerMat: THREE.MeshStandardMaterial;
  domeMat: THREE.MeshStandardMaterial;
  poleMat: THREE.MeshStandardMaterial;
  heatDomeFx: HeatDomeFx;
  lastIsActive: boolean;
}

interface SmokeParticle {
  sprite: THREE.Sprite;
  origin: THREE.Vector3;
  bornAt: number;
  durationMs: number;
  driftX: number;
  driftZ: number;
  spin: number;
}

interface CanopySwayEntry {
  geo: THREE.PlaneGeometry;
  basePos: Float32Array;
  amp: number;
  speed: number;
  phaseOffset: number;
}

interface TableMeta {
  id: string;
  table: Table;
  hitMesh: THREE.Mesh;
  worldPos: THREE.Vector3;
  occupantCount: number;
  effectiveCapacity: number;
  hasChilledAlert: boolean;
  hasConflictAlert: boolean;
  isFrozen: boolean;
  isSelected: boolean;
  isHighlighted: boolean;
  isHovered: boolean;
}

interface GroundDecalEntry {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
}

interface CameraTween {
  startTime: number;
  durationMs: number;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromZoom: number;
  toZoom: number;
}

export class ShaadiDioramaEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly envRenderTarget: THREE.WebGLRenderTarget;
  private readonly camera: THREE.OrthographicCamera;
  private readonly controls: OrbitControls;
  private readonly textures: DioramaTexturePack;
  private readonly callbacks: DioramaCallbacks;

  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();

  private viewportWidth = 960;
  private viewportHeight = 620;
  private rightInsetPx = DEFAULT_RIGHT_PANEL_RESERVE_PX;
  private baseHalfHeight = 12;
  // ~45 deg isometric tilt angle
  private readonly isoOffsetDir = new THREE.Vector3(0.68, 0.96, 0.68).normalize();
  private readonly cameraDistance = 48;
  private cameraTween: CameraTween | null = null;

  // Pointer & OrbitControls coordination with VenueCanvas.tsx
  private spaceDown = false;
  private isOrbitDragActive = false;

  // Ground decals & GPU heatmap plane
  private readonly groundDecals: GroundDecalEntry[] = [];
  private pointerGridPos: { x: number; y: number } | null = null;
  private heatmapCanvas!: HTMLCanvasElement;
  private heatmapTexture!: THREE.CanvasTexture;
  private heatmapMesh!: THREE.Mesh;
  private lastHeatmapKey = 'off';

  private rafId = 0;
  private isDisposed = false;
  private isRenderingFrame = false;
  private isVisible = true;
  private reducedMotion = false;
  private motionMediaQuery: MediaQueryList | null = null;
  private lastFramePerf = 0;
  private emaFps = 60;
  private lastFpsPublish = 0;

  // Dynamic groups & pools
  private readonly tableHitGroup = new THREE.Group();
  private readonly heaterGroup = new THREE.Group();
  private readonly smokeGroup = new THREE.Group();
  private readonly diffOverlayGroup = new THREE.Group();

  // Shader FX modules from dioramaShaders.ts
  private readonly winterFogFx: WinterFogEmitterFx;
  private readonly moveArcsFx: MoveArcsFx;
  private readonly conflictTethersFx: ConflictTethersFx;

  private readonly tableMetas = new Map<string, TableMeta>();
  private readonly heaterVisuals = new Map<string, HeaterVisual>();
  private readonly tableHitMeshes: THREE.Object3D[] = [];
  private readonly hitMeshes: THREE.Object3D[] = [];
  private readonly smokeParticles: SmokeParticle[] = [];
  private activeMoveAnimKey = '';
  private lastMoveDiffKey = '';
  private lastProcessedOutageAt = 0;

  // Diff arrowhead instanced overlay (paired with MoveArcsFx)
  private diffOverlayHeadMesh: THREE.InstancedMesh | null = null;
  private diffOverlayOriginMesh: THREE.InstancedMesh | null = null;
  private diffOverlayMat: THREE.MeshBasicMaterial | null = null;

  // Animated landmark references
  private readonly fairyBulbs: FairyBulbEntry[] = [];
  private fairyBulbsInstanced: THREE.InstancedMesh | null = null;
  private readonly canopySwayEntries: CanopySwayEntry[] = [];
  private mandapFlameMesh: THREE.Mesh | null = null;
  private mandapLight: THREE.PointLight | null = null;
  private djEqBars: THREE.Mesh[] = [];
  private djTurntables: THREE.Mesh[] = [];
  private djWaveRings: THREE.Mesh[] = [];
  private djZonePos = new THREE.Vector3(10.5, 0.03, 0);
  private djZoneRadius = 7.5;

  // Instanced table meshes (batched by SemanticTableCategory)
  private readonly tableTopInstanced = new Map<SemanticTableCategory, THREE.InstancedMesh>();
  private readonly tableSkirtInstanced = new Map<SemanticTableCategory, THREE.InstancedMesh>();
  private tableContactShadowsInstanced!: THREE.InstancedMesh;
  private tableUrnsInstanced!: THREE.InstancedMesh;
  private tableCenterpiecesInstanced!: THREE.InstancedMesh;
  private frozenIceRimInstanced!: THREE.InstancedMesh;
  private wcTableGlassRingInstanced!: THREE.InstancedMesh;
  private alertRingsInstanced!: THREE.InstancedMesh;

  // Selection, hover, highlight & drag-target rings
  private selectedRingMesh!: THREE.Mesh;
  private highlightedRingMesh!: THREE.Mesh;
  private hoveredRingMesh!: THREE.Mesh;
  private dragSnapGroup!: THREE.Group;
  private dragSnapOuterRing!: THREE.Mesh;
  private dragSnapInnerRing!: THREE.Mesh;
  private dragTargetTableId: string | null = null;

  // Shared chair/plate/guest instanced meshes
  private chairSeatsInstanced!: THREE.InstancedMesh;
  private chairCushionsInstanced!: THREE.InstancedMesh;
  private chairBacksInstanced!: THREE.InstancedMesh;
  private platesInstanced!: THREE.InstancedMesh;
  private guestBodiesInstanced!: THREE.InstancedMesh;
  private guestHeadsInstanced!: THREE.InstancedMesh;
  private guestDotsInstanced!: THREE.InstancedMesh;
  private lockPinsInstanced!: THREE.InstancedMesh;
  private wcChairRingsInstanced!: THREE.InstancedMesh;

  private guestDotCount = 0;
  private readonly guestDotPositions = new Float32Array(MAX_GUESTS * 3);
  private readonly guestDotScales = new Float32Array(MAX_GUESTS);

  // Alert ring animation cache
  private alertRingCount = 0;
  private readonly alertRingPositions = new Float32Array(MAX_TABLES * 3);

  // Shared reusable geometries & materials
  private tableHitGeo!: THREE.CylinderGeometry;
  private heaterBaseGeo!: THREE.CylinderGeometry;
  private heaterPoleGeo!: THREE.CylinderGeometry;
  private heaterBurnerGeo!: THREE.CylinderGeometry;
  private heaterDomeGeo!: THREE.BufferGeometry;
  private heaterHitGeo!: THREE.CylinderGeometry;
  private diffHeadGeo!: THREE.ConeGeometry;
  private diffOriginGeo!: THREE.SphereGeometry;

  private sharedBronzeMat!: THREE.MeshStandardMaterial;
  private sharedCenterpieceMat!: THREE.MeshStandardMaterial;
  private sharedHitMat!: THREE.MeshBasicMaterial;

  // Current input state
  private currentState: DioramaInputState | null = null;
  private hoveredTableId: string | null = null;
  private hoveredHeaterId: string | null = null;

  // Dynamic projected overlay anchors
  private conflictAnchors: Array<{
    id: string;
    text: string;
    tone: 'crimson' | 'amber';
    world: THREE.Vector3;
  }> = [];

  // Reusable math temporaries
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpPos2 = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpGroundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly tmpFogOrigin = new THREE.Vector3(0, 0.05, 8.5);
  private readonly tmpOrbitOffset = new THREE.Vector3();

  constructor(
    canvas: HTMLCanvasElement,
    initialWidth: number,
    initialHeight: number,
    callbacks: DioramaCallbacks = {},
  ) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      failIfMajorPerformanceCaveat: true,
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    // CRITICAL: three@0.187.0 removed PCFSoftShadowMap; use PCFShadowMap with shadow.radius
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    this.textures = createDioramaTextures();

    this.scene = new THREE.Scene();
    this.scene.background = this.textures.skyBackdropTexture;
    this.scene.fog = new THREE.FogExp2(0xbce0ff, 0.003);

    // Architectural PBR image-based lighting (RoomEnvironment via PMREM)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.65;
    roomEnv.dispose();
    pmrem.dispose();

    this.camera = new THREE.OrthographicCamera(-16, 16, 12, -12, 0.5, 180);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enableRotate = true;
    // VenueCanvas handles wheel zoom & pan gestures via zoomAtScreenPoint / panByScreenDelta
    this.controls.enableZoom = false;
    this.controls.enablePan = false;
    this.controls.minPolarAngle = THREE.MathUtils.degToRad(18);
    this.controls.maxPolarAngle = THREE.MathUtils.degToRad(48);
    this.controls.minZoom = MIN_ZOOM;
    this.controls.maxZoom = MAX_ZOOM;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };

    this.initSharedAssets();
    this.buildLighting();
    this.buildSnowClearingAndLawn();
    this.buildHeatmapPlane();
    this.buildGroundZoneDecals();
    this.buildPerimeterHedgesAndFlowers();
    this.buildCornerTrees();
    this.buildCateringStalls();
    this.buildMandapStage();
    this.buildDjBooth();
    this.buildSouthGate();
    this.buildCatenaryFairyLights();
    this.initInstancedTableMeshes();
    this.initInstancedSeatMeshes();

    this.winterFogFx = createWinterFogEmitterFx(this.textures.fogSprite);
    this.moveArcsFx = createMoveArcsFx(this.textures.glowSprite);
    this.conflictTethersFx = createConflictTethersFx();

    this.scene.add(this.tableHitGroup);
    this.scene.add(this.heaterGroup);
    this.scene.add(this.winterFogFx.group);
    this.scene.add(this.smokeGroup);
    this.scene.add(this.moveArcsFx.group);
    this.scene.add(this.diffOverlayGroup);
    this.scene.add(this.conflictTethersFx.group);

    this.resize(initialWidth, initialHeight, true);
    this.bindEnvironmentListeners();
    this.startLoop();
  }

  private track<T extends { dispose: () => void }>(item: T): T {
    this.disposables.push(item);
    return item;
  }

  private initSharedAssets(): void {
    this.tableHitGeo = this.track(new THREE.CylinderGeometry(1.0, 1.0, 0.88, 16));

    this.heaterBaseGeo = this.track(new THREE.CylinderGeometry(0.32, 0.4, 0.11, 24));
    this.heaterPoleGeo = this.track(new THREE.CylinderGeometry(0.052, 0.068, 1.24, 16));
    this.heaterBurnerGeo = this.track(new THREE.CylinderGeometry(0.125, 0.11, 0.26, 16));
    const domeProfile = [
      new THREE.Vector2(0.01, 0.2),
      new THREE.Vector2(0.14, 0.18),
      new THREE.Vector2(0.36, 0.1),
      new THREE.Vector2(0.5, 0.0),
      new THREE.Vector2(0.47, -0.02),
    ];
    this.heaterDomeGeo = this.track(new THREE.LatheGeometry(domeProfile, 28));
    this.heaterHitGeo = this.track(new THREE.CylinderGeometry(0.55, 0.55, 1.75, 14));
    this.diffHeadGeo = this.track(new THREE.ConeGeometry(0.13, 0.34, 8));
    this.diffOriginGeo = this.track(new THREE.SphereGeometry(0.09, 8, 6));
    this.diffOverlayMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      }),
    );

    this.sharedBronzeMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x6b533b,
        roughness: 0.42,
        metalness: 0.68,
      }),
    );
    this.sharedCenterpieceMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xf2994a,
        emissive: 0x92400e,
        emissiveIntensity: 0.2,
        roughness: 0.55,
      }),
    );
    this.sharedHitMat = this.track(
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }),
    );
  }

  private buildLighting(): void {
    // Cool winter sky-blue / lush turf bounce HemisphereLight
    const hemi = new THREE.HemisphereLight(0xbde0ff, 0x2a5436, 0.88);
    this.scene.add(hemi);

    // Warm winter morning architectural sun DirectionalLight
    const dir = new THREE.DirectionalLight(0xfff1dc, 2.15);
    dir.position.set(19, 26, 15);
    dir.castShadow = true;
    dir.shadow.mapSize.set(2048, 2048);
    dir.shadow.radius = 2.5;
    dir.shadow.camera.near = 2;
    dir.shadow.camera.far = 80;
    dir.shadow.camera.left = -20;
    dir.shadow.camera.right = 20;
    dir.shadow.camera.top = 18;
    dir.shadow.camera.bottom = -18;
    dir.shadow.bias = -0.0003;
    dir.shadow.normalBias = 0.018;
    this.scene.add(dir);

    // Cool sky-blue ambient fill from opposite side
    const skyFill = new THREE.DirectionalLight(0xaad5ff, 0.42);
    skyFill.position.set(-16, 14, -14);
    this.scene.add(skyFill);

    // Subtle warm Mandap sacred fire light
    this.mandapLight = new THREE.PointLight(0xffb44c, 7.5, 11, 1.5);
    gridToWorld(12, 1.15, 2.2, this.mandapLight.position);
    this.scene.add(this.mandapLight);

    // Subtle DJ Booth warm-cyan accent
    const djLight = new THREE.PointLight(0x38bdf8, 3.2, 7.5, 1.5);
    gridToWorld(22.4, 9.0, 2.0, djLight.position);
    this.scene.add(djLight);
  }

  private buildSnowClearingAndLawn(): void {
    // Wide frosted snow clearing outside the manicured garden
    const snowGeo = this.track(new THREE.PlaneGeometry(110, 110));
    const snowMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.snowGroundTexture,
        roughness: 0.92,
        metalness: 0.0,
      }),
    );
    const snowGround = new THREE.Mesh(snowGeo, snowMat);
    snowGround.rotation.x = -Math.PI / 2;
    snowGround.position.set(0, -0.39, 0);
    snowGround.receiveShadow = true;
    this.scene.add(snowGround);

    // Light sandstone terrace plinth supporting the manicured garden
    const slabGeo = this.track(new THREE.BoxGeometry(26.4, 0.72, 20.4));
    const slabMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.sandstoneTexture,
        bumpMap: this.textures.sandstoneBumpMap,
        bumpScale: 0.04,
        roughness: 0.82,
        metalness: 0.03,
      }),
    );
    const slab = new THREE.Mesh(slabGeo, slabMat);
    slab.position.set(0, -0.37, 0);
    slab.receiveShadow = true;
    this.scene.add(slab);

    // Frosted snowdrift collar around base of terrace
    const snowCollarGeo = this.track(new THREE.BoxGeometry(27.2, 0.14, 21.2));
    const snowCollarMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xebf7ff,
        roughness: 0.88,
        metalness: 0.02,
      }),
    );
    const snowCollar = new THREE.Mesh(snowCollarGeo, snowCollarMat);
    snowCollar.position.set(0, -0.34, 0);
    snowCollar.receiveShadow = true;
    this.scene.add(snowCollar);

    // Stone border coping frame (top at -0.002 so the lush green lawn sits cleanly above it)
    const curbGeo = this.track(new THREE.BoxGeometry(26.0, 0.08, 20.0));
    const curbMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.sandstoneTexture,
        bumpMap: this.textures.sandstoneBumpMap,
        bumpScale: 0.035,
        roughness: 0.76,
        metalness: 0.04,
      }),
    );
    const curb = new THREE.Mesh(curbGeo, curbMat);
    curb.position.set(0, -0.042, 0);
    curb.receiveShadow = true;
    this.scene.add(curb);

    // Manicured natural winter garden lawn top plane (#2E6F40 / #3B8C4F, crisp matte grass surface)
    const lawnGeo = this.track(new THREE.PlaneGeometry(25.6, 19.6));
    const lawnMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.lawnTexture,
        bumpMap: this.textures.lawnBumpMap,
        bumpScale: 0.035,
        roughness: 0.92,
        metalness: 0.0,
      }),
    );
    const lawn = new THREE.Mesh(lawnGeo, lawnMat);
    lawn.rotation.x = -Math.PI / 2;
    lawn.position.set(0, 0.002, 0);
    lawn.receiveShadow = true;
    this.scene.add(lawn);

    // Perimeter manicured stone garden apron walkways (West catering, North mandap, East DJ, South plaza)
    const stoneMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.stoneWalkwayTexture,
        bumpMap: this.textures.sandstoneBumpMap,
        bumpScale: 0.025,
        roughness: 0.84,
        metalness: 0.02,
      }),
    );

    const addStoneApron = (gx: number, gy: number, w: number, d: number) => {
      const geo = this.track(new THREE.PlaneGeometry(w, d));
      const mesh = new THREE.Mesh(geo, stoneMat);
      mesh.rotation.x = -Math.PI / 2;
      gridToWorld(gx, gy, 0.008, mesh.position);
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    };

    // West catering cobblestone apron
    addStoneApron(0.55, 8.6, 1.5, 11.4);
    // North Mandap forecourt stone apron
    addStoneApron(12.0, 2.3, 8.2, 1.2);
    // South Entrance stone forecourt
    addStoneApron(12.0, 17.65, 4.4, 1.8);

    // Center Cobblestone Main Wheelchair Aisle (x = 11.05..12.95, y = 2.15..17.65)
    const aisleGeo = this.track(new THREE.PlaneGeometry(1.9, 15.5));
    const aisleMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.aisleTexture,
        bumpMap: this.textures.aisleBumpMap,
        bumpScale: 0.05,
        roughness: 0.82,
        metalness: 0.03,
      }),
    );
    const aisle = new THREE.Mesh(aisleGeo, aisleMat);
    aisle.rotation.x = -Math.PI / 2;
    gridToWorld(12.0, 9.9, 0.012, aisle.position);
    aisle.receiveShadow = true;
    this.scene.add(aisle);

    // Warm low path lanterns lining both edges of the cobblestone wheelchair aisle
    const postGeo = this.track(new THREE.CylinderGeometry(0.05, 0.065, 0.34, 8));
    const lanternGlassGeo = this.track(new THREE.SphereGeometry(0.075, 10, 8));
    const lanternMat = this.track(new THREE.MeshBasicMaterial({ color: 0xffe4a0 }));
    const haloMat = this.track(
      new THREE.SpriteMaterial({
        map: this.textures.glowSprite,
        color: 0xffb74d,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );

    const ys = [3.2, 5.8, 8.4, 11.0, 13.6, 16.2];
    for (const gy of ys) {
      for (const gx of [10.95, 13.05]) {
        const post = new THREE.Mesh(postGeo, this.sharedBronzeMat);
        gridToWorld(gx, gy, 0.17, post.position);
        post.castShadow = true;
        this.scene.add(post);

        const bulb = new THREE.Mesh(lanternGlassGeo, lanternMat);
        gridToWorld(gx, gy, 0.38, bulb.position);
        this.scene.add(bulb);

        const sprite = new THREE.Sprite(haloMat);
        gridToWorld(gx, gy, 0.38, sprite.position);
        sprite.scale.set(0.65, 0.65, 1);
        this.scene.add(sprite);
      }
    }
  }

  private buildHeatmapPlane(): void {
    this.heatmapCanvas = document.createElement('canvas');
    this.heatmapCanvas.width = 144;
    this.heatmapCanvas.height = 108;
    this.heatmapTexture = this.track(new THREE.CanvasTexture(this.heatmapCanvas));
    this.heatmapTexture.colorSpace = THREE.SRGBColorSpace;
    this.heatmapTexture.minFilter = THREE.LinearFilter;
    this.heatmapTexture.magFilter = THREE.LinearFilter;

    const geo = this.track(new THREE.PlaneGeometry(VENUE_BOUNDS.width, VENUE_BOUNDS.height));
    const mat = this.track(
      new THREE.MeshBasicMaterial({
        map: this.heatmapTexture,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      }),
    );
    this.heatmapMesh = new THREE.Mesh(geo, mat);
    this.heatmapMesh.rotation.x = -Math.PI / 2;
    this.heatmapMesh.position.set(0, 0.017, 0);
    this.heatmapMesh.visible = false;
    this.heatmapMesh.renderOrder = 2;
    this.scene.add(this.heatmapMesh);
  }

  private buildGroundZoneDecals(): void {
    const specs: Array<{
      title: string;
      tone: 'gold' | 'cyan' | 'aisle' | 'gate';
      gx: number;
      gy: number;
      width: number;
      depth: number;
      rotY: number;
    }> = [
      {
        title: 'MANDAP STAGE',
        tone: 'gold',
        gx: 12.0,
        gy: 2.98,
        width: 3.1,
        depth: 0.72,
        rotY: 0,
      },
      {
        title: 'SOUTH ENTRANCE',
        tone: 'gate',
        gx: 12.0,
        gy: 18.45,
        width: 3.4,
        depth: 0.76,
        rotY: 0,
      },
      {
        title: 'DJ BOOTH · HIGH NOISE',
        tone: 'cyan',
        gx: 24.05,
        gy: 9.0,
        width: 3.8,
        depth: 0.72,
        rotY: Math.PI / 2,
      },
      {
        title: 'MAIN WHEELCHAIR AISLE',
        tone: 'aisle',
        gx: 12.0,
        gy: 10.0,
        width: 4.6,
        depth: 0.82,
        rotY: Math.PI / 2,
      },
    ];

    for (const s of specs) {
      const tex = this.track(createGroundDecalTexture(s.title, s.tone, s.width / s.depth));
      const geo = this.track(new THREE.PlaneGeometry(s.width, s.depth));
      const mat = this.track(
        new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          opacity: 0.92,
          depthWrite: false,
        }),
      );
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.order = 'YXZ';
      mesh.rotation.x = -Math.PI / 2;
      mesh.rotation.y = s.rotY;
      gridToWorld(s.gx, s.gy, 0.025, mesh.position);
      mesh.renderOrder = 3;
      this.scene.add(mesh);

      const isRotated = Math.abs(s.rotY) > 0.4;
      this.groundDecals.push({
        mesh,
        mat,
        cx: s.gx,
        cy: s.gy,
        halfW: (isRotated ? s.depth : s.width) / 2,
        halfH: (isRotated ? s.width : s.depth) / 2,
      });
    }
  }

  private buildPerimeterHedgesAndFlowers(): void {
    const rng = createSeededNoise(3041);
    const hedgeMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.foliageTexture,
        bumpMap: this.textures.foliageBumpMap,
        bumpScale: 0.045,
        color: 0xd6edd9,
        roughness: 0.88,
        metalness: 0.0,
      }),
    );
    const flowerBedSoilMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x3b2a1c,
        roughness: 0.96,
      }),
    );

    const segments: Array<{ x0: number; y0: number; x1: number; y1: number; h: number }> = [
      // North hedges flanking Mandap
      { x0: 1.4, y0: -0.65, x1: 8.1, y1: -0.15, h: 0.62 },
      { x0: 15.9, y0: -0.65, x1: 22.6, y1: -0.15, h: 0.62 },
      // West border behind catering stalls
      { x0: -0.65, y0: 1.5, x1: -0.15, y1: 16.5, h: 0.56 },
      // East border flanking DJ booth
      { x0: 24.15, y0: 1.5, x1: 24.65, y1: 6.7, h: 0.6 },
      { x0: 24.15, y0: 11.3, x1: 24.65, y1: 16.5, h: 0.6 },
      // South hedges flanking Entrance Gate
      { x0: 1.5, y0: 18.15, x1: 10.2, y1: 18.65, h: 0.62 },
      { x0: 13.8, y0: 18.15, x1: 22.5, y1: 18.65, h: 0.62 },
    ];

    const tuftCoords: THREE.Vector3[] = [];
    const frostCoords: THREE.Vector3[] = [];
    const flowerCoords: Array<{ pos: THREE.Vector3; color: number }> = [];
    // Festive marigold, fuchsia, and turquoise blooms
    const flowerPalette = [0xf2994a, 0xd946ef, 0x06b6d4, 0xfbbf24, 0xe11d48];

    for (const seg of segments) {
      const w = seg.x1 - seg.x0;
      const d = seg.y1 - seg.y0;
      const boxGeo = this.track(new THREE.BoxGeometry(w, seg.h, d));
      const mesh = new THREE.Mesh(boxGeo, hedgeMat);
      gridToWorld((seg.x0 + seg.x1) / 2, (seg.y0 + seg.y1) / 2, seg.h / 2, mesh.position);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);

      // Mulch flower-bed border strip along inner edge
      const bedW = w >= d ? w : w * 0.85;
      const bedD = d > w ? d : d * 0.85;
      const bedGeo = this.track(new THREE.BoxGeometry(bedW, 0.08, bedD));
      const bed = new THREE.Mesh(bedGeo, flowerBedSoilMat);
      const bedOffsetX = w < d ? (seg.x0 < 12 ? 0.35 : -0.35) : 0;
      const bedOffsetY = d < w ? (seg.y0 < 9 ? 0.35 : -0.35) : 0;
      gridToWorld(
        (seg.x0 + seg.x1) / 2 + bedOffsetX,
        (seg.y0 + seg.y1) / 2 + bedOffsetY,
        0.04,
        bed.position,
      );
      bed.receiveShadow = true;
      this.scene.add(bed);

      const length = Math.max(w, d);
      const steps = Math.max(5, Math.floor(length * 2.6));
      for (let i = 0; i < steps; i++) {
        const t = (i + 0.5) / steps;
        const gx = w >= d ? seg.x0 + w * t : (seg.x0 + seg.x1) / 2 + (rng() - 0.5) * 0.25;
        const gy = d > w ? seg.y0 + d * t : (seg.y0 + seg.y1) / 2 + (rng() - 0.5) * 0.25;
        tuftCoords.push(gridToWorld(gx, gy, seg.h * 0.85 + rng() * 0.14));

        if (rng() > 0.58) {
          frostCoords.push(
            gridToWorld(gx + (rng() - 0.5) * 0.2, gy + (rng() - 0.5) * 0.2, seg.h + 0.08),
          );
        }

        // Blooms along the garden flower bed & hedge crown
        const fz = rng() > 0.45 ? 0.14 + rng() * 0.08 : seg.h * 0.92 + rng() * 0.14;
        const fx = fz < 0.3 ? gx + bedOffsetX + (rng() - 0.5) * 0.25 : gx + (rng() - 0.5) * 0.26;
        const fy = fz < 0.3 ? gy + bedOffsetY + (rng() - 0.5) * 0.25 : gy + (rng() - 0.5) * 0.26;
        flowerCoords.push({
          pos: gridToWorld(fx, fy, fz),
          color: flowerPalette[Math.floor(rng() * flowerPalette.length)] ?? 0xf2994a,
        });
      }
    }

    if (tuftCoords.length > 0) {
      const tuftGeo = this.track(new THREE.IcosahedronGeometry(0.24, 1));
      const tuftMat = this.track(
        new THREE.MeshStandardMaterial({
          map: this.textures.foliageTexture,
          bumpMap: this.textures.foliageBumpMap,
          bumpScale: 0.04,
          roughness: 0.86,
        }),
      );
      const tufts = this.track(new THREE.InstancedMesh(tuftGeo, tuftMat, tuftCoords.length));
      tufts.castShadow = true;
      tufts.receiveShadow = true;
      const leafTones = [0x82b88d, 0x99cc9f, 0x6ea378, 0xaad9b0];
      tuftCoords.forEach((p, idx) => {
        const s = 0.85 + rng() * 0.45;
        this.tmpScale.set(s, s * 0.82, s);
        this.tmpQuat.setFromEuler(this.tmpEuler.set(rng() * 0.25, rng() * Math.PI, rng() * 0.25));
        this.tmpMat.compose(p, this.tmpQuat, this.tmpScale);
        tufts.setMatrixAt(idx, this.tmpMat);
        tufts.setColorAt(idx, this.tmpColor.setHex(leafTones[idx % leafTones.length] ?? 0x82b88d));
      });
      tufts.instanceMatrix.needsUpdate = true;
      if (tufts.instanceColor) tufts.instanceColor.needsUpdate = true;
      this.scene.add(tufts);
    }

    if (frostCoords.length > 0) {
      const frostGeo = this.track(new THREE.DodecahedronGeometry(0.14, 0));
      const frostMat = this.track(
        new THREE.MeshStandardMaterial({ color: 0xeaf6ff, roughness: 0.85 }),
      );
      const frosts = this.track(new THREE.InstancedMesh(frostGeo, frostMat, frostCoords.length));
      frostCoords.forEach((p, idx) => {
        const s = 0.7 + rng() * 0.55;
        this.tmpScale.set(s * 1.2, s * 0.45, s * 1.2);
        this.tmpQuat.setFromEuler(this.tmpEuler.set(0, rng() * Math.PI, 0));
        this.tmpMat.compose(p, this.tmpQuat, this.tmpScale);
        frosts.setMatrixAt(idx, this.tmpMat);
      });
      frosts.instanceMatrix.needsUpdate = true;
      this.scene.add(frosts);
    }

    if (flowerCoords.length > 0) {
      const flowerGeo = this.track(new THREE.SphereGeometry(0.085, 7, 6));
      const flowerMat = this.track(
        new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.02 }),
      );
      const flowers = this.track(new THREE.InstancedMesh(flowerGeo, flowerMat, flowerCoords.length));
      flowerCoords.forEach((f, idx) => {
        this.tmpScale.setScalar(0.85 + rng() * 0.5);
        this.tmpQuat.identity();
        this.tmpMat.compose(f.pos, this.tmpQuat, this.tmpScale);
        flowers.setMatrixAt(idx, this.tmpMat);
        flowers.setColorAt(idx, this.tmpColor.setHex(f.color));
      });
      flowers.instanceMatrix.needsUpdate = true;
      if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
      this.scene.add(flowers);
    }
  }

  private buildCornerTrees(): void {
    const rng = createSeededNoise(5120);
    const trunkMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.woodDeckTexture,
        color: 0x5d432e,
        roughness: 0.94,
        metalness: 0.02,
      }),
    );
    const foliageMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.foliageTexture,
        bumpMap: this.textures.foliageBumpMap,
        bumpScale: 0.045,
        color: 0x7cb588,
        roughness: 0.86,
      }),
    );
    const foliageLightMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.foliageTexture,
        bumpMap: this.textures.foliageBumpMap,
        bumpScale: 0.045,
        color: 0xa6d8ae,
        roughness: 0.82,
      }),
    );
    const frostCapMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.foliageTexture,
        color: 0xeaf6ff,
        roughness: 0.78,
      }),
    );
    const bedStoneMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.sandstoneTexture,
        bumpMap: this.textures.sandstoneBumpMap,
        bumpScale: 0.035,
        roughness: 0.78,
      }),
    );
    const bloomPalette = [0xd9822b, 0xb83280, 0x17869a];

    const haloMat = this.track(
      new THREE.SpriteMaterial({
        map: this.textures.glowSprite,
        color: 0xffd570,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );

    const addTree = (gx: number, gy: number, scale: number, withFlowerBed: boolean) => {
      const group = new THREE.Group();
      gridToWorld(gx, gy, 0, group.position);

      if (withFlowerBed) {
        const bedGeo = this.track(new THREE.CylinderGeometry(0.95 * scale, 1.04 * scale, 0.22, 24));
        const bed = new THREE.Mesh(bedGeo, bedStoneMat);
        bed.position.y = 0.11;
        bed.receiveShadow = true;
        bed.castShadow = true;
        group.add(bed);

        const rimGeo = this.track(new THREE.TorusGeometry(0.96 * scale, 0.045, 8, 28));
        const rim = new THREE.Mesh(rimGeo, bedStoneMat);
        rim.rotation.x = Math.PI / 2;
        rim.position.y = 0.22;
        group.add(rim);

        const soilGeo = this.track(new THREE.CylinderGeometry(0.84 * scale, 0.84 * scale, 0.24, 20));
        const soilMat = this.track(new THREE.MeshStandardMaterial({ color: 0x3b2a1c, roughness: 0.96 }));
        const soil = new THREE.Mesh(soilGeo, soilMat);
        soil.position.y = 0.12;
        group.add(soil);

        const flowerGeo = this.track(new THREE.DodecahedronGeometry(0.08, 0));
        for (let m = 0; m < 14; m++) {
          const ang = (m / 14) * Math.PI * 2;
          const bMat = this.track(
            new THREE.MeshStandardMaterial({
              color: bloomPalette[m % bloomPalette.length] ?? 0xd9822b,
              roughness: 0.58,
            }),
          );
          const flower = new THREE.Mesh(flowerGeo, bMat);
          flower.position.set(
            Math.cos(ang) * 0.72 * scale,
            0.26,
            Math.sin(ang) * 0.72 * scale,
          );
          group.add(flower);
        }
      }

      // Tapered tree trunk + root flare + 4 sculpted main boughs
      const trunkGeo = this.track(
        new THREE.CylinderGeometry(0.095 * scale, 0.21 * scale, 1.65 * scale, 12),
      );
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.y = 0.84 * scale;
      trunk.castShadow = true;
      group.add(trunk);

      const branchGeo = this.track(
        new THREE.CylinderGeometry(0.04 * scale, 0.08 * scale, 0.82 * scale, 8),
      );
      for (let b = 0; b < 4; b++) {
        const bAng = (b / 4) * Math.PI * 2 + 0.4;
        const branch = new THREE.Mesh(branchGeo, trunkMat);
        branch.position.set(
          Math.cos(bAng) * 0.26 * scale,
          1.42 * scale,
          Math.sin(bAng) * 0.26 * scale,
        );
        branch.rotation.z = -Math.cos(bAng) * 0.65;
        branch.rotation.x = Math.sin(bAng) * 0.65;
        branch.castShadow = true;
        group.add(branch);
      }

      // Organic multi-cluster leaf crown (16 foliage clusters + subtle upper snow dusting)
      const clusterSpecs = [
        { x: 0, y: 2.15, z: 0, r: 0.62, light: true },
        { x: -0.48, y: 1.72, z: 0.28, r: 0.46, light: false },
        { x: 0.48, y: 1.78, z: -0.22, r: 0.48, light: true },
        { x: 0.12, y: 1.72, z: 0.52, r: 0.44, light: false },
        { x: -0.18, y: 1.75, z: -0.5, r: 0.45, light: false },
        { x: -0.34, y: 2.08, z: -0.28, r: 0.42, light: true },
        { x: 0.36, y: 2.12, z: 0.28, r: 0.43, light: true },
        { x: -0.38, y: 2.02, z: 0.32, r: 0.38, light: false },
        { x: 0.34, y: 1.98, z: -0.34, r: 0.39, light: false },
        { x: -0.12, y: 2.48, z: -0.08, r: 0.42, light: true },
        { x: 0.18, y: 2.42, z: 0.14, r: 0.38, light: true },
        { x: 0.02, y: 2.68, z: -0.02, r: 0.34, light: true },
        { x: -0.58, y: 1.56, z: -0.04, r: 0.36, light: false },
        { x: 0.56, y: 1.6, z: 0.06, r: 0.35, light: false },
      ];
      const foliageClusterGeo = this.track(new THREE.IcosahedronGeometry(1, 2));
      for (let idx = 0; idx < clusterSpecs.length; idx++) {
        const cs = clusterSpecs[idx]!;
        const canopy = new THREE.Mesh(
          foliageClusterGeo,
          cs.light ? foliageLightMat : foliageMat,
        );
        canopy.position.set(cs.x * scale, cs.y * scale, cs.z * scale);
        canopy.scale.set(
          cs.r * scale * (0.95 + rng() * 0.14),
          cs.r * scale * (0.82 + rng() * 0.12),
          cs.r * scale * (0.95 + rng() * 0.14),
        );
        canopy.rotation.set(rng() * 0.5, rng() * Math.PI, rng() * 0.5);
        canopy.castShadow = true;
        canopy.receiveShadow = true;
        group.add(canopy);

        if (cs.y >= 2.05) {
          const frost = new THREE.Mesh(foliageClusterGeo, frostCapMat);
          frost.position.set(cs.x * scale, (cs.y + cs.r * 0.42) * scale, cs.z * scale);
          frost.scale.set(cs.r * 0.64 * scale, cs.r * 0.28 * scale, cs.r * 0.64 * scale);
          frost.receiveShadow = true;
          group.add(frost);
        }
      }

      // Warm festive fairy lights draped in the frosted tree canopy
      const lightCount = withFlowerBed ? 22 : 12;
      for (let i = 0; i < lightCount; i++) {
        const theta = rng() * Math.PI * 2;
        const phi = 0.25 + rng() * 0.65;
        const rad = (0.72 + rng() * 0.28) * scale;
        const localPos = new THREE.Vector3(
          Math.cos(theta) * Math.sin(phi * Math.PI) * rad,
          (1.65 + (rng() - 0.3) * 0.85) * scale,
          Math.sin(theta) * Math.sin(phi * Math.PI) * rad,
        );
        const worldPos = localPos.clone().add(group.position);
        const halo = new THREE.Sprite(haloMat);
        halo.position.copy(worldPos);
        halo.scale.setScalar(0.28 * scale);
        this.scene.add(halo);
        this.fairyBulbs.push({
          basePos: worldPos,
          phase: rng() * Math.PI * 2,
          halo,
        });
      }

      this.scene.add(group);
    };

    addTree(0.4, 0.5, 1.15, true);
    addTree(23.5, 0.5, 0.92, true);
    addTree(0.45, 17.45, 0.88, false);
    addTree(23.55, 17.45, 0.88, false);
  }

  private buildCateringStalls(): void {
    const woodMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.woodDeckTexture,
        color: 0x8a5836,
        roughness: 0.65,
        metalness: 0.06,
      }),
    );
    const stoneFootMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.sandstoneTexture,
        roughness: 0.78,
      }),
    );
    const linenApronMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xf6efe2,
        bumpMap: this.textures.fabricBumpMap,
        bumpScale: 0.025,
        roughness: 0.82,
      }),
    );
    const brassMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xd9a84e,
        roughness: 0.24,
        metalness: 0.86,
      }),
    );
    const stallTextures = [
      this.textures.canopyTeal,
      this.textures.canopyCrimson,
      this.textures.canopyMarigold,
      this.textures.canopyCoral,
    ];
    const stallYs = [4.2, 7.1, 10.0, 12.9];

    const postGeo = this.track(new THREE.CylinderGeometry(0.032, 0.038, 1.38, 10));
    const footPadGeo = this.track(new THREE.BoxGeometry(0.14, 0.06, 0.14));
    const apronGeo = this.track(new THREE.BoxGeometry(0.56, 0.52, 1.76));
    const counterTopGeo = this.track(new THREE.BoxGeometry(0.66, 0.055, 1.84));
    const chafingBaseGeo = this.track(new THREE.CylinderGeometry(0.15, 0.12, 0.07, 16));
    const chafingDomeGeo = this.track(
      new THREE.SphereGeometry(0.15, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.5),
    );
    const chafingKnobGeo = this.track(new THREE.SphereGeometry(0.025, 8, 6));
    const canopyGeo = this.track(new THREE.ConeGeometry(1.18, 0.46, 4));
    const eaveValanceGeo = this.track(new THREE.BoxGeometry(1.08, 0.14, 1.9));
    const finialGeo = this.track(new THREE.SphereGeometry(0.06, 10, 8));
    const bulbGeo = this.track(new THREE.CylinderGeometry(0.055, 0.04, 0.09, 10));
    const bulbMat = this.track(new THREE.MeshBasicMaterial({ color: 0xffe49e }));

    stallYs.forEach((gy, idx) => {
      const group = new THREE.Group();
      gridToWorld(0.05, gy, 0, group.position);

      for (const px of [-0.42, 0.42]) {
        for (const pz of [-0.88, 0.88]) {
          const pad = new THREE.Mesh(footPadGeo, stoneFootMat);
          pad.position.set(px, 0.03, pz);
          group.add(pad);

          const post = new THREE.Mesh(postGeo, this.sharedBronzeMat);
          post.position.set(px, 0.72, pz);
          post.castShadow = true;
          group.add(post);
        }
      }

      const apron = new THREE.Mesh(apronGeo, linenApronMat);
      apron.position.set(0.08, 0.26, 0);
      apron.castShadow = true;
      apron.receiveShadow = true;
      group.add(apron);

      const counterTop = new THREE.Mesh(counterTopGeo, woodMat);
      counterTop.position.set(0.09, 0.55, 0);
      counterTop.castShadow = true;
      counterTop.receiveShadow = true;
      group.add(counterTop);

      for (const dz of [-0.48, 0, 0.48]) {
        const dishBase = new THREE.Mesh(chafingBaseGeo, brassMat);
        dishBase.position.set(0.1, 0.61, dz);
        dishBase.castShadow = true;
        group.add(dishBase);

        const dishLid = new THREE.Mesh(chafingDomeGeo, brassMat);
        dishLid.position.set(0.1, 0.645, dz);
        dishLid.castShadow = true;
        group.add(dishLid);

        const knob = new THREE.Mesh(chafingKnobGeo, brassMat);
        knob.position.set(0.1, 0.8, dz);
        group.add(knob);
      }

      const canopyMat = this.track(
        new THREE.MeshStandardMaterial({
          map: stallTextures[idx % stallTextures.length],
          bumpMap: this.textures.fabricBumpMap,
          bumpScale: 0.02,
          roughness: 0.72,
        }),
      );
      const eave = new THREE.Mesh(eaveValanceGeo, canopyMat);
      eave.position.set(0, 1.38, 0);
      eave.castShadow = true;
      group.add(eave);

      const roof = new THREE.Mesh(canopyGeo, canopyMat);
      roof.position.set(0, 1.66, 0);
      roof.rotation.y = Math.PI / 4;
      roof.scale.set(0.8, 1, 1.36);
      roof.castShadow = true;
      group.add(roof);

      const finial = new THREE.Mesh(finialGeo, brassMat);
      finial.position.set(0, 1.9, 0);
      group.add(finial);

      for (const lz of [-0.42, 0.42]) {
        const bulb = new THREE.Mesh(bulbGeo, bulbMat);
        bulb.position.set(0.28, 1.24, lz);
        group.add(bulb);
      }

      this.scene.add(group);
    });
  }

  private buildMandapStage(): void {
    const group = new THREE.Group();
    gridToWorld(12.0, 1.05, 0, group.position);

    const sandstoneMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.sandstoneTexture,
        bumpMap: this.textures.sandstoneBumpMap,
        bumpScale: 0.04,
        roughness: 0.74,
        metalness: 0.04,
      }),
    );
    const crimsonVelvetMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x8b1d2c,
        bumpMap: this.textures.fabricBumpMap,
        bumpScale: 0.018,
        roughness: 0.78,
      }),
    );
    const carpetMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.carpetTexture,
        bumpMap: this.textures.fabricBumpMap,
        bumpScale: 0.015,
        roughness: 0.86,
      }),
    );
    const sheerCrimsonMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xa61e3e,
        bumpMap: this.textures.fabricBumpMap,
        bumpScale: 0.025,
        roughness: 0.64,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
      }),
    );
    const sheerGoldMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xd9822b,
        bumpMap: this.textures.fabricBumpMap,
        bumpScale: 0.025,
        roughness: 0.56,
        transparent: true,
        opacity: 0.82,
        side: THREE.DoubleSide,
      }),
    );
    const fuchsiaBloomMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xa83279, roughness: 0.64 }),
    );
    const roseBloomMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xb01e3a, roughness: 0.64 }),
    );
    const marigoldBloomMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xd9822b, roughness: 0.62 }),
    );
    const goldMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xd4a24c,
        roughness: 0.25,
        metalness: 0.86,
      }),
    );

    // Tiered sandstone risers & gold cornice molding
    const lowerRiserGeo = this.track(new THREE.BoxGeometry(7.7, 0.16, 2.55));
    const lowerRiser = new THREE.Mesh(lowerRiserGeo, sandstoneMat);
    lowerRiser.position.set(0, 0.08, 0);
    lowerRiser.castShadow = true;
    lowerRiser.receiveShadow = true;
    group.add(lowerRiser);

    const riserGoldTrimGeo = this.track(new THREE.BoxGeometry(7.76, 0.045, 2.61));
    const riserGoldTrim = new THREE.Mesh(riserGoldTrimGeo, goldMat);
    riserGoldTrim.position.set(0, 0.165, 0);
    group.add(riserGoldTrim);

    const plinthGeo = this.track(new THREE.BoxGeometry(7.2, 0.28, 2.22));
    const plinth = new THREE.Mesh(plinthGeo, sandstoneMat);
    plinth.position.set(0, 0.31, 0);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    group.add(plinth);

    // 3 wide ceremonial front steps facing South (+Z)
    for (let s = 0; s < 3; s++) {
      const stepW = 2.7 + s * 0.36;
      const stepH = 0.12 * (3 - s);
      const stepGeo = this.track(new THREE.BoxGeometry(stepW, stepH, 0.26));
      const step = new THREE.Mesh(stepGeo, sandstoneMat);
      step.position.set(0, stepH / 2, 1.18 + s * 0.25);
      step.castShadow = true;
      step.receiveShadow = true;
      group.add(step);
    }

    // Ornate Mughal crimson-and-gold brocade carpet
    const carpetGeo = this.track(new THREE.BoxGeometry(6.65, 0.03, 1.88));
    const carpet = new THREE.Mesh(carpetGeo, carpetMat);
    carpet.position.set(0, 0.46, 0);
    carpet.receiveShadow = true;
    group.add(carpet);

    // 4 Sculpted LatheGeometry Antique-Gold Carved Pillars (flared base -> tapered column -> lotus capital)
    const pillarProfile = [
      new THREE.Vector2(0.01, 0.0),
      new THREE.Vector2(0.18, 0.0),
      new THREE.Vector2(0.18, 0.1),
      new THREE.Vector2(0.145, 0.16),
      new THREE.Vector2(0.13, 0.24),
      new THREE.Vector2(0.112, 1.68),
      new THREE.Vector2(0.138, 1.76),
      new THREE.Vector2(0.105, 1.84),
      new THREE.Vector2(0.175, 1.98),
      new THREE.Vector2(0.21, 2.08),
      new THREE.Vector2(0.01, 2.1),
    ];
    const carvedPillarGeo = this.track(new THREE.LatheGeometry(pillarProfile, 20));
    const pillarBaseGeo = this.track(new THREE.BoxGeometry(0.38, 0.18, 0.38));
    const garlandGeo = this.track(new THREE.TorusGeometry(0.145, 0.042, 8, 18));
    const pillarCoords: Array<[number, number]> = [
      [-3.15, -0.78],
      [3.15, -0.78],
      [3.15, 0.78],
      [-3.15, 0.78],
    ];
    for (const [px, pz] of pillarCoords) {
      const pBase = new THREE.Mesh(pillarBaseGeo, sandstoneMat);
      pBase.position.set(px, 0.54, pz);
      pBase.castShadow = true;
      group.add(pBase);

      const pillar = new THREE.Mesh(carvedPillarGeo, goldMat);
      pillar.position.set(px, 0.54, pz);
      pillar.castShadow = true;
      group.add(pillar);

      const garlandHeights = [0.95, 1.4, 1.85, 2.3];
      garlandHeights.forEach((gy, gi) => {
        const gMat = gi % 2 === 0 ? marigoldBloomMat : fuchsiaBloomMat;
        const ring = new THREE.Mesh(garlandGeo, gMat);
        ring.position.set(px, gy, pz);
        ring.rotation.x = Math.PI / 2;
        group.add(ring);
      });
    }

    // Draped sheer crimson & saffron curtains
    const addSwayDrape = (
      w: number,
      h: number,
      x: number,
      y: number,
      z: number,
      rotY: number,
      mat: THREE.Material,
      amp: number,
      phaseOffset: number,
    ) => {
      const geo = this.track(new THREE.PlaneGeometry(w, h, 14, 6));
      const posAttr = geo.getAttribute('position');
      const basePos = posAttr ? new Float32Array(posAttr.array as Float32Array) : new Float32Array(0);
      const drape = new THREE.Mesh(geo, mat);
      drape.position.set(x, y, z);
      drape.rotation.y = rotY;
      drape.castShadow = true;
      group.add(drape);
      this.canopySwayEntries.push({
        geo,
        basePos,
        amp,
        speed: 1.65,
        phaseOffset,
      });
    };

    addSwayDrape(6.2, 1.72, 0, 1.68, -0.78, 0, sheerCrimsonMat, 0.036, 0);
    addSwayDrape(1.48, 1.7, -3.12, 1.68, 0, Math.PI / 2, sheerGoldMat, 0.04, 1.1);
    addSwayDrape(1.48, 1.7, 3.12, 1.68, 0, -Math.PI / 2, sheerGoldMat, 0.04, 2.2);

    const roofCanopyGeo = this.track(new THREE.PlaneGeometry(6.4, 1.75, 16, 6));
    const roofPosAttr = roofCanopyGeo.getAttribute('position');
    const roofBasePos = roofPosAttr
      ? new Float32Array(roofPosAttr.array as Float32Array)
      : new Float32Array(0);
    const roofDrape = new THREE.Mesh(roofCanopyGeo, sheerCrimsonMat);
    roofDrape.rotation.x = -Math.PI / 2;
    roofDrape.position.set(0, 2.66, 0);
    roofDrape.castShadow = true;
    group.add(roofDrape);
    this.canopySwayEntries.push({
      geo: roofCanopyGeo,
      basePos: roofBasePos,
      amp: 0.028,
      speed: 1.4,
      phaseOffset: 0.6,
    });

    // Architectural stepped fascia & sculpted Rajasthani Chhatri pavilion roof + brass kalash finials
    const fasciaGeo = this.track(new THREE.BoxGeometry(6.82, 0.11, 1.96));
    const fascia = new THREE.Mesh(fasciaGeo, goldMat);
    fascia.position.set(0, 2.6, 0);
    fascia.castShadow = true;
    group.add(fascia);

    const eaveOverhangGeo = this.track(new THREE.BoxGeometry(7.06, 0.07, 2.16));
    const eaveOverhang = new THREE.Mesh(eaveOverhangGeo, sandstoneMat);
    eaveOverhang.position.set(0, 2.7, 0);
    eaveOverhang.castShadow = true;
    group.add(eaveOverhang);

    // Sculpted 4-sided pitched Chhatri hip roof (exact rectangular footprint without diamond shear)
    const makeHipRoofGeo = (
      botW: number,
      botD: number,
      topW: number,
      topD: number,
      h: number,
    ): THREE.BufferGeometry => {
      const bw = botW / 2;
      const bd = botD / 2;
      const tw = topW / 2;
      const td = topD / 2;
      const y0 = 0;
      const y1 = h;
      // 4 sloped trapezoidal sides + flat top deck (counter-clockwise outward winding)
      const positions = new Float32Array([
        // Front (+Z)
        -bw, y0, bd,   bw, y0, bd,   tw, y1, td,
        -bw, y0, bd,   tw, y1, td,  -tw, y1, td,
        // Back (-Z)
         bw, y0, -bd, -bw, y0, -bd, -tw, y1, -td,
         bw, y0, -bd, -tw, y1, -td,  tw, y1, -td,
        // Left (-X)
        -bw, y0, -bd, -bw, y0, bd,  -tw, y1, td,
        -bw, y0, -bd, -tw, y1, td,  -tw, y1, -td,
        // Right (+X)
         bw, y0, bd,   bw, y0, -bd,  tw, y1, -td,
         bw, y0, bd,   tw, y1, -td,  tw, y1, td,
        // Top cap (+Y)
        -tw, y1, td,   tw, y1, td,   tw, y1, -td,
        -tw, y1, td,   tw, y1, -td, -tw, y1, -td,
      ]);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.computeVertexNormals();
      return this.track(geo);
    };

    // Lower pitched pavilion canopy (fits neatly over the 7.06 x 2.16 cornice)
    const lowerRoof = new THREE.Mesh(
      makeHipRoofGeo(6.95, 2.08, 4.9, 0.96, 0.42),
      crimsonVelvetMat,
    );
    lowerRoof.position.set(0, 2.735, 0);
    lowerRoof.castShadow = true;
    lowerRoof.receiveShadow = true;
    group.add(lowerRoof);

    const midTrimGeo = this.track(new THREE.BoxGeometry(5.04, 0.055, 1.06));
    const midTrim = new THREE.Mesh(midTrimGeo, goldMat);
    midTrim.position.set(0, 3.16, 0);
    group.add(midTrim);

    // Upper stepped saffron-and-crimson chhatri crest
    const upperRoof = new THREE.Mesh(
      makeHipRoofGeo(4.85, 0.94, 2.7, 0.36, 0.28),
      sheerCrimsonMat,
    );
    upperRoof.position.set(0, 3.185, 0);
    upperRoof.castShadow = true;
    group.add(upperRoof);

    const ridgeCrownGeo = this.track(new THREE.BoxGeometry(2.76, 0.055, 0.42));
    const ridgeCrown = new THREE.Mesh(ridgeCrownGeo, goldMat);
    ridgeCrown.position.set(0, 3.47, 0);
    group.add(ridgeCrown);

    // Turned antique-brass Kalash finials on ridge center, ridge ends, and 4 eaves
    const kalashProfile = [
      new THREE.Vector2(0.01, 0),
      new THREE.Vector2(0.09, 0),
      new THREE.Vector2(0.11, 0.07),
      new THREE.Vector2(0.045, 0.14),
      new THREE.Vector2(0.075, 0.2),
      new THREE.Vector2(0.015, 0.3),
      new THREE.Vector2(0.001, 0.34),
    ];
    const kalashGeo = this.track(new THREE.LatheGeometry(kalashProfile, 14));
    for (const [fx, fy, fz, fs] of [
      [0, 3.5, 0, 1.35],
      [-1.3, 3.5, 0, 0.9],
      [1.3, 3.5, 0, 0.9],
      [-3.15, 2.74, 0.78, 0.85],
      [3.15, 2.74, 0.78, 0.85],
      [-3.15, 2.74, -0.78, 0.85],
      [3.15, 2.74, -0.78, 0.85],
    ] as const) {
      const finial = new THREE.Mesh(kalashGeo, goldMat);
      finial.position.set(fx, fy, fz);
      finial.scale.setScalar(fs);
      finial.castShadow = true;
      group.add(finial);
    }

    // Scalloped front marigold & rose floral toran swags
    const beadGeo = this.track(new THREE.IcosahedronGeometry(0.08, 1));
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const bx = -3.1 + t * 6.2;
      const sag = Math.sin(((t * 3) % 1) * Math.PI) * 0.22;
      const mat =
        i % 3 === 0 ? marigoldBloomMat : i % 3 === 1 ? roseBloomMat : fuchsiaBloomMat;
      const bead = new THREE.Mesh(beadGeo, mat);
      bead.position.set(bx, 2.5 - sag, 0.94);
      group.add(bead);
    }

    // 3 Hanging brass chandeliers
    const chandMat = this.track(new THREE.MeshBasicMaterial({ color: 0xfff3c4 }));
    const haloMat = this.track(
      new THREE.SpriteMaterial({
        map: this.textures.glowSprite,
        color: 0xffc864,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    const chandRingGeo = this.track(new THREE.TorusGeometry(0.2, 0.025, 8, 16));
    const chandChainGeo = this.track(new THREE.CylinderGeometry(0.015, 0.015, 0.42, 6));
    const chandGeo = this.track(new THREE.SphereGeometry(0.11, 10, 8));
    for (const cx of [-1.8, 0, 1.8]) {
      const chain = new THREE.Mesh(chandChainGeo, goldMat);
      chain.position.set(cx, 2.42, 0.15);
      group.add(chain);

      const brassRing = new THREE.Mesh(chandRingGeo, goldMat);
      brassRing.rotation.x = Math.PI / 2;
      brassRing.position.set(cx, 2.2, 0.15);
      group.add(brassRing);

      const cMesh = new THREE.Mesh(chandGeo, chandMat);
      cMesh.position.set(cx, 2.18, 0.15);
      group.add(cMesh);

      const halo = new THREE.Sprite(haloMat);
      halo.position.set(cx, 2.18, 0.15);
      halo.scale.set(0.95, 0.95, 1);
      group.add(halo);
    }

    // Bride & Groom ceremonial thrones
    const throneBaseGeo = this.track(new THREE.BoxGeometry(0.42, 0.28, 0.38));
    const throneBackGeo = this.track(new THREE.BoxGeometry(0.42, 0.56, 0.08));
    for (const tx of [-0.62, 0.62]) {
      const seat = new THREE.Mesh(throneBaseGeo, crimsonVelvetMat);
      seat.position.set(tx, 0.59, -0.22);
      group.add(seat);
      const back = new THREE.Mesh(throneBackGeo, goldMat);
      back.position.set(tx, 0.85, -0.38);
      group.add(back);
    }

    // Sacred fire (havan kund)
    const kundGeo = this.track(new THREE.BoxGeometry(0.46, 0.16, 0.46));
    const kund = new THREE.Mesh(kundGeo, sandstoneMat);
    kund.position.set(0, 0.54, 0.32);
    group.add(kund);

    const flameGeo = this.track(new THREE.ConeGeometry(0.14, 0.32, 8));
    const flameMat = this.track(new THREE.MeshBasicMaterial({ color: 0xfb923c }));
    this.mandapFlameMesh = new THREE.Mesh(flameGeo, flameMat);
    this.mandapFlameMesh.position.set(0, 0.74, 0.32);
    group.add(this.mandapFlameMesh);

    this.scene.add(group);
  }

  private buildDjBooth(): void {
    const group = new THREE.Group();
    gridToWorld(22.65, 9.0, 0, group.position);
    this.djZonePos.copy(group.position);

    // Warm slatted walnut deck & architectural booth body
    const deckWoodMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.woodDeckTexture,
        bumpMap: this.textures.woodDeckTexture,
        bumpScale: 0.015,
        roughness: 0.64,
        metalness: 0.08,
      }),
    );
    const platformGeo = this.track(new THREE.BoxGeometry(2.16, 0.18, 4.46));
    const platform = new THREE.Mesh(platformGeo, deckWoodMat);
    platform.position.set(0, 0.09, 0);
    platform.castShadow = true;
    platform.receiveShadow = true;
    group.add(platform);

    const consoleMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.woodDeckTexture,
        color: 0x3b2c22,
        roughness: 0.55,
        metalness: 0.18,
      }),
    );
    const speakerCabinetMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0x1a1f29, roughness: 0.62, metalness: 0.24 }),
    );
    const grilleMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0x0f141d, roughness: 0.88, metalness: 0.35 }),
    );
    const brushedAlloyMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.25, metalness: 0.85 }),
    );
    const accentGlowMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.75,
        roughness: 0.3,
      }),
    );

    const deskGeo = this.track(new THREE.BoxGeometry(1.02, 0.96, 2.38));
    const desk = new THREE.Mesh(deskGeo, consoleMat);
    desk.position.set(0, 0.66, 0);
    desk.castShadow = true;
    desk.receiveShadow = true;
    group.add(desk);

    const counterTopGeo = this.track(new THREE.BoxGeometry(1.1, 0.06, 2.46));
    const counterTop = new THREE.Mesh(counterTopGeo, brushedAlloyMat);
    counterTop.position.set(0, 1.15, 0);
    counterTop.castShadow = true;
    group.add(counterTop);

    // Subtle recessed edge LED bar (replaces chunky neon slab)
    const ledStripGeo = this.track(new THREE.BoxGeometry(0.03, 0.035, 2.26));
    const ledStrip = new THREE.Mesh(ledStripGeo, accentGlowMat);
    ledStrip.position.set(-0.52, 1.08, 0);
    group.add(ledStrip);

    // Dual PA speaker towers + acoustic grilles & chamfered subwoofers
    const subGeo = this.track(new THREE.BoxGeometry(0.76, 0.62, 0.7));
    const spkGeo = this.track(new THREE.BoxGeometry(0.68, 0.92, 0.64));
    const grilleGeo = this.track(new THREE.BoxGeometry(0.04, 0.82, 0.56));
    const coneRingGeo = this.track(new THREE.RingGeometry(0.14, 0.175, 24));
    const coneMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.32, metalness: 0.7 }),
    );
    for (const sz of [-1.68, 1.68]) {
      const sub = new THREE.Mesh(subGeo, speakerCabinetMat);
      sub.position.set(0.08, 0.49, sz);
      sub.castShadow = true;
      sub.receiveShadow = true;
      group.add(sub);

      const spk = new THREE.Mesh(spkGeo, speakerCabinetMat);
      spk.position.set(0.1, 1.26, sz);
      spk.castShadow = true;
      group.add(spk);

      const grille = new THREE.Mesh(grilleGeo, grilleMat);
      grille.position.set(-0.24, 1.26, sz);
      group.add(grille);

      for (const cy of [1.06, 1.44]) {
        const driver = new THREE.Mesh(coneRingGeo, coneMat);
        driver.position.set(-0.265, cy, sz);
        driver.rotation.y = -Math.PI / 2;
        group.add(driver);
      }
    }

    const platterGeo = this.track(new THREE.CylinderGeometry(0.28, 0.29, 0.045, 24));
    this.djTurntables = [];
    for (const tz of [-0.56, 0.56]) {
      const platter = new THREE.Mesh(platterGeo, brushedAlloyMat);
      platter.position.set(-0.08, 1.2, tz);
      group.add(platter);
      this.djTurntables.push(platter);
    }

    const eqGeo = this.track(new THREE.BoxGeometry(0.04, 0.8, 0.12));
    this.djEqBars = [];
    for (let i = 0; i < 7; i++) {
      const eqMat = this.track(
        new THREE.MeshStandardMaterial({
          color: i % 2 === 0 ? 0x38bdf8 : 0xd4a24c,
          emissive: i % 2 === 0 ? 0x0284c7 : 0xb45309,
          emissiveIntensity: 0.45,
          roughness: 0.35,
        }),
      );
      const bar = new THREE.Mesh(eqGeo, eqMat);
      bar.position.set(-0.525, 0.65, -0.78 + i * 0.26);
      group.add(bar);
      this.djEqBars.push(bar);
    }

    // Subtle acoustic sound-wave floor rings (ultra-soft architectural cue)
    this.djWaveRings = [];
    const waveGeo = this.track(new THREE.RingGeometry(0.97, 1.0, 48));
    for (let r = 0; r < 3; r++) {
      const waveMat = this.track(
        new THREE.MeshBasicMaterial({
          color: r % 2 === 0 ? 0x0ea5e9 : 0xd4a24c,
          transparent: true,
          opacity: 0.16,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      const ring = new THREE.Mesh(waveGeo, waveMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(0, 0.026, 0);
      group.add(ring);
      this.djWaveRings.push(ring);
    }

    this.scene.add(group);
  }

  private buildSouthGate(): void {
    const group = new THREE.Group();
    gridToWorld(12.0, 17.65, 0, group.position);

    const stoneMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.sandstoneTexture,
        bumpMap: this.textures.sandstoneBumpMap,
        bumpScale: 0.04,
        roughness: 0.76,
      }),
    );
    const goldMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xd4a24c, roughness: 0.28, metalness: 0.84 }),
    );
    const ironMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0x262c36, roughness: 0.48, metalness: 0.7 }),
    );
    const garlandGreenMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.foliageTexture,
        color: 0x82b88d,
        roughness: 0.86,
      }),
    );
    const frostGarlandMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xeaf6ff, roughness: 0.82 }),
    );
    const marigoldMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xd9822b, roughness: 0.62 }),
    );
    const lanternMat = this.track(new THREE.MeshBasicMaterial({ color: 0xffe4ad }));
    const haloMat = this.track(
      new THREE.SpriteMaterial({
        map: this.textures.glowSprite,
        color: 0xffb74d,
        transparent: true,
        opacity: 0.4,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );

    const plinthBaseGeo = this.track(new THREE.BoxGeometry(0.62, 0.22, 0.62));
    const pillarGeo = this.track(new THREE.BoxGeometry(0.46, 1.9, 0.46));
    const capGeo = this.track(new THREE.BoxGeometry(0.62, 0.14, 0.62));
    const lanternFrameGeo = this.track(new THREE.CylinderGeometry(0.12, 0.09, 0.22, 6));
    const lanternCapGeo = this.track(new THREE.ConeGeometry(0.16, 0.12, 6));

    for (const px of [-1.42, 1.42]) {
      const base = new THREE.Mesh(plinthBaseGeo, stoneMat);
      base.position.set(px, 0.11, 0);
      base.castShadow = true;
      base.receiveShadow = true;
      group.add(base);

      const pillar = new THREE.Mesh(pillarGeo, stoneMat);
      pillar.position.set(px, 1.08, 0);
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      group.add(pillar);

      const cap = new THREE.Mesh(capGeo, goldMat);
      cap.position.set(px, 2.08, 0);
      cap.castShadow = true;
      group.add(cap);

      // Wrought-iron carriage lantern housing + warm glass core
      const lanternGlass = new THREE.Mesh(lanternFrameGeo, lanternMat);
      lanternGlass.position.set(px, 2.27, 0);
      group.add(lanternGlass);

      const lanternRoof = new THREE.Mesh(lanternCapGeo, ironMat);
      lanternRoof.position.set(px, 2.43, 0);
      lanternRoof.castShadow = true;
      group.add(lanternRoof);

      const halo = new THREE.Sprite(haloMat);
      halo.position.set(px, 2.27, 0);
      halo.scale.set(0.9, 0.9, 1);
      group.add(halo);
    }

    // Carved stone gateway arch span with sculpted central keystone
    const archCurve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(-1.42, 2.08, 0),
      new THREE.Vector3(0, 3.16, 0),
      new THREE.Vector3(1.42, 2.08, 0),
    );
    const archGeo = this.track(new THREE.TubeGeometry(archCurve, 28, 0.14, 12, false));
    const arch = new THREE.Mesh(archGeo, stoneMat);
    arch.castShadow = true;
    group.add(arch);

    const keystoneGeo = this.track(new THREE.BoxGeometry(0.32, 0.36, 0.34));
    const keystone = new THREE.Mesh(keystoneGeo, goldMat);
    keystone.position.set(0, 2.66, 0);
    keystone.castShadow = true;
    group.add(keystone);

    // Evergreen winter garlands, snow accents, and marigold blooms
    const foliageBeadGeo = this.track(new THREE.IcosahedronGeometry(0.115, 1));
    const frostBeadGeo = this.track(new THREE.IcosahedronGeometry(0.075, 1));
    for (let i = 1; i < 16; i++) {
      const pt = archCurve.getPoint(i / 16);
      const leaf = new THREE.Mesh(foliageBeadGeo, garlandGreenMat);
      leaf.position.set(pt.x, pt.y - 0.06, pt.z + 0.06);
      group.add(leaf);

      if (i % 2 === 0) {
        const frost = new THREE.Mesh(frostBeadGeo, frostGarlandMat);
        frost.position.set(pt.x, pt.y + 0.05, pt.z + 0.07);
        group.add(frost);
      } else {
        const marigold = new THREE.Mesh(frostBeadGeo, marigoldMat);
        marigold.position.set(pt.x, pt.y - 0.14, pt.z + 0.05);
        group.add(marigold);
      }
    }

    this.scene.add(group);
  }

  private buildCatenaryFairyLights(): void {
    const poleGeo = this.track(new THREE.CylinderGeometry(0.04, 0.055, 2.45, 8));
    const wireMat = this.track(new THREE.MeshBasicMaterial({ color: 0x475569 }));

    const poleCoords: Array<[number, number]> = [
      [1.2, -0.35],
      [7.8, -0.35],
      [16.2, -0.35],
      [22.8, -0.35],
      [24.25, 4.0],
      [24.25, 14.0],
      [22.8, 18.35],
      [13.8, 18.35],
      [10.2, 18.35],
      [1.2, 18.35],
      [-0.35, 14.2],
      [-0.35, 4.0],
    ];

    for (const [gx, gy] of poleCoords) {
      const pole = new THREE.Mesh(poleGeo, this.sharedBronzeMat);
      gridToWorld(gx, gy, 1.225, pole.position);
      pole.castShadow = true;
      this.scene.add(pole);
    }

    const spans: Array<[number, number]> = [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 6],
      [6, 7],
      [8, 9],
      [9, 10],
      [10, 11],
      [11, 0],
    ];

    const haloMat = this.track(
      new THREE.SpriteMaterial({
        map: this.textures.glowSprite,
        color: 0xffd269,
        transparent: true,
        opacity: 0.45,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );

    const bulbPositions: THREE.Vector3[] = [];
    for (let sIdx = 0; sIdx < spans.length; sIdx++) {
      const [ia, ib] = spans[sIdx]!;
      const pa = poleCoords[ia]!;
      const pb = poleCoords[ib]!;
      const start = gridToWorld(pa[0], pa[1], 2.42);
      const end = gridToWorld(pb[0], pb[1], 2.42);
      const mid = start.clone().lerp(end, 0.5);
      const dist = start.distanceTo(end);
      mid.y -= Math.min(0.65, dist * 0.065);

      const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
      const tubeGeo = this.track(new THREE.TubeGeometry(curve, 16, 0.014, 5, false));
      const wire = new THREE.Mesh(tubeGeo, wireMat);
      this.scene.add(wire);

      const bulbsOnSpan = Math.max(4, Math.floor(dist * 1.1));
      for (let b = 1; b < bulbsOnSpan; b++) {
        const pt = curve.getPoint(b / bulbsOnSpan);
        bulbPositions.push(pt);
        const halo = new THREE.Sprite(haloMat);
        halo.position.copy(pt);
        halo.scale.set(0.32, 0.32, 1);
        this.scene.add(halo);
        this.fairyBulbs.push({
          basePos: pt,
          phase: sIdx * 1.1 + b * 0.65,
          halo,
        });
      }
    }

    if (bulbPositions.length > 0) {
      const bulbGeo = this.track(new THREE.SphereGeometry(0.052, 8, 6));
      const bulbMat = this.track(new THREE.MeshBasicMaterial({ color: 0xffe596 }));
      this.fairyBulbsInstanced = new THREE.InstancedMesh(bulbGeo, bulbMat, bulbPositions.length);
      bulbPositions.forEach((p, idx) => {
        this.tmpScale.setScalar(1);
        this.tmpQuat.identity();
        this.tmpMat.compose(p, this.tmpQuat, this.tmpScale);
        this.fairyBulbsInstanced!.setMatrixAt(idx, this.tmpMat);
      });
      this.fairyBulbsInstanced.instanceMatrix.needsUpdate = true;
      this.scene.add(this.fairyBulbsInstanced);
    }
  }

  private getTextureForCategory(cat: SemanticTableCategory): THREE.CanvasTexture {
    switch (cat) {
      case 'elder_vip':
        return this.textures.clothMarigold;
      case 'accessible':
        return this.textures.clothTeal;
      case 'bride':
        return this.textures.clothCrimson;
      case 'groom_mutual':
        return this.textures.clothIvory;
      case 'frozen':
        return this.textures.clothFrozen;
      case 'disabled':
        return this.textures.clothDisabled;
    }
  }

  private initInstancedTableMeshes(): void {
    const topGeo = this.track(new THREE.CylinderGeometry(0.76, 0.775, 0.045, 28));
    // Sculpted flared pleated tablecloth skirt touching ground (bottom -> top winding = outward normals)
    const skirtProfile = [
      new THREE.Vector2(0.84, 0.0),
      new THREE.Vector2(0.805, 0.12),
      new THREE.Vector2(0.775, 0.26),
      new THREE.Vector2(0.76, 0.42),
      new THREE.Vector2(0.74, 0.438),
    ];
    const skirtGeo = this.track(new THREE.LatheGeometry(skirtProfile, 28));

    for (const cat of SEMANTIC_CATEGORIES) {
      const tex = this.getTextureForCategory(cat);
      const isFrozen = cat === 'frozen';
      const topMat = this.track(
        new THREE.MeshStandardMaterial({
          map: tex,
          bumpMap: this.textures.fabricBumpMap,
          bumpScale: isFrozen ? 0.012 : 0.022,
          roughness: isFrozen ? 0.26 : 0.76,
          metalness: isFrozen ? 0.14 : 0.02,
        }),
      );
      const skirtMat = this.track(
        new THREE.MeshStandardMaterial({
          map: tex,
          bumpMap: this.textures.fabricBumpMap,
          bumpScale: isFrozen ? 0.015 : 0.032,
          roughness: isFrozen ? 0.34 : 0.84,
          metalness: isFrozen ? 0.1 : 0.01,
          side: THREE.DoubleSide,
        }),
      );

      const topInst = new THREE.InstancedMesh(topGeo, topMat, MAX_TABLES);
      const skirtInst = new THREE.InstancedMesh(skirtGeo, skirtMat, MAX_TABLES);
      topInst.castShadow = true;
      topInst.receiveShadow = true;
      skirtInst.castShadow = true;
      skirtInst.receiveShadow = true;
      topInst.count = 0;
      skirtInst.count = 0;

      this.tableTopInstanced.set(cat, topInst);
      this.tableSkirtInstanced.set(cat, skirtInst);
      this.scene.add(skirtInst);
      this.scene.add(topInst);
    }

    // Soft ambient-occlusion ground contact shadow discs under all 44 tables
    const contactGeo = this.track(new THREE.PlaneGeometry(2.2, 2.2));
    const contactMat = this.track(
      new THREE.MeshBasicMaterial({
        map: this.textures.contactShadowTexture,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      }),
    );
    this.tableContactShadowsInstanced = new THREE.InstancedMesh(contactGeo, contactMat, MAX_TABLES);
    this.tableContactShadowsInstanced.count = 0;
    this.tableContactShadowsInstanced.renderOrder = 1;
    this.scene.add(this.tableContactShadowsInstanced);

    // Turned antique-gold compote urn base + textured floral centerpiece dome
    const urnProfile = [
      new THREE.Vector2(0.01, 0),
      new THREE.Vector2(0.08, 0),
      new THREE.Vector2(0.04, 0.04),
      new THREE.Vector2(0.032, 0.08),
      new THREE.Vector2(0.11, 0.13),
      new THREE.Vector2(0.09, 0.145),
    ];
    const urnGeo = this.track(new THREE.LatheGeometry(urnProfile, 16));
    const urnMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xd4a24c,
        roughness: 0.25,
        metalness: 0.86,
      }),
    );
    this.tableUrnsInstanced = new THREE.InstancedMesh(urnGeo, urnMat, MAX_TABLES);
    this.tableUrnsInstanced.castShadow = true;
    this.tableUrnsInstanced.count = 0;
    this.scene.add(this.tableUrnsInstanced);

    const centerpieceGeo = this.track(new THREE.IcosahedronGeometry(0.145, 1));
    const centerpieceMat = this.track(
      new THREE.MeshStandardMaterial({
        map: this.textures.foliageTexture,
        bumpMap: this.textures.foliageBumpMap,
        bumpScale: 0.025,
        roughness: 0.62,
        metalness: 0.04,
      }),
    );
    this.tableCenterpiecesInstanced = new THREE.InstancedMesh(
      centerpieceGeo,
      centerpieceMat,
      MAX_TABLES,
    );
    this.tmpColor.setHex(0xd9822b);
    this.tableCenterpiecesInstanced.setColorAt(0, this.tmpColor);
    this.tableCenterpiecesInstanced.castShadow = true;
    this.tableCenterpiecesInstanced.count = 0;
    this.scene.add(this.tableCenterpiecesInstanced);

    // Frozen tables crystalline ice rim cue
    const iceRimGeo = this.track(new THREE.TorusGeometry(0.79, 0.04, 10, 32));
    const iceRimMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xe0f2fe,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.25,
        roughness: 0.12,
        metalness: 0.18,
        transparent: true,
        opacity: 0.88,
      }),
    );
    this.frozenIceRimInstanced = new THREE.InstancedMesh(iceRimGeo, iceRimMat, MAX_TABLES);
    this.frozenIceRimInstanced.count = 0;
    this.scene.add(this.frozenIceRimInstanced);

    // Wheelchair tables glowing cyan (#06B6D4) translucent glass perimeter bounding ring
    const wcGlassGeo = this.track(new THREE.RingGeometry(0.86, 1.04, 36));
    const wcGlassMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0x06b6d4,
        transparent: true,
        opacity: 0.56,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.wcTableGlassRingInstanced = new THREE.InstancedMesh(wcGlassGeo, wcGlassMat, MAX_TABLES);
    this.wcTableGlassRingInstanced.count = 0;
    this.scene.add(this.wcTableGlassRingInstanced);

    // Conflict / Chilled alert rings (tinted per table)
    const alertGeo = this.track(new THREE.RingGeometry(0.98, 1.14, 36));
    const alertMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.alertRingsInstanced = new THREE.InstancedMesh(alertGeo, alertMat, MAX_TABLES);
    this.tmpColor.setHex(0xe11d48);
    this.alertRingsInstanced.setColorAt(0, this.tmpColor);
    this.alertRingsInstanced.count = 0;
    this.scene.add(this.alertRingsInstanced);

    // Singletons for Selected, Highlighted, Hovered, and Drag-Drop Snap Target rings
    const ringGeo = this.track(new THREE.RingGeometry(1.0, 1.18, 40));
    const makeRing = (color: number, y: number) => {
      const mat = this.track(
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = y;
      mesh.visible = false;
      this.scene.add(mesh);
      return mesh;
    };
    this.selectedRingMesh = makeRing(0x10b981, 0.028);
    this.highlightedRingMesh = makeRing(0xf59e0b, 0.03);
    this.hoveredRingMesh = makeRing(0x0f172a, 0.026);

    // Bright emerald/gold snap ring highlight for drag-and-drop
    this.dragSnapGroup = new THREE.Group();
    this.dragSnapGroup.visible = false;
    const outerSnapGeo = this.track(new THREE.RingGeometry(1.12, 1.28, 44));
    const innerSnapGeo = this.track(new THREE.RingGeometry(0.96, 1.08, 44));
    const outerSnapMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0x10b981,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    const innerSnapMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    this.dragSnapOuterRing = new THREE.Mesh(outerSnapGeo, outerSnapMat);
    this.dragSnapOuterRing.rotation.x = -Math.PI / 2;
    this.dragSnapOuterRing.position.y = 0.034;
    this.dragSnapInnerRing = new THREE.Mesh(innerSnapGeo, innerSnapMat);
    this.dragSnapInnerRing.rotation.x = -Math.PI / 2;
    this.dragSnapInnerRing.position.y = 0.036;
    this.dragSnapGroup.add(this.dragSnapOuterRing);
    this.dragSnapGroup.add(this.dragSnapInnerRing);
    this.scene.add(this.dragSnapGroup);
  }

  private initInstancedSeatMeshes(): void {
    const chairMat = this.track(
      new THREE.MeshStandardMaterial({ roughness: 0.28, metalness: 0.74 }),
    );
    const cushionMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0xf6efe2,
        bumpMap: this.textures.fabricBumpMap,
        bumpScale: 0.015,
        roughness: 0.78,
        metalness: 0.02,
      }),
    );
    const seatGeo = this.track(new THREE.BoxGeometry(0.24, 0.04, 0.24));
    const cushionGeo = this.track(new THREE.CylinderGeometry(0.105, 0.115, 0.032, 12));
    // Sculpted arched Chiavari chair backrest silhouette
    const backShape = new THREE.Shape();
    backShape.moveTo(-0.11, 0);
    backShape.lineTo(-0.11, 0.3);
    backShape.quadraticCurveTo(0, 0.38, 0.11, 0.3);
    backShape.lineTo(0.11, 0);
    backShape.lineTo(0.08, 0);
    backShape.lineTo(0.08, 0.27);
    backShape.quadraticCurveTo(0, 0.33, -0.08, 0.27);
    backShape.lineTo(-0.08, 0);
    backShape.closePath();
    const backGeo = this.track(
      new THREE.ExtrudeGeometry(backShape, {
        depth: 0.028,
        bevelEnabled: true,
        bevelThickness: 0.006,
        bevelSize: 0.005,
        bevelSegments: 2,
      }),
    );
    backGeo.center();

    this.chairSeatsInstanced = new THREE.InstancedMesh(seatGeo, chairMat, MAX_CHAIRS);
    this.chairCushionsInstanced = new THREE.InstancedMesh(cushionGeo, cushionMat, MAX_CHAIRS);
    this.chairBacksInstanced = new THREE.InstancedMesh(backGeo, chairMat, MAX_CHAIRS);
    this.chairSeatsInstanced.castShadow = true;
    this.chairCushionsInstanced.receiveShadow = true;
    this.chairBacksInstanced.castShadow = true;

    const plateProfile = [
      new THREE.Vector2(0.001, 0),
      new THREE.Vector2(0.068, 0),
      new THREE.Vector2(0.095, 0.015),
      new THREE.Vector2(0.072, 0.018),
      new THREE.Vector2(0.055, 0.006),
      new THREE.Vector2(0.001, 0.006),
    ];
    const plateGeo = this.track(new THREE.LatheGeometry(plateProfile, 16));
    const plateMat = this.track(
      new THREE.MeshStandardMaterial({ color: 0xfbf8f1, roughness: 0.16, metalness: 0.08 }),
    );
    this.platesInstanced = new THREE.InstancedMesh(plateGeo, plateMat, MAX_PLATES);

    // Tailored seated wedding guest torso & shawl collar silhouette
    const torsoProfile = [
      new THREE.Vector2(0.001, -0.11),
      new THREE.Vector2(0.115, -0.11),
      new THREE.Vector2(0.105, -0.02),
      new THREE.Vector2(0.125, 0.06),
      new THREE.Vector2(0.075, 0.11),
      new THREE.Vector2(0.042, 0.125),
      new THREE.Vector2(0.001, 0.125),
    ];
    const bodyGeo = this.track(new THREE.LatheGeometry(torsoProfile, 14));
    const headGeo = this.track(new THREE.SphereGeometry(0.07, 14, 12));
    headGeo.scale(0.92, 1.06, 0.94);

    const guestBodyMat = this.track(
      new THREE.MeshStandardMaterial({
        bumpMap: this.textures.fabricBumpMap,
        bumpScale: 0.015,
        roughness: 0.7,
        metalness: 0.04,
      }),
    );
    const guestHeadMat = this.track(
      new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.02 }),
    );
    this.guestBodiesInstanced = new THREE.InstancedMesh(bodyGeo, guestBodyMat, MAX_GUESTS);
    this.guestHeadsInstanced = new THREE.InstancedMesh(headGeo, guestHeadMat, MAX_GUESTS);
    this.guestBodiesInstanced.castShadow = true;
    this.guestHeadsInstanced.castShadow = true;

    // Subtle crisp role dot indicator badges
    const dotGeo = this.track(new THREE.PlaneGeometry(0.13, 0.13));
    const dotMat = this.track(
      new THREE.MeshBasicMaterial({
        map: this.textures.guestDotSprite,
        transparent: true,
        alphaTest: 0.2,
        depthWrite: false,
      }),
    );
    this.guestDotsInstanced = new THREE.InstancedMesh(dotGeo, dotMat, MAX_GUESTS);
    this.guestDotsInstanced.renderOrder = 5;

    const lockGeo = this.track(new THREE.OctahedronGeometry(0.065, 0));
    const lockMat = this.track(new THREE.MeshBasicMaterial({ color: 0x06b6d4 }));
    this.lockPinsInstanced = new THREE.InstancedMesh(lockGeo, lockMat, MAX_LOCKS);

    const wcRingGeo = this.track(new THREE.RingGeometry(0.16, 0.22, 18));
    const wcRingMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0x06b6d4,
        transparent: true,
        opacity: 0.82,
        side: THREE.DoubleSide,
      }),
    );
    this.wcChairRingsInstanced = new THREE.InstancedMesh(wcRingGeo, wcRingMat, MAX_GUESTS);

    // Pre-initialize instanceColor buffers before setting .count = 0
    this.tmpColor.setHex(0xd4a34f);
    this.chairSeatsInstanced.setColorAt(0, this.tmpColor);
    this.chairBacksInstanced.setColorAt(0, this.tmpColor);
    this.guestBodiesInstanced.setColorAt(0, this.tmpColor);
    this.guestHeadsInstanced.setColorAt(0, this.tmpColor);
    this.guestDotsInstanced.setColorAt(0, this.tmpColor);

    this.chairSeatsInstanced.count = 0;
    this.chairCushionsInstanced.count = 0;
    this.chairBacksInstanced.count = 0;
    this.platesInstanced.count = 0;
    this.guestBodiesInstanced.count = 0;
    this.guestHeadsInstanced.count = 0;
    this.guestDotsInstanced.count = 0;
    this.lockPinsInstanced.count = 0;
    this.wcChairRingsInstanced.count = 0;

    this.scene.add(this.chairSeatsInstanced);
    this.scene.add(this.chairCushionsInstanced);
    this.scene.add(this.chairBacksInstanced);
    this.scene.add(this.platesInstanced);
    this.scene.add(this.guestBodiesInstanced);
    this.scene.add(this.guestHeadsInstanced);
    this.scene.add(this.guestDotsInstanced);
    this.scene.add(this.lockPinsInstanced);
    this.scene.add(this.wcChairRingsInstanced);
  }

  private createHeaterVisual(heater: Heater): HeaterVisual {
    const group = new THREE.Group();
    gridToWorld(heater.x, heater.y, 0, group.position);

    const aoMat = this.track(
      new THREE.MeshBasicMaterial({
        map: this.textures.contactShadowTexture,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
      }),
    );
    const aoMesh = new THREE.Mesh(this.track(new THREE.PlaneGeometry(1.35, 1.35)), aoMat);
    aoMesh.rotation.x = -Math.PI / 2;
    aoMesh.position.y = 0.008;
    group.add(aoMesh);

    const poleMat = this.track(
      new THREE.MeshStandardMaterial({
        color: heater.isActive ? 0x6f5a44 : 0x475569,
        roughness: heater.isActive ? 0.28 : 0.85,
        metalness: heater.isActive ? 0.82 : 0.14,
      }),
    );
    const burnerMat = this.track(
      new THREE.MeshStandardMaterial({
        color: heater.isActive ? 0xff9f38 : 0x1e293b,
        emissive: 0xff6b00,
        emissiveIntensity: heater.isActive ? 1.8 : 0,
        roughness: heater.isActive ? 0.35 : 0.9,
      }),
    );
    const cageMat = this.track(
      new THREE.MeshStandardMaterial({
        color: 0x3f4754,
        roughness: 0.35,
        metalness: 0.85,
        wireframe: true,
      }),
    );
    const domeMat = this.track(
      new THREE.MeshStandardMaterial({
        color: heater.isActive ? 0xd9a84e : 0x334155,
        roughness: heater.isActive ? 0.26 : 0.9,
        metalness: heater.isActive ? 0.78 : 0.12,
        side: THREE.DoubleSide,
      }),
    );

    const base = new THREE.Mesh(this.heaterBaseGeo, this.sharedBronzeMat);
    base.position.y = 0.055;
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);

    const pole = new THREE.Mesh(this.heaterPoleGeo, poleMat);
    pole.position.y = 0.67;
    pole.castShadow = true;
    group.add(pole);

    const burner = new THREE.Mesh(this.heaterBurnerGeo, burnerMat);
    burner.position.y = 1.38;
    group.add(burner);

    const cage = new THREE.Mesh(
      this.track(new THREE.CylinderGeometry(0.155, 0.145, 0.29, 10, 2, true)),
      cageMat,
    );
    cage.position.y = 1.38;
    group.add(cage);

    const dome = new THREE.Mesh(this.heaterDomeGeo, domeMat);
    dome.position.y = 1.48;
    dome.castShadow = true;
    group.add(dome);

    const heatDomeFx = createHeaterHeatDomeFx(this.textures.glowSprite);
    heatDomeFx.update(0, heater.isActive, true);
    group.add(heatDomeFx.group);

    const hitMesh = new THREE.Mesh(this.heaterHitGeo, this.sharedHitMat);
    hitMesh.position.y = 0.88;
    hitMesh.userData = { kind: 'heater', id: heater.id };
    group.add(hitMesh);

    this.heaterGroup.add(group);
    return {
      id: heater.id,
      group,
      hitMesh,
      burnerMat,
      domeMat,
      poleMat,
      heatDomeFx,
      lastIsActive: heater.isActive,
    };
  }

  private spawnSmokeBurst(worldPos: THREE.Vector3): void {
    const rng = createSeededNoise(Math.round(worldPos.x * 100 + performance.now()) & 0xffff);
    const now = performance.now();
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.textures.smokeSprite,
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(worldPos.x, 1.5 + rng() * 0.25, worldPos.z);
      sprite.scale.setScalar(0.35);
      this.smokeGroup.add(sprite);
      this.smokeParticles.push({
        sprite,
        origin: sprite.position.clone(),
        bornAt: now + i * 95,
        durationMs: 2600 + rng() * 900,
        driftX: (rng() - 0.5) * 0.9,
        driftZ: (rng() - 0.5) * 0.9,
        spin: (rng() - 0.5) * 1.4,
      });
    }
  }

  private clearDiffOverlayHeads(): void {
    if (this.diffOverlayHeadMesh) {
      this.diffOverlayGroup.remove(this.diffOverlayHeadMesh);
      this.diffOverlayHeadMesh.dispose();
      this.diffOverlayHeadMesh = null;
    }
    if (this.diffOverlayOriginMesh) {
      this.diffOverlayGroup.remove(this.diffOverlayOriginMesh);
      this.diffOverlayOriginMesh.dispose();
      this.diffOverlayOriginMesh = null;
    }
  }

  private syncMoveArcsAndDiff(state: DioramaInputState): void {
    const anim = state.activeMoveAnimation;
    const diffActive = Boolean(state.moveDiffOverlayActive);
    const animMoves = anim && anim.moves.length > 0 ? anim.moves : [];
    const diffMoves = diffActive ? (state.event.currentPlan.diff?.movedGuests ?? []) : [];

    const animKey = anim && animMoves.length > 0 ? `${anim.startedAt}:${animMoves.length}` : '';
    const diffKey =
      diffActive && diffMoves.length > 0
        ? `${state.event.activeVersion}:${diffMoves.map((m) => `${m.guestId}:${m.fromTableId ?? ''}>${m.toTableId ?? ''}`).join('|')}`
        : '';

    if (animKey === this.activeMoveAnimKey && diffKey === this.lastMoveDiffKey) {
      return;
    }
    this.activeMoveAnimKey = animKey;
    this.lastMoveDiffKey = diffKey;
    this.clearDiffOverlayHeads();

    const tableById = new Map<string, Table>(state.event.tables.map((t) => [t.id, t]));
    const guestById = new Map<string, Guest>(state.event.guests.map((g) => [g.id, g]));

    const buildArcInputs = (
      moves: typeof diffMoves,
    ): Array<{ input: MoveArcInput; fromPos: THREE.Vector3; toPos: THREE.Vector3 }> => {
      const results: Array<{ input: MoveArcInput; fromPos: THREE.Vector3; toPos: THREE.Vector3 }> =
        [];
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i]!;
        const fromT = m.fromTableId ? tableById.get(m.fromTableId) : undefined;
        const toT = m.toTableId ? tableById.get(m.toTableId) : undefined;
        const sx = fromT ? fromT.x : VENUE_BOUNDS.gatePos.x;
        const sy = fromT ? fromT.y : VENUE_BOUNDS.gatePos.y;
        const ex = toT ? toT.x : VENUE_BOUNDS.gatePos.x;
        const ey = toT ? toT.y : VENUE_BOUNDS.gatePos.y;

        const fromWorld = gridToWorld(sx, sy, 0.56);
        const toWorld = gridToWorld(ex, ey, 0.56);
        if (fromWorld.distanceTo(toWorld) < 0.05) continue;

        const guest = guestById.get(m.guestId);
        const isThermalRescue =
          m.fromTableId !== null &&
          Boolean(guest && isElderOrInfantGuest(guest)) &&
          Boolean(fromT && toT && toT.warmthScore > fromT.warmthScore);

        const reason: MoveArcInput['reason'] =
          m.fromTableId === null ? 'rsvp' : isThermalRescue ? 'thermal' : 'rebalance';
        const colorHex =
          reason === 'rsvp' ? 0x10b981 : reason === 'thermal' ? 0xf59e0b : 0x38bdf8;

        results.push({
          input: {
            id: `${m.guestId}:${m.fromTableId ?? 'new'}>${m.toTableId ?? 'out'}`,
            fromWorld,
            toWorld,
            colorHex,
            guestName: m.guestName,
            reason,
          },
          fromPos: fromWorld,
          toPos: toWorld,
        });
      }
      return results;
    };

    if (anim && animMoves.length > 0 && !diffActive) {
      const built = buildArcInputs(animMoves);
      this.moveArcsFx.sync(
        built.map((b) => b.input),
        anim.startedAt,
        anim.durationMs,
        false,
      );
      return;
    }

    if (diffActive && diffMoves.length > 0) {
      const built = buildArcInputs(diffMoves);
      this.moveArcsFx.sync(
        built.map((b) => b.input),
        null,
        1200,
        true,
      );

      if (built.length > 0 && this.diffOverlayMat) {
        const headMesh = new THREE.InstancedMesh(
          this.diffHeadGeo,
          this.diffOverlayMat,
          built.length,
        );
        const originMesh = new THREE.InstancedMesh(
          this.diffOriginGeo,
          this.diffOverlayMat,
          built.length,
        );
        headMesh.renderOrder = 4;
        originMesh.renderOrder = 4;

        const upAxis = new THREE.Vector3(0, 1, 0);
        const dir = new THREE.Vector3();

        for (let i = 0; i < built.length; i++) {
          const item = built[i]!;
          this.tmpColor.setHex(item.input.colorHex);

          this.tmpQuat.identity();
          this.tmpScale.setScalar(1);
          this.tmpMat.compose(item.fromPos, this.tmpQuat, this.tmpScale);
          originMesh.setMatrixAt(i, this.tmpMat);
          originMesh.setColorAt(i, this.tmpColor);

          const dist = item.fromPos.distanceTo(item.toPos);
          const mid = item.fromPos.clone().lerp(item.toPos, 0.5);
          mid.y += 1.65 + Math.min(2.8, dist * 0.18);
          const curve = new THREE.QuadraticBezierCurve3(item.fromPos, mid, item.toPos);
          curve.getPoint(0.94, this.tmpPos);
          curve.getTangent(0.94, dir).normalize();
          this.tmpQuat.setFromUnitVectors(upAxis, dir);
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          headMesh.setMatrixAt(i, this.tmpMat);
          headMesh.setColorAt(i, this.tmpColor);
        }

        headMesh.instanceMatrix.needsUpdate = true;
        originMesh.instanceMatrix.needsUpdate = true;
        if (headMesh.instanceColor) headMesh.instanceColor.needsUpdate = true;
        if (originMesh.instanceColor) originMesh.instanceColor.needsUpdate = true;
        this.diffOverlayHeadMesh = headMesh;
        this.diffOverlayOriginMesh = originMesh;
        this.diffOverlayGroup.add(headMesh);
        this.diffOverlayGroup.add(originMesh);
      }
      return;
    }

    this.moveArcsFx.sync([], null, 0, false);
  }

  private syncConflictTethers(state: DioramaInputState): void {
    const tableById = new Map<string, Table>(state.event.tables.map((t) => [t.id, t]));
    const assignments = state.event.currentPlan.assignments;
    const tethers: ConflictTetherInput[] = [];
    const seenPairs = new Set<string>();

    for (const v of state.event.currentPlan.violations) {
      if (v.code !== 'KEEP_APART_BROKEN' && v.code !== 'TRANSITIVE_CYCLE') continue;
      if (v.affectedGuestIds.length >= 2) {
        const gA = v.affectedGuestIds[0]!;
        const gB = v.affectedGuestIds[1]!;
        const tAId = assignments[gA] ?? v.affectedTableIds[0];
        const tBId = assignments[gB] ?? v.affectedTableIds[1] ?? tAId;
        const tA = tAId ? tableById.get(tAId) : undefined;
        const tB = tBId ? tableById.get(tBId) : undefined;
        if (!tA || !tB) continue;

        const key = [tA.id, tB.id, v.code].sort().join(':');
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);

        const fromWorld = gridToWorld(tA.x, tA.y, 0.72);
        const toWorld = gridToWorld(tB.x, tB.y, 0.72);
        if (tA.id === tB.id) {
          fromWorld.x -= 0.55;
          toWorld.x += 0.55;
        }

        const constraint = state.event.constraints.find(
          (c) =>
            (c.guestAId === gA && c.guestBId === gB) ||
            (c.guestAId === gB && c.guestBId === gA),
        );
        const label = constraint?.reason
          ? `Keep-Apart (${constraint.reason})`
          : v.code === 'TRANSITIVE_CYCLE'
            ? 'Constraint Cycle'
            : 'Keep-Apart Conflict';

        tethers.push({
          id: `tether-${v.id}`,
          fromWorld,
          toWorld,
          label,
          isResolved: false,
        });
      }
    }

    this.conflictTethersFx.sync(tethers);
  }

  public updateState(nextState: DioramaInputState): void {
    this.currentState = nextState;
    const { event } = nextState;

    gridToWorld(event.djZone.x, event.djZone.y, 0.03, this.djZonePos);
    this.djZoneRadius = event.djZone.radius;

    const guestById = new Map<string, Guest>(event.guests.map((g) => [g.id, g]));
    const occupantsByTable = new Map<string, Guest[]>();
    for (const t of event.tables) {
      occupantsByTable.set(t.id, []);
    }
    for (const [gid, tid] of Object.entries(event.currentPlan.assignments)) {
      const g = guestById.get(gid);
      const list = occupantsByTable.get(tid);
      if (g && list) list.push(g);
    }

    const hardConflictTables = new Set<string>();
    const violationByTable = new Map<string, Violation>();
    for (const v of event.currentPlan.violations) {
      for (const tid of v.affectedTableIds) {
        if (
          v.code === 'KEEP_APART_BROKEN' ||
          v.code === 'CAPACITY_EXCEEDED' ||
          v.code === 'WHEELCHAIR_LIMIT' ||
          v.code === 'LOCK_VIOLATED'
        ) {
          hardConflictTables.add(tid);
        }
        if (!violationByTable.has(tid)) {
          violationByTable.set(tid, v);
        }
      }
    }

    const seenTables = new Set<string>();
    this.tableHitMeshes.length = 0;
    this.hitMeshes.length = 0;

    const categoryCounts: Record<SemanticTableCategory, number> = {
      elder_vip: 0,
      accessible: 0,
      bride: 0,
      groom_mutual: 0,
      frozen: 0,
      disabled: 0,
    };

    let contactShadowCount = 0;
    let centerpieceCount = 0;
    let frozenRimCount = 0;
    let wcTableRingCount = 0;
    let alertCount = 0;

    let chairCount = 0;
    let plateCount = 0;
    let guestCount = 0;
    let lockCount = 0;
    let wcRingCount = 0;

    const newConflictAnchors: Array<{
      id: string;
      text: string;
      tone: 'crimson' | 'amber';
      world: THREE.Vector3;
    }> = [];

    this.selectedRingMesh.visible = false;
    this.highlightedRingMesh.visible = false;
    this.hoveredRingMesh.visible = false;

    event.tables.forEach((table) => {
      seenTables.add(table.id);
      const occupants = occupantsByTable.get(table.id) ?? [];
      let tm = this.tableMetas.get(table.id);
      if (!tm) {
        const hitMesh = new THREE.Mesh(this.tableHitGeo, this.sharedHitMat);
        hitMesh.userData = { kind: 'table', id: table.id };
        this.tableHitGroup.add(hitMesh);
        tm = {
          id: table.id,
          table,
          hitMesh,
          worldPos: new THREE.Vector3(),
          occupantCount: occupants.length,
          effectiveCapacity: table.capacity,
          hasChilledAlert: false,
          hasConflictAlert: false,
          isFrozen: table.isFrozen,
          isSelected: false,
          isHighlighted: false,
          isHovered: false,
        };
        this.tableMetas.set(table.id, tm);
      }

      tm.table = table;
      gridToWorld(table.x, table.y, 0, tm.worldPos);
      tm.hitMesh.position.set(tm.worldPos.x, 0.44, tm.worldPos.z);

      const category = classifyTableSemantics(table, occupants);
      const catIdx = categoryCounts[category];
      if (catIdx < MAX_TABLES) {
        const topInst = this.tableTopInstanced.get(category);
        const skirtInst = this.tableSkirtInstanced.get(category);
        if (topInst && skirtInst) {
          this.tmpQuat.identity();
          this.tmpScale.setScalar(1);

          this.tmpPos.set(tm.worldPos.x, 0.0, tm.worldPos.z);
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          skirtInst.setMatrixAt(catIdx, this.tmpMat);

          this.tmpPos.set(tm.worldPos.x, 0.438, tm.worldPos.z);
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          topInst.setMatrixAt(catIdx, this.tmpMat);

          categoryCounts[category] = catIdx + 1;
        }
      }

      if (contactShadowCount < MAX_TABLES) {
        this.tmpPos.set(tm.worldPos.x, 0.008, tm.worldPos.z);
        this.tmpQuat.setFromEuler(this.tmpEuler.set(-Math.PI / 2, 0, 0));
        this.tmpScale.setScalar(1);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.tableContactShadowsInstanced.setMatrixAt(contactShadowCount, this.tmpMat);
        contactShadowCount += 1;
      }

      if (centerpieceCount < MAX_TABLES) {
        this.tmpQuat.identity();
        this.tmpScale.setScalar(1);
        this.tmpPos.set(tm.worldPos.x, 0.46, tm.worldPos.z);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.tableUrnsInstanced.setMatrixAt(centerpieceCount, this.tmpMat);

        this.tmpPos.set(tm.worldPos.x, 0.61, tm.worldPos.z);
        this.tmpScale.set(1.05, 0.72, 1.05);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.tableCenterpiecesInstanced.setMatrixAt(centerpieceCount, this.tmpMat);
        this.tmpColor.setHex(tableCategoryAccentColor(category));
        this.tableCenterpiecesInstanced.setColorAt(centerpieceCount, this.tmpColor);
        centerpieceCount += 1;
      }

      const wcCount = occupants.filter((g) => g.tags.includes('wheelchair')).length;
      const effCap = getEffectiveCapacity(table, wcCount, event.config);
      const isOverCap = occupants.length > effCap;
      const hasElder = occupants.some(isElderOrInfantGuest);
      const isChilledElder =
        !table.isDisabled && hasElder && table.warmthScore < event.config.warmZoneThreshold;
      const hasConflict = isOverCap || hardConflictTables.has(table.id);

      tm.occupantCount = occupants.length;
      tm.effectiveCapacity = effCap;
      tm.isFrozen = table.isFrozen;
      tm.hasChilledAlert = isChilledElder;
      tm.hasConflictAlert = hasConflict;
      tm.isSelected = nextState.selectedTableId === table.id;
      tm.isHighlighted = nextState.highlightedTableId === table.id;
      tm.isHovered = this.hoveredTableId === table.id;

      // Frozen crystalline ice rim cue
      if (table.isFrozen && !table.isDisabled && frozenRimCount < MAX_TABLES) {
        this.tmpPos.set(tm.worldPos.x, 0.455, tm.worldPos.z);
        this.tmpQuat.setFromEuler(this.tmpEuler.set(Math.PI / 2, 0, 0));
        this.tmpScale.setScalar(1);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.frozenIceRimInstanced.setMatrixAt(frozenRimCount, this.tmpMat);
        frozenRimCount += 1;
      }

      // Wheelchair table glowing cyan translucent glass perimeter bounding ring
      if (
        !table.isDisabled &&
        (table.wheelchairSlots > 0 || wcCount > 0) &&
        wcTableRingCount < MAX_TABLES
      ) {
        this.tmpPos.set(tm.worldPos.x, 0.02, tm.worldPos.z);
        this.tmpQuat.setFromEuler(this.tmpEuler.set(-Math.PI / 2, 0, 0));
        this.tmpScale.setScalar(1);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.wcTableGlassRingInstanced.setMatrixAt(wcTableRingCount, this.tmpMat);
        wcTableRingCount += 1;
      }

      // Conflict / Chilled alert ring
      if ((hasConflict || isChilledElder) && alertCount < MAX_TABLES) {
        this.alertRingPositions[alertCount * 3] = tm.worldPos.x;
        this.alertRingPositions[alertCount * 3 + 1] = 0.024;
        this.alertRingPositions[alertCount * 3 + 2] = tm.worldPos.z;
        this.tmpPos.set(tm.worldPos.x, 0.024, tm.worldPos.z);
        this.tmpQuat.setFromEuler(this.tmpEuler.set(-Math.PI / 2, 0, 0));
        this.tmpScale.setScalar(1);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.alertRingsInstanced.setMatrixAt(alertCount, this.tmpMat);
        this.tmpColor.setHex(hasConflict ? 0xe11d48 : 0xf59e0b);
        this.alertRingsInstanced.setColorAt(alertCount, this.tmpColor);
        alertCount += 1;
      }

      if (tm.isSelected) {
        this.selectedRingMesh.position.set(tm.worldPos.x, 0.028, tm.worldPos.z);
        this.selectedRingMesh.visible = true;
      }
      if (tm.isHighlighted) {
        this.highlightedRingMesh.position.set(tm.worldPos.x, 0.03, tm.worldPos.z);
        this.highlightedRingMesh.visible = true;
      }
      if (tm.isHovered && !tm.isSelected) {
        this.hoveredRingMesh.position.set(tm.worldPos.x, 0.026, tm.worldPos.z);
        this.hoveredRingMesh.visible = true;
      }

      if (newConflictAnchors.length < 4 && (hasConflict || isChilledElder)) {
        const v = violationByTable.get(table.id);
        let text = isOverCap ? 'OVER CAPACITY' : isChilledElder ? 'CHILLED ELDERS' : 'CONFLICT';
        if (v?.code === 'KEEP_APART_BROKEN') text = 'CONFLICT: KEEP-APART';
        else if (v?.code === 'WHEELCHAIR_LIMIT') text = 'WHEELCHAIR BUFFER';
        else if (v?.code === 'COLD_ELDER') text = 'CHILLED ELDERS';
        newConflictAnchors.push({
          id: `callout-${table.id}`,
          text: `${table.label} · ${text}`,
          tone: hasConflict ? 'crimson' : 'amber',
          world: gridToWorld(table.x, table.y, 1.08),
        });
      }

      this.tableHitMeshes.push(tm.hitMesh);
      this.hitMeshes.push(tm.hitMesh);

      // Populate instanced Chiavari chairs, plates, seated guests & billboard dots
      const seatTotal = Math.max(table.capacity, occupants.length);
      const chairR = 0.94;
      const plateR = 0.52;
      const tableBase = tm.worldPos;

      for (let s = 0; s < seatTotal; s++) {
        const ang = (s / Math.max(1, seatTotal)) * Math.PI * 2 - Math.PI / 2;
        const cos = Math.cos(ang);
        const sin = Math.sin(ang);
        const guest = occupants[s];

        if (chairCount < MAX_CHAIRS) {
          this.tmpEuler.set(0, -ang + Math.PI / 2, 0);
          this.tmpQuat.setFromEuler(this.tmpEuler);
          this.tmpScale.setScalar(1);

          this.tmpPos.set(tableBase.x + cos * chairR, 0.25, tableBase.z + sin * chairR);
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.chairSeatsInstanced.setMatrixAt(chairCount, this.tmpMat);

          this.tmpPos.set(tableBase.x + cos * chairR, 0.285, tableBase.z + sin * chairR);
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.chairCushionsInstanced.setMatrixAt(chairCount, this.tmpMat);

          this.tmpPos.set(
            tableBase.x + cos * (chairR + 0.115),
            0.44,
            tableBase.z + sin * (chairR + 0.115),
          );
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.chairBacksInstanced.setMatrixAt(chairCount, this.tmpMat);

          const chairHex = table.isDisabled
            ? 0x64748b
            : guest?.tags.includes('wheelchair')
              ? 0x17869a
              : 0xcfa455;
          this.tmpColor.setHex(chairHex);
          this.chairSeatsInstanced.setColorAt(chairCount, this.tmpColor);
          this.chairBacksInstanced.setColorAt(chairCount, this.tmpColor);
          chairCount += 1;
        }

        if (plateCount < MAX_PLATES && !table.isDisabled) {
          this.tmpPos.set(tableBase.x + cos * plateR, 0.462, tableBase.z + sin * plateR);
          this.tmpQuat.identity();
          this.tmpScale.setScalar(1);
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.platesInstanced.setMatrixAt(plateCount, this.tmpMat);
          plateCount += 1;
        }

        if (guest && guestCount < MAX_GUESTS) {
          const isSelectedGuest = nextState.selectedGuestId === guest.id;
          const gScale = isSelectedGuest ? 1.24 : 1.0;
          this.tmpQuat.identity();
          this.tmpScale.setScalar(gScale);

          const gx = tableBase.x + cos * (chairR - 0.02);
          const gz = tableBase.z + sin * (chairR - 0.02);

          this.tmpPos.set(gx, 0.41, gz);
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.guestBodiesInstanced.setMatrixAt(guestCount, this.tmpMat);

          this.tmpPos.y = 0.59;
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.guestHeadsInstanced.setMatrixAt(guestCount, this.tmpMat);

          const attireHex = isSelectedGuest ? 0x16805a : guestAttireColor(guest);
          this.tmpColor.setHex(attireHex);
          this.guestBodiesInstanced.setColorAt(guestCount, this.tmpColor);

          const hairHex = guestHairColor(guest);
          this.tmpColor.setHex(hairHex);
          this.guestHeadsInstanced.setColorAt(guestCount, this.tmpColor);

          // Role indicator dot color
          const dotColorHex = isSelectedGuest ? 0x10b981 : guestMarkerColor(guest);
          this.tmpColor.setHex(dotColorHex);

          // Store billboard dot coordinates & scale
          this.guestDotPositions[guestCount * 3] = gx;
          this.guestDotPositions[guestCount * 3 + 1] = 0.74;
          this.guestDotPositions[guestCount * 3 + 2] = gz;
          this.guestDotScales[guestCount] = isSelectedGuest ? 1.38 : 1.0;
          this.guestDotsInstanced.setColorAt(guestCount, this.tmpColor);

          guestCount += 1;

          if (guest.isLocked && lockCount < MAX_LOCKS) {
            this.tmpPos.set(gx, 0.85, gz);
            this.tmpScale.setScalar(1);
            this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
            this.lockPinsInstanced.setMatrixAt(lockCount, this.tmpMat);
            lockCount += 1;
          }

          if (guest.tags.includes('wheelchair') && wcRingCount < MAX_GUESTS) {
            this.tmpPos.set(tableBase.x + cos * chairR, 0.025, tableBase.z + sin * chairR);
            this.tmpQuat.setFromEuler(this.tmpEuler.set(-Math.PI / 2, 0, 0));
            this.tmpScale.setScalar(1);
            this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
            this.wcChairRingsInstanced.setMatrixAt(wcRingCount, this.tmpMat);
            wcRingCount += 1;
          }
        }
      }
    });

    // Remove stale table hit meshes if tables shrunk
    for (const [id, tm] of this.tableMetas.entries()) {
      if (!seenTables.has(id)) {
        this.tableHitGroup.remove(tm.hitMesh);
        this.tableMetas.delete(id);
      }
    }

    for (const cat of SEMANTIC_CATEGORIES) {
      const topInst = this.tableTopInstanced.get(cat);
      const skirtInst = this.tableSkirtInstanced.get(cat);
      const count = categoryCounts[cat];
      if (topInst && skirtInst) {
        topInst.count = count;
        skirtInst.count = count;
        topInst.instanceMatrix.needsUpdate = true;
        skirtInst.instanceMatrix.needsUpdate = true;
      }
    }

    this.tableContactShadowsInstanced.count = contactShadowCount;
    this.tableContactShadowsInstanced.instanceMatrix.needsUpdate = true;

    this.tableUrnsInstanced.count = centerpieceCount;
    this.tableUrnsInstanced.instanceMatrix.needsUpdate = true;

    this.tableCenterpiecesInstanced.count = centerpieceCount;
    this.tableCenterpiecesInstanced.instanceMatrix.needsUpdate = true;
    if (this.tableCenterpiecesInstanced.instanceColor) {
      this.tableCenterpiecesInstanced.instanceColor.needsUpdate = true;
    }

    this.frozenIceRimInstanced.count = frozenRimCount;
    this.frozenIceRimInstanced.instanceMatrix.needsUpdate = true;

    this.wcTableGlassRingInstanced.count = wcTableRingCount;
    this.wcTableGlassRingInstanced.instanceMatrix.needsUpdate = true;

    this.alertRingCount = alertCount;
    this.alertRingsInstanced.count = alertCount;
    this.alertRingsInstanced.instanceMatrix.needsUpdate = true;
    if (this.alertRingsInstanced.instanceColor) {
      this.alertRingsInstanced.instanceColor.needsUpdate = true;
    }

    this.chairSeatsInstanced.count = chairCount;
    this.chairCushionsInstanced.count = chairCount;
    this.chairBacksInstanced.count = chairCount;
    this.platesInstanced.count = plateCount;
    this.guestBodiesInstanced.count = guestCount;
    this.guestHeadsInstanced.count = guestCount;
    this.guestDotCount = guestCount;
    this.guestDotsInstanced.count = guestCount;
    this.lockPinsInstanced.count = lockCount;
    this.wcChairRingsInstanced.count = wcRingCount;

    this.chairSeatsInstanced.instanceMatrix.needsUpdate = true;
    this.chairCushionsInstanced.instanceMatrix.needsUpdate = true;
    this.chairBacksInstanced.instanceMatrix.needsUpdate = true;
    this.platesInstanced.instanceMatrix.needsUpdate = true;
    this.guestBodiesInstanced.instanceMatrix.needsUpdate = true;
    this.guestHeadsInstanced.instanceMatrix.needsUpdate = true;
    this.lockPinsInstanced.instanceMatrix.needsUpdate = true;
    this.wcChairRingsInstanced.instanceMatrix.needsUpdate = true;

    if (this.chairSeatsInstanced.instanceColor) this.chairSeatsInstanced.instanceColor.needsUpdate = true;
    if (this.chairBacksInstanced.instanceColor) this.chairBacksInstanced.instanceColor.needsUpdate = true;
    if (this.guestBodiesInstanced.instanceColor) this.guestBodiesInstanced.instanceColor.needsUpdate = true;
    if (this.guestHeadsInstanced.instanceColor) this.guestHeadsInstanced.instanceColor.needsUpdate = true;
    if (this.guestDotsInstanced.instanceColor) this.guestDotsInstanced.instanceColor.needsUpdate = true;

    this.conflictAnchors = newConflictAnchors;
    this.updateDragTargetPosition();

    // Sync heaters
    const seenHeaters = new Set<string>();
    for (const heater of event.heaters) {
      seenHeaters.add(heater.id);
      let hv = this.heaterVisuals.get(heater.id);
      if (!hv) {
        hv = this.createHeaterVisual(heater);
        this.heaterVisuals.set(heater.id, hv);
      }
      gridToWorld(heater.x, heater.y, 0, hv.group.position);

      const wasActive = hv.lastIsActive;
      if (wasActive && !heater.isActive) {
        this.spawnSmokeBurst(hv.group.position);
      }
      hv.lastIsActive = heater.isActive;

      const isHovered = this.hoveredHeaterId === heater.id;
      hv.burnerMat.emissiveIntensity = heater.isActive ? 1.8 : 0;
      hv.burnerMat.color.setHex(heater.isActive ? 0xff9f38 : 0x1e293b);
      hv.burnerMat.roughness = heater.isActive ? 0.35 : 0.9;
      hv.domeMat.color.setHex(getHeaterDomeHex(heater.isActive, isHovered));
      hv.domeMat.metalness = heater.isActive ? 0.78 : 0.12;
      hv.domeMat.roughness = heater.isActive ? 0.26 : 0.9;
      hv.poleMat.color.setHex(heater.isActive ? 0x6f5a44 : 0x475569);
      hv.poleMat.metalness = heater.isActive ? 0.82 : 0.14;
      hv.poleMat.roughness = heater.isActive ? 0.28 : 0.85;

      // Immediately extinguish or snap HeatDomeFx so transitions never lag behind state
      if (!heater.isActive || wasActive !== heater.isActive) {
        hv.heatDomeFx.update(performance.now() * 0.001, heater.isActive, true);
      }

      this.hitMeshes.unshift(hv.hitMesh);
    }

    if (
      nextState.lastHeaterOutage &&
      nextState.lastHeaterOutage.at !== this.lastProcessedOutageAt &&
      Date.now() - nextState.lastHeaterOutage.at < 2500
    ) {
      this.lastProcessedOutageAt = nextState.lastHeaterOutage.at;
      const hv = this.heaterVisuals.get(nextState.lastHeaterOutage.heaterId);
      if (hv && this.smokeParticles.length < 18) {
        this.spawnSmokeBurst(hv.group.position);
      }
    }

    for (const [id, hv] of this.heaterVisuals.entries()) {
      if (!seenHeaters.has(id)) {
        hv.heatDomeFx.dispose();
        hv.burnerMat.dispose();
        hv.domeMat.dispose();
        hv.poleMat.dispose();
        this.heaterGroup.remove(hv.group);
        this.heaterVisuals.delete(id);
      }
    }

    this.syncMoveArcsAndDiff(nextState);
    this.syncConflictTethers(nextState);
    this.syncHeatmapLayer(nextState);

    if (this.reducedMotion || this.rafId === 0) {
      this.renderOneFrame(performance.now());
    }
  }

  private syncHeatmapLayer(state: DioramaInputState): void {
    const mode: HeatmapOverlayMode = state.heatmapMode ?? 'off';
    if (mode === 'off') {
      this.heatmapMesh.visible = false;
      this.lastHeatmapKey = 'off';
      return;
    }

    const { event } = state;
    const key = buildHeatmapCacheKey(
      mode,
      event.heaters,
      event.draughtZones,
      event.djZone,
      event.config.warmZoneThreshold,
    );
    if (key !== this.lastHeatmapKey) {
      this.lastHeatmapKey = key;
      paintHeatmapToCanvas(
        this.heatmapCanvas,
        mode,
        event.heaters,
        event.draughtZones,
        event.djZone,
        event.config.warmZoneThreshold,
      );
      this.heatmapTexture.needsUpdate = true;
    }
    this.heatmapMesh.visible = true;
  }

  public resize(width: number, height: number, refit = false): void {
    const w = Math.max(240, Math.floor(width));
    const h = Math.max(240, Math.floor(height));
    const prevW = this.viewportWidth;
    const prevH = this.viewportHeight;
    this.viewportWidth = w;
    this.viewportHeight = h;

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);

    if (refit || (prevW === 960 && prevH === 620 && Math.abs(this.camera.zoom - 1) < 0.01)) {
      this.resetView();
    } else {
      this.updateCameraFrustum();
    }
  }

  private updateCameraFrustum(): void {
    const aspect = this.viewportWidth / Math.max(1, this.viewportHeight);
    this.camera.left = -this.baseHalfHeight * aspect;
    this.camera.right = this.baseHalfHeight * aspect;
    this.camera.top = this.baseHalfHeight;
    this.camera.bottom = -this.baseHalfHeight;
    this.camera.updateProjectionMatrix();
  }

  public setRightInsetPx(rightInsetPx: number, refit = false): void {
    const next = Math.max(0, Math.round(rightInsetPx));
    if (next === this.rightInsetPx && !refit) return;
    this.rightInsetPx = next;
    if (refit) {
      this.resetView();
    }
  }

  private getEffectiveRightInset(): number {
    return this.viewportWidth >= DESKTOP_BREAKPOINT_PX ? this.rightInsetPx : 0;
  }

  private clampControlsTarget(): void {
    const minX = -15;
    const maxX = 15;
    const minZ = -12;
    const maxZ = 12;
    const cx = THREE.MathUtils.clamp(this.controls.target.x, minX, maxX);
    const cz = THREE.MathUtils.clamp(this.controls.target.z, minZ, maxZ);
    const cy = THREE.MathUtils.clamp(this.controls.target.y, 0, 1.5);
    const dx = cx - this.controls.target.x;
    const dy = cy - this.controls.target.y;
    const dz = cz - this.controls.target.z;
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      this.controls.target.set(cx, cy, cz);
      this.camera.position.x += dx;
      this.camera.position.y += dy;
      this.camera.position.z += dz;
    }
  }

  public fitToView(): void {
    this.resetView();
  }

  public resetView(): void {
    this.cameraTween = null;
    const reserveRight = this.getEffectiveRightInset();
    const leftPad = 24;
    const rightPad = reserveRight > 0 ? reserveRight + 20 : 24;
    const topPad = 72;
    const bottomPad = 114;

    const availW = Math.max(220, this.viewportWidth - leftPad - rightPad);
    const availH = Math.max(200, this.viewportHeight - topPad - bottomPad);

    const isoWorldW = 32.4;
    const isoWorldH = 21.8;
    const openAspect = availW / availH;

    let halfH = isoWorldH / 2;
    if (isoWorldW / isoWorldH > openAspect) {
      halfH = isoWorldW / (2 * openAspect);
    }

    const scaleToFullH = this.viewportHeight / availH;
    this.baseHalfHeight = halfH * scaleToFullH;
    this.camera.zoom = 1;
    this.updateCameraFrustum();

    this.controls.target.set(0, 0.35, 0);
    const rightVec = new THREE.Vector3(1, 0, -1).normalize();
    const camUpGround = new THREE.Vector3(-1, 0, -1).normalize();
    const worldPerPx = (this.baseHalfHeight * 2) / this.viewportHeight;

    const openCenterX = leftPad + availW / 2;
    const openCenterY = topPad + availH / 2;
    const shiftPxX = this.viewportWidth / 2 - openCenterX;
    const shiftPxY = openCenterY - this.viewportHeight / 2;

    this.controls.target.addScaledVector(rightVec, shiftPxX * worldPerPx);
    this.controls.target.addScaledVector(
      camUpGround,
      (shiftPxY * Math.SQRT2 * 1.1 - 3) * worldPerPx,
    );

    this.camera.position
      .copy(this.controls.target)
      .addScaledVector(this.isoOffsetDir, this.cameraDistance);
    this.camera.lookAt(this.controls.target);
    this.clampControlsTarget();
    this.controls.update();
    this.camera.updateMatrixWorld();

    this.callbacks.onZoomChange?.(100);
    if (this.reducedMotion || this.rafId === 0) {
      this.renderOneFrame(performance.now());
    }
  }

  public focusTable(tableId: string): void {
    this.focusOnTable(tableId);
  }

  public focusOnTable(tableId: string): void {
    const tm = this.tableMetas.get(tableId);
    const table = tm?.table ?? this.currentState?.event.tables.find((t) => t.id === tableId);
    if (!table) return;
    const world = gridToWorld(table.x, table.y, 0.35);
    this.focusWorldPoint(world.x, world.z);
  }

  public focusWorldPoint(worldX: number, worldZ: number, desiredZoom?: number): void {
    const targetZoom = THREE.MathUtils.clamp(
      desiredZoom ?? Math.max(this.camera.zoom, 1.55),
      MIN_ZOOM,
      MAX_ZOOM,
    );
    const reserveRight = this.getEffectiveRightInset();
    const leftPad = 24;
    const rightPad = reserveRight > 0 ? reserveRight + 20 : 24;
    const topPad = 72;
    const bottomPad = 114;
    const availW = Math.max(220, this.viewportWidth - leftPad - rightPad);
    const availH = Math.max(200, this.viewportHeight - topPad - bottomPad);
    const openCenterX = leftPad + availW / 2;
    const openCenterY = topPad + availH / 2;

    const worldPerPx = (this.baseHalfHeight * 2) / (this.viewportHeight * targetZoom);
    const rightVec = new THREE.Vector3(1, 0, 0)
      .applyQuaternion(this.camera.quaternion)
      .setY(0)
      .normalize();
    const camUpGround = new THREE.Vector3(0, 1, 0)
      .applyQuaternion(this.camera.quaternion)
      .setY(0);
    if (camUpGround.lengthSq() < 1e-4) camUpGround.set(-1, 0, -1);
    camUpGround.normalize();

    const toTarget = new THREE.Vector3(worldX, 0.35, worldZ);
    const shiftPxX = this.viewportWidth / 2 - openCenterX;
    const shiftPxY = openCenterY - this.viewportHeight / 2;
    toTarget.addScaledVector(rightVec, shiftPxX * worldPerPx);
    toTarget.addScaledVector(camUpGround, shiftPxY * 1.45 * worldPerPx);
    toTarget.x = THREE.MathUtils.clamp(toTarget.x, -15, 15);
    toTarget.z = THREE.MathUtils.clamp(toTarget.z, -12, 12);

    if (this.reducedMotion) {
      this.cameraTween = null;
      this.tmpOrbitOffset.subVectors(this.camera.position, this.controls.target);
      this.controls.target.copy(toTarget);
      this.camera.position.copy(toTarget).add(this.tmpOrbitOffset);
      this.camera.zoom = targetZoom;
      this.camera.updateProjectionMatrix();
      this.controls.update();
      this.callbacks.onZoomChange?.(Math.round(targetZoom * 100));
      this.renderOneFrame(performance.now());
      return;
    }

    this.cameraTween = {
      startTime: performance.now(),
      durationMs: 420,
      fromTarget: this.controls.target.clone(),
      toTarget,
      fromZoom: this.camera.zoom,
      toZoom: targetZoom,
    };
  }

  public panByScreenDelta(dxPx: number, dyPx: number): void {
    // When left-dragging without Space, OrbitControls handles rotation — do not also pan
    if (this.isOrbitDragActive) return;

    this.cameraTween = null;
    const cx = this.viewportWidth / 2;
    const cy = this.viewportHeight / 2;
    const p0 = this.screenToGroundPoint(cx, cy);
    const p1 = this.screenToGroundPoint(cx + dxPx, cy + dyPx);
    if (!p0 || !p1) return;

    const delta = p0.sub(p1);
    delta.y = 0;
    this.controls.target.add(delta);
    this.camera.position.add(delta);
    this.clampControlsTarget();
    this.camera.updateMatrixWorld();

    if (this.reducedMotion || this.rafId === 0) {
      this.renderOneFrame(performance.now());
    }
  }

  private screenToGroundPoint(sx: number, sy: number): THREE.Vector3 | null {
    const ndcX = (sx / Math.max(1, this.viewportWidth)) * 2 - 1;
    const ndcY = -(sy / Math.max(1, this.viewportHeight)) * 2 + 1;
    this.pointerNdc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hit = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.tmpGroundPlane, hit);
  }

  public zoomAtScreenPoint(factor: number, sx: number, sy: number): void {
    this.cameraTween = null;
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.camera.zoom * factor));
    if (Math.abs(nextZoom - this.camera.zoom) < 1e-5) return;

    const before = this.screenToGroundPoint(sx, sy);
    this.camera.zoom = nextZoom;
    this.camera.updateProjectionMatrix();
    const after = this.screenToGroundPoint(sx, sy);

    if (before && after) {
      const shift = before.sub(after);
      shift.y = 0;
      this.controls.target.add(shift);
      this.camera.position.add(shift);
      this.clampControlsTarget();
      this.camera.updateMatrixWorld();
    }

    this.callbacks.onZoomChange?.(Math.round(nextZoom * 100));
    if (this.reducedMotion || this.rafId === 0) {
      this.renderOneFrame(performance.now());
    }
  }

  public zoomBy(factor: number): void {
    const reserveRight = this.getEffectiveRightInset();
    const centerX =
      reserveRight > 0 ? (this.viewportWidth - reserveRight) / 2 : this.viewportWidth / 2;
    this.zoomAtScreenPoint(factor, centerX, this.viewportHeight / 2);
  }

  public getHeaterVisualSummary(): { total: number; active: number } {
    let active = 0;
    for (const hv of this.heaterVisuals.values()) {
      if (hv.lastIsActive) active += 1;
    }
    return { total: this.heaterVisuals.size, active };
  }

  public getZoomPct(): number {
    return Math.round(this.camera.zoom * 100);
  }

  /**
   * Raycasts strictly against table hit cylinders for guest drag-and-drop onto 3D tables.
   */
  public hitTestTableAtScreen(sx: number, sy: number): string | null {
    if (this.tableHitMeshes.length === 0) return null;
    const ndcX = (sx / Math.max(1, this.viewportWidth)) * 2 - 1;
    const ndcY = -(sy / Math.max(1, this.viewportHeight)) * 2 + 1;
    this.pointerNdc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObjects(this.tableHitMeshes, false);
    if (hits.length === 0) return null;

    const first = hits[0]!.object.userData as { kind?: string; id?: string };
    return first.kind === 'table' && first.id ? first.id : null;
  }

  private updateDragTargetPosition(): void {
    if (!this.dragTargetTableId) {
      this.dragSnapGroup.visible = false;
      return;
    }
    const tm = this.tableMetas.get(this.dragTargetTableId);
    if (!tm) {
      this.dragSnapGroup.visible = false;
      return;
    }
    this.dragSnapGroup.position.set(tm.worldPos.x, 0, tm.worldPos.z);
    this.dragSnapGroup.visible = true;
  }

  /**
   * Renders a bright emerald/gold snap ring highlight around the hovered drop target table
   * during guest drag-and-drop.
   */
  public setDragTargetTable(tableId: string | null): void {
    if (this.dragTargetTableId === tableId) return;
    this.dragTargetTableId = tableId;
    this.updateDragTargetPosition();
    if (this.reducedMotion || this.rafId === 0) {
      this.renderOneFrame(performance.now());
    }
  }

  private pickObjectAt(sx: number, sy: number): { kind: 'table' | 'heater'; id: string } | null {
    if (this.hitMeshes.length === 0) return null;
    const ndcX = (sx / Math.max(1, this.viewportWidth)) * 2 - 1;
    const ndcY = -(sy / Math.max(1, this.viewportHeight)) * 2 + 1;
    this.pointerNdc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObjects(this.hitMeshes, false);
    if (hits.length === 0) return null;

    for (const h of hits) {
      const data = h.object.userData as { kind?: 'table' | 'heater'; id?: string };
      if (data.kind === 'heater' && data.id) {
        return { kind: 'heater', id: data.id };
      }
    }
    const first = hits[0]!.object.userData as { kind?: 'table' | 'heater'; id?: string };
    if (first.kind && first.id) {
      return { kind: first.kind, id: first.id };
    }
    return null;
  }

  private applyHoverVisuals(
    prevTableId: string | null,
    nextTableId: string | null,
    prevHeaterId: string | null,
    nextHeaterId: string | null,
  ): void {
    if (prevTableId) {
      const prevMeta = this.tableMetas.get(prevTableId);
      if (prevMeta) prevMeta.isHovered = false;
    }

    this.hoveredRingMesh.visible = false;
    if (nextTableId) {
      const nextMeta = this.tableMetas.get(nextTableId);
      if (nextMeta) {
        nextMeta.isHovered = true;
        if (!nextMeta.isSelected) {
          this.hoveredRingMesh.position.set(nextMeta.worldPos.x, 0.026, nextMeta.worldPos.z);
          this.hoveredRingMesh.visible = true;
        }
      }
    }

    for (const hid of [prevHeaterId, nextHeaterId]) {
      if (!hid) continue;
      const hv = this.heaterVisuals.get(hid);
      if (!hv) continue;
      const isHovered = nextHeaterId === hid;
      hv.domeMat.color.setHex(getHeaterDomeHex(hv.lastIsActive, isHovered));
    }

    if (this.reducedMotion || this.rafId === 0) {
      this.renderOneFrame(performance.now());
    }
  }

  public handlePointerMove(sx: number, sy: number): void {
    const groundPt = this.screenToGroundPoint(sx, sy);
    this.pointerGridPos = groundPt
      ? { x: groundPt.x + WORLD_CENTER_X, y: groundPt.z + WORLD_CENTER_Z }
      : null;

    const picked = this.pickObjectAt(sx, sy);
    const nextHeater = picked?.kind === 'heater' ? picked.id : null;
    const nextTable = picked?.kind === 'table' ? picked.id : null;

    if (nextHeater !== this.hoveredHeaterId || nextTable !== this.hoveredTableId) {
      const prevTable = this.hoveredTableId;
      const prevHeater = this.hoveredHeaterId;
      this.hoveredHeaterId = nextHeater;
      this.hoveredTableId = nextTable;
      this.applyHoverVisuals(prevTable, nextTable, prevHeater, nextHeater);
    }
    this.callbacks.onHoverChange?.(
      picked ? { kind: picked.kind, id: picked.id, screenX: sx, screenY: sy } : null,
    );
  }

  public handlePointerLeave(): void {
    this.pointerGridPos = null;
    if (this.hoveredHeaterId !== null || this.hoveredTableId !== null) {
      const prevTable = this.hoveredTableId;
      const prevHeater = this.hoveredHeaterId;
      this.hoveredHeaterId = null;
      this.hoveredTableId = null;
      this.applyHoverVisuals(prevTable, null, prevHeater, null);
    }
    this.callbacks.onHoverChange?.(null);
  }

  public handleClick(sx: number, sy: number): void {
    const picked = this.pickObjectAt(sx, sy);
    if (picked?.kind === 'heater') {
      this.callbacks.onHeaterToggle?.(picked.id);
      return;
    }
    if (picked?.kind === 'table') {
      this.callbacks.onTableSelect?.(picked.id);
      return;
    }
    this.callbacks.onTableSelect?.(null);
  }

  private projectWorld(worldPos: THREE.Vector3): { x: number; y: number; visible: boolean } {
    this.tmpPos.copy(worldPos).project(this.camera);
    const x = (this.tmpPos.x * 0.5 + 0.5) * this.viewportWidth;
    const y = (-this.tmpPos.y * 0.5 + 0.5) * this.viewportHeight;
    const visible =
      this.tmpPos.z >= -1 &&
      this.tmpPos.z <= 1 &&
      x >= -60 &&
      x <= this.viewportWidth + 60 &&
      y >= -40 &&
      y <= this.viewportHeight + 40;
    return { x, y, visible };
  }

  private emitProjectedLabels(): void {
    if (!this.callbacks.onProjectedLabels) return;
    const labels: ProjectedLabel[] = [];
    const showAllIdentity = this.getZoomPct() >= 140;
    const selectedId = this.currentState?.selectedTableId ?? null;
    const hoveredId = this.hoveredTableId;

    for (const tm of this.tableMetas.values()) {
      const isSelected = selectedId === tm.id;
      const isHovered = hoveredId === tm.id;
      const showIdentity =
        isSelected || isHovered || (showAllIdentity && !tm.table.isDisabled);
      if (!showIdentity) continue;

      const gz = isSelected ? 1.02 : 0.78;
      const p = this.projectWorld(gridToWorld(tm.table.x, tm.table.y, gz));
      labels.push({
        id: isSelected ? `sel-${tm.id}` : `tid-${tm.id}`,
        text: `${tm.table.label} · ${tm.occupantCount}/${tm.effectiveCapacity}`,
        tone: isSelected ? 'selected' : 'identity',
        ...p,
      });
    }

    for (const ca of this.conflictAnchors) {
      const p = this.projectWorld(ca.world);
      labels.push({
        id: ca.id,
        text: ca.text,
        tone: ca.tone,
        ...p,
      });
    }

    this.callbacks.onProjectedLabels(labels);
  }

  private animateScene(perfNow: number): void {
    const tSec = perfNow * 0.001;
    const nowMs = Date.now();

    // 0. Smooth camera focus tween or OrbitControls damping
    if (this.cameraTween) {
      const elapsed = perfNow - this.cameraTween.startTime;
      const rawT = Math.min(1, Math.max(0, elapsed / this.cameraTween.durationMs));
      const eased = 1 - Math.pow(1 - rawT, 3);
      this.tmpOrbitOffset.subVectors(this.camera.position, this.controls.target);
      this.controls.target.lerpVectors(
        this.cameraTween.fromTarget,
        this.cameraTween.toTarget,
        eased,
      );
      this.camera.position.copy(this.controls.target).add(this.tmpOrbitOffset);
      const nextZoom =
        this.cameraTween.fromZoom +
        (this.cameraTween.toZoom - this.cameraTween.fromZoom) * eased;
      this.camera.zoom = nextZoom;
      this.camera.updateProjectionMatrix();
      this.clampControlsTarget();
      this.controls.update();
      this.callbacks.onZoomChange?.(Math.round(nextZoom * 100));
      if (rawT >= 1) {
        this.cameraTween = null;
      }
    } else {
      this.controls.update();
      this.clampControlsTarget();
    }

    // 0a. Billboard guest dots toward camera orientation
    if (this.guestDotCount > 0) {
      this.tmpQuat.copy(this.camera.quaternion);
      for (let i = 0; i < this.guestDotCount; i++) {
        const idx3 = i * 3;
        this.tmpPos.set(
          this.guestDotPositions[idx3]!,
          this.guestDotPositions[idx3 + 1]!,
          this.guestDotPositions[idx3 + 2]!,
        );
        this.tmpScale.setScalar(this.guestDotScales[i]!);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.guestDotsInstanced.setMatrixAt(i, this.tmpMat);
      }
      this.guestDotsInstanced.instanceMatrix.needsUpdate = true;
    }

    // 0b. Smooth ground-plane decal fade when pointer hovers over a decal zone
    for (const decal of this.groundDecals) {
      const isHovered =
        this.pointerGridPos !== null &&
        Math.abs(this.pointerGridPos.x - decal.cx) <= decal.halfW + 0.55 &&
        Math.abs(this.pointerGridPos.y - decal.cy) <= decal.halfH + 0.55;
      const targetOpacity = isHovered ? 0.18 : 0.92;
      decal.mat.opacity += (targetOpacity - decal.mat.opacity) * 0.18;
    }

    // 1. Fairy light gentle twinkle (static when reducedMotion is active)
    for (let i = 0; i < this.fairyBulbs.length; i++) {
      const b = this.fairyBulbs[i]!;
      const twinkle = this.reducedMotion ? 0.7 : 0.68 + 0.32 * Math.sin(tSec * 2.4 + b.phase);
      b.halo.material.opacity = 0.24 + twinkle * 0.26;
      const sc = b.basePos.y > 2.2 ? 0.32 : 0.26;
      b.halo.scale.setScalar(sc * (0.85 + twinkle * 0.25));
    }

    // 2. Mandap sacred flame flicker & sheer canopy vertex sway
    if (this.mandapFlameMesh) {
      const flk = this.reducedMotion ? 1 : 0.88 + 0.16 * Math.sin(tSec * 9.5);
      this.mandapFlameMesh.scale.set(1, flk, 1);
      if (this.mandapLight) {
        this.mandapLight.intensity = this.reducedMotion ? 8 : 7.5 + 1.5 * Math.sin(tSec * 7.2);
      }
    }

    if (!this.reducedMotion) {
      for (const entry of this.canopySwayEntries) {
        const posAttr = entry.geo.attributes.position as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        const base = entry.basePos;
        const count = posAttr.count;
        for (let i = 0; i < count; i++) {
          const i3 = i * 3;
          const bx = base[i3]!;
          const by = base[i3 + 1]!;
          // Pin top edge of curtains (by > 0), gently sway lower fabric
          const weight = Math.max(0, Math.min(1, 0.55 - by * 0.5));
          const wave =
            Math.sin(tSec * entry.speed + bx * 1.4 + by * 1.1 + entry.phaseOffset) *
            entry.amp *
            weight;
          arr[i3 + 2] = base[i3 + 2]! + wave;
        }
        posAttr.needsUpdate = true;
      }
    }

    // 3. DJ Booth spinning decks, LED EQ bars & acoustic sound-wave rings
    for (let i = 0; i < this.djTurntables.length; i++) {
      this.djTurntables[i]!.rotation.y = this.reducedMotion ? 0 : tSec * (i === 0 ? 1.8 : -1.5);
    }
    for (let i = 0; i < this.djEqBars.length; i++) {
      const bar = this.djEqBars[i]!;
      const h = this.reducedMotion
        ? 0.45
        : 0.22 + 0.68 * Math.abs(Math.sin(tSec * 6.5 + i * 0.95));
      bar.scale.y = h;
      bar.position.y = 0.28 + h * 0.45;
    }
    for (let r = 0; r < this.djWaveRings.length; r++) {
      const phase = this.reducedMotion
        ? (r + 0.5) / this.djWaveRings.length
        : (tSec * 0.42 + r / this.djWaveRings.length) % 1;
      const ring = this.djWaveRings[r]!;
      const radius = Math.max(0.6, this.djZoneRadius * phase);
      ring.scale.setScalar(radius);
      const mat = ring.material as THREE.MeshBasicMaterial;
      mat.opacity = this.reducedMotion ? 0.12 : (1 - phase) * 0.24;
    }

    // 4. Heater HeatDomeFx shader updates
    for (const hv of this.heaterVisuals.values()) {
      hv.heatDomeFx.update(tSec, hv.lastIsActive, this.reducedMotion);
    }

    // 5. Alert ring & Highlight / Drag snap ring gentle pulse
    if (this.alertRingCount > 0) {
      const alertScale = this.reducedMotion ? 1.04 : 1.0 + (0.5 + 0.5 * Math.sin(tSec * 5.2)) * 0.09;
      this.tmpQuat.setFromEuler(this.tmpEuler.set(-Math.PI / 2, 0, 0));
      this.tmpScale.setScalar(alertScale);
      for (let i = 0; i < this.alertRingCount; i++) {
        const i3 = i * 3;
        this.tmpPos.set(
          this.alertRingPositions[i3]!,
          this.alertRingPositions[i3 + 1]!,
          this.alertRingPositions[i3 + 2]!,
        );
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.alertRingsInstanced.setMatrixAt(i, this.tmpMat);
      }
      this.alertRingsInstanced.instanceMatrix.needsUpdate = true;
    }

    if (this.highlightedRingMesh.visible) {
      const hPulse = this.reducedMotion ? 1.06 : 1.02 + 0.08 * (0.5 + 0.5 * Math.sin(tSec * 5.5));
      this.highlightedRingMesh.scale.setScalar(hPulse);
    }

    if (this.dragSnapGroup.visible) {
      const dPulse = this.reducedMotion ? 1.04 : 1.0 + 0.08 * Math.sin(tSec * 6.4);
      this.dragSnapOuterRing.scale.setScalar(dPulse);
      this.dragSnapInnerRing.scale.setScalar(2.04 - dPulse);
    }

    // 6. WinterFogEmitterFx driven by active South Entrance draught zone
    const draughtZones = this.currentState?.event.draughtZones ?? [];
    const activeDz = draughtZones.find((d) => d.isActive);
    if (activeDz) {
      gridToWorld(activeDz.x, activeDz.y, 0.06, this.tmpFogOrigin);
      this.winterFogFx.update(
        tSec,
        Math.max(0.25, activeDz.intensity / 100),
        this.tmpFogOrigin,
        activeDz.radius,
        this.reducedMotion,
      );
    } else {
      this.winterFogFx.update(tSec, 0, this.tmpFogOrigin, 1, this.reducedMotion);
    }

    // 7. Rising smoke puff burst on heater outage
    for (let i = this.smokeParticles.length - 1; i >= 0; i--) {
      const sp = this.smokeParticles[i]!;
      const ageMs = perfNow - sp.bornAt;
      if (ageMs < 0) {
        sp.sprite.visible = false;
        continue;
      }
      const p = ageMs / sp.durationMs;
      if (p >= 1) {
        (sp.sprite.material as THREE.SpriteMaterial).dispose();
        this.smokeGroup.remove(sp.sprite);
        this.smokeParticles.splice(i, 1);
        continue;
      }
      sp.sprite.visible = true;
      sp.sprite.position.set(
        sp.origin.x + sp.driftX * p,
        sp.origin.y + p * 2.4,
        sp.origin.z + sp.driftZ * p,
      );
      sp.sprite.scale.setScalar(0.35 + p * 1.15);
      const mat = sp.sprite.material as THREE.SpriteMaterial;
      mat.rotation = sp.spin * p;
      mat.opacity = (1 - p) * 0.58;
    }

    // 8. MoveArcsFx & ConflictTethersFx shader updates
    this.moveArcsFx.update(nowMs, tSec, this.reducedMotion);
    this.conflictTethersFx.update(tSec, this.reducedMotion);
  }

  private renderOneFrame(perfNow: number): void {
    this.isRenderingFrame = true;
    try {
      this.animateScene(perfNow);
      this.renderer.render(this.scene, this.camera);
      this.emitProjectedLabels();
    } finally {
      this.isRenderingFrame = false;
    }
  }

  private startLoop(): void {
    this.lastFramePerf = performance.now();
    this.lastFpsPublish = this.lastFramePerf;

    if (this.reducedMotion) {
      this.renderOneFrame(this.lastFramePerf);
      return;
    }

    const tick = (perfNow: number) => {
      if (this.isDisposed || !this.isVisible || this.reducedMotion) {
        this.rafId = 0;
        return;
      }

      const dt = Math.max(1, perfNow - this.lastFramePerf);
      this.lastFramePerf = perfNow;
      const instFps = Math.min(120, 1000 / dt);
      this.emaFps = this.emaFps * 0.9 + instFps * 0.1;
      if (perfNow - this.lastFpsPublish > 400) {
        this.lastFpsPublish = perfNow;
        this.callbacks.onFps?.(Math.round(this.emaFps));
      }

      this.renderOneFrame(perfNow);
      this.rafId = window.requestAnimationFrame(tick);
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private readonly onVisibilityChange = () => {
    this.isVisible = document.visibilityState === 'visible';
    if (this.isVisible && !this.isDisposed && !this.reducedMotion && this.rafId === 0) {
      this.startLoop();
    } else if (!this.isVisible) {
      this.stopLoop();
    }
  };

  private readonly onReducedMotionChange = (ev: MediaQueryListEvent) => {
    this.reducedMotion = ev.matches;
    this.controls.enableDamping = !this.reducedMotion;
    if (this.reducedMotion) {
      this.stopLoop();
      this.renderOneFrame(performance.now());
    } else if (this.isVisible && !this.isDisposed && this.rafId === 0) {
      this.startLoop();
    }
  };

  private readonly onWebGlContextLost = (e: Event) => {
    e.preventDefault();
    this.stopLoop();
    this.callbacks.onContextLost?.();
  };

  private readonly onCanvasPointerDownCapture = (e: PointerEvent) => {
    // Left button without Space/Alt/Shift orbits via OrbitControls; Space+Left / Right / Middle pans
    const shouldOrbit = e.button === 0 && !this.spaceDown && !e.altKey && !e.shiftKey;
    this.isOrbitDragActive = shouldOrbit;
    this.controls.enableRotate = shouldOrbit;
  };

  private readonly onWindowPointerUp = () => {
    this.isOrbitDragActive = false;
    this.controls.enableRotate = !this.spaceDown;
  };

  private readonly onWindowKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      const target = e.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName.toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
      }
      this.spaceDown = true;
      this.controls.enableRotate = false;
    }
  };

  private readonly onWindowKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      this.spaceDown = false;
      this.controls.enableRotate = true;
    }
  };

  private readonly onControlsChange = () => {
    if (this.reducedMotion && !this.isDisposed && !this.isRenderingFrame) {
      this.renderOneFrame(performance.now());
    }
  };

  private bindEnvironmentListeners(): void {
    if (typeof document !== 'undefined') {
      this.isVisible = document.visibilityState === 'visible';
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      if (typeof window.matchMedia === 'function') {
        this.motionMediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
        this.reducedMotion = this.motionMediaQuery.matches;
        this.controls.enableDamping = !this.reducedMotion;
        this.motionMediaQuery.addEventListener('change', this.onReducedMotionChange);
      }
      window.addEventListener('pointerup', this.onWindowPointerUp);
      window.addEventListener('pointercancel', this.onWindowPointerUp);
      window.addEventListener('keydown', this.onWindowKeyDown);
      window.addEventListener('keyup', this.onWindowKeyUp);
    }
    this.canvas.addEventListener('pointerdown', this.onCanvasPointerDownCapture, { capture: true });
    this.canvas.addEventListener('webglcontextlost', this.onWebGlContextLost);
    this.controls.addEventListener('change', this.onControlsChange);
  }

  public dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.stopLoop();

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (this.motionMediaQuery) {
      this.motionMediaQuery.removeEventListener('change', this.onReducedMotionChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerup', this.onWindowPointerUp);
      window.removeEventListener('pointercancel', this.onWindowPointerUp);
      window.removeEventListener('keydown', this.onWindowKeyDown);
      window.removeEventListener('keyup', this.onWindowKeyUp);
    }
    this.canvas.removeEventListener('pointerdown', this.onCanvasPointerDownCapture, {
      capture: true,
    });
    this.canvas.removeEventListener('webglcontextlost', this.onWebGlContextLost);
    this.controls.removeEventListener('change', this.onControlsChange);
    this.controls.dispose();

    this.winterFogFx.dispose();
    this.moveArcsFx.dispose();
    this.conflictTethersFx.dispose();
    this.clearDiffOverlayHeads();

    for (const sp of this.smokeParticles) {
      (sp.sprite.material as THREE.SpriteMaterial).dispose();
    }
    this.smokeParticles.length = 0;

    for (const topInst of this.tableTopInstanced.values()) topInst.dispose();
    for (const skirtInst of this.tableSkirtInstanced.values()) skirtInst.dispose();
    this.tableTopInstanced.clear();
    this.tableSkirtInstanced.clear();
    this.tableContactShadowsInstanced.dispose();
    this.tableUrnsInstanced.dispose();
    this.tableCenterpiecesInstanced.dispose();
    this.frozenIceRimInstanced.dispose();
    this.wcTableGlassRingInstanced.dispose();
    this.alertRingsInstanced.dispose();
    this.chairSeatsInstanced.dispose();
    this.chairCushionsInstanced.dispose();
    this.chairBacksInstanced.dispose();
    this.platesInstanced.dispose();
    this.guestBodiesInstanced.dispose();
    this.guestHeadsInstanced.dispose();
    this.guestDotsInstanced.dispose();
    this.lockPinsInstanced.dispose();
    this.wcChairRingsInstanced.dispose();
    this.fairyBulbsInstanced?.dispose();

    this.tableMetas.clear();

    for (const hv of this.heaterVisuals.values()) {
      hv.heatDomeFx.dispose();
      hv.burnerMat.dispose();
      hv.domeMat.dispose();
      hv.poleMat.dispose();
    }
    this.heaterVisuals.clear();

    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;

    this.envRenderTarget.dispose();
    this.textures.dispose();
    this.renderer.dispose();
  }
}
