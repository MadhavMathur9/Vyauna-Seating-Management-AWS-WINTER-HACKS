import {
  getEffectiveCapacity,
  type Guest,
  type Heater,
  type Table,
} from '@shaadi/core-solver';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Flame,
  Layers,
  Lock,
  Maximize2,
  Move,
  Snowflake,
  Users,
  Wind,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PillButton } from '../components/ui/primitives';
import { useVenueStore, type HeatmapMode } from '../state/useVenueStore';
import {
  ShaadiDioramaEngine,
  type DioramaInputState,
  type ProjectedLabel,
} from './dioramaScene';
import {
  BASE_2D_UNIT,
  clampZoom,
  computeHeatmapScaleInfo,
  computeOpenViewportBounds,
  fitViewportToCanvas,
  hitTestHeater,
  hitTestTable,
  toGridFrom2D,
  toCartesian,
  zoomViewportAt,
  type CanvasViewport,
  type ViewportInsets,
} from './isoMath';
import { render25D } from './renderer25D';
import {
  getTableGuestSeatPositions2D,
  render2D,
  type DragPreviewState,
} from './renderer2D';

interface HoverTarget {
  kind: 'table' | 'heater';
  id: string;
  label: string;
  detail: string;
  screenX: number;
  screenY: number;
}

interface PointerSession {
  mode: 'pan' | 'drag-guest';
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  moved: boolean;
  startPanX: number;
  startPanY: number;
  guestId?: string;
  guestName?: string;
  sourceTableId?: string | null;
}

const LABEL_TONE_CLASSES: Record<ProjectedLabel['tone'], string> = {
  landmark:
    'border-amber-600/45 bg-white/85 text-[#92400E] shadow-[0_4px_14px_rgba(148,187,217,0.3)]',
  aisle:
    'border-sky-600/40 bg-white/82 text-[#0369A1] shadow-[0_4px_14px_rgba(148,187,217,0.28)]',
  identity:
    'border-white/85 bg-white/84 text-[#0F172A] shadow-[0_4px_14px_rgba(148,187,217,0.28)]',
  selected:
    'border-emerald-600/75 bg-emerald-50/92 text-emerald-900 shadow-[0_4px_16px_rgba(16,185,129,0.22)]',
  crimson:
    'border-rose-600/75 bg-rose-50/95 text-rose-900 shadow-[0_4px_16px_rgba(225,29,72,0.22)]',
  amber:
    'border-amber-600/75 bg-amber-50/95 text-[#92400E] shadow-[0_4px_16px_rgba(217,119,6,0.22)]',
  cyan:
    'border-cyan-600/70 bg-cyan-50/92 text-cyan-900 shadow-[0_4px_16px_rgba(8,145,178,0.22)]',
};

const HEATMAP_OPTIONS: Array<{ value: HeatmapMode; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'warmth', label: 'Warmth' },
  { value: 'draught', label: 'Draught' },
  { value: 'noise', label: 'Noise' },
];

function getDesktopRightInset(width: number, panelCollapsed: boolean): number {
  if (panelCollapsed || width < 1024) return 0;
  return width >= 1280 ? 356 : 332;
}

function getCanvasViewportInsets(width: number, panelCollapsed: boolean): ViewportInsets {
  const rightInset = getDesktopRightInset(width, panelCollapsed);
  return {
    top: 72,
    right: rightInset > 0 ? rightInset + 20 : 24,
    bottom: 144,
    left: 24,
  };
}

interface FocusTween2D {
  startTime: number;
  durationMs: number;
  fromPanX: number;
  fromPanY: number;
  fromZoom: number;
  toPanX: number;
  toPanY: number;
  toZoom: number;
}

export const VenueCanvas: React.FC = () => {
  const event = useVenueStore((s) => s.event);
  const planHistory = useVenueStore((s) => s.planHistory);
  const viewMode = useVenueStore((s) => s.viewMode);
  const selectedTableId = useVenueStore((s) => s.selectedTableId);
  const selectedGuestId = useVenueStore((s) => s.selectedGuestId);
  const highlightedTableId = useVenueStore((s) => s.highlightedTableId);
  const activeMoveAnimation = useVenueStore((s) => s.activeMoveAnimation);
  const lastHeaterOutage = useVenueStore((s) => s.lastHeaterOutage);
  const legendOpen = useVenueStore((s) => s.legendOpen);
  const heatmapMode = useVenueStore((s) => s.heatmapMode);
  const moveDiffOverlayActive = useVenueStore((s) => s.moveDiffOverlayActive);
  const moveDiffCompareMode = useVenueStore((s) => s.moveDiffCompareMode);
  const cameraFocusRequest = useVenueStore((s) => s.cameraFocusRequest);
  const panelCollapsed = useVenueStore((s) => s.panelCollapsed);
  const isSolving = useVenueStore((s) => s.isSolving);

  const selectTable = useVenueStore((s) => s.selectTable);
  const selectGuest = useVenueStore((s) => s.selectGuest);
  const toggleHeater = useVenueStore((s) => s.toggleHeater);
  const moveGuestManual = useVenueStore((s) => s.moveGuestManual);
  const setLegendOpen = useVenueStore((s) => s.setLegendOpen);
  const setHeatmapMode = useVenueStore((s) => s.setHeatmapMode);
  const setMoveDiffCompareMode = useVenueStore((s) => s.setMoveDiffCompareMode);
  const applyPreset = useVenueStore((s) => s.applyPreset);
  const runSolve = useVenueStore((s) => s.runSolve);
  const addHeaterNearColdest = useVenueStore((s) => s.addHeaterNearColdest);

  const hasChilledElders = useMemo(
    () => event.currentPlan.violations.some((v) => v.code === 'COLD_ELDER'),
    [event.currentPlan.violations],
  );
  const chilledEldersCount = Math.max(
    0,
    event.currentPlan.score.totalElders - event.currentPlan.score.eldersInWarmZone,
  );

  const prevSnap = useMemo(() => {
    if (planHistory.length < 2) return null;
    const activeIdx = planHistory.findIndex((s) => s.version === event.activeVersion);
    if (activeIdx > 0) return planHistory[activeIdx - 1] ?? null;
    if (activeIdx === 0) return null;
    return planHistory[planHistory.length - 2] ?? null;
  }, [planHistory, event.activeVersion]);

  const effectiveEvent = useMemo(() => {
    if (moveDiffOverlayActive && moveDiffCompareMode === 'before' && prevSnap) {
      return {
        ...event,
        currentPlan: {
          ...event.currentPlan,
          assignments: prevSnap.assignments,
        },
      };
    }
    return event;
  }, [event, moveDiffOverlayActive, moveDiffCompareMode, prevSnap]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvas2dRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<ShaadiDioramaEngine | null>(null);
  const labelLayerRef = useRef<HTMLDivElement | null>(null);
  const labelDomPoolRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const [size, setSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 620,
  });
  const viewportRef = useRef<CanvasViewport>(fitViewportToCanvas(960, 620, viewMode));
  const [zoomPct, setZoomPct] = useState<number>(100);
  const [fps, setFps] = useState<number>(60);
  const [showFps, setShowFps] = useState<boolean>(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('debug') === '1',
  );
  const [hoverTarget, setHoverTarget] = useState<HoverTarget | null>(null);
  const [spacePressed, setSpacePressed] = useState<boolean>(false);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [webglFailed, setWebglFailed] = useState<boolean>(false);

  const hoveredTableIdRef = useRef<string | null>(null);
  const hoveredHeaterIdRef = useRef<string | null>(null);
  const dragTargetTableIdRef = useRef<string | null>(null);
  const pointerGridPos2DRef = useRef<{ x: number; y: number } | null>(null);
  const focusTween2DRef = useRef<FocusTween2D | null>(null);
  const lastHandledFocusNonceRef = useRef<number>(0);
  const prevPanelCollapsedRef = useRef<boolean>(panelCollapsed);
  const reducedMotionRef = useRef<boolean>(
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  const dragPreviewRef = useRef<DragPreviewState | null>(null);
  const pointerSessionRef = useRef<PointerSession | null>(null);

  const useWebGl3D = viewMode === '2.5d' && !webglFailed;

  const renderInputsRef = useRef({
    event: effectiveEvent,
    viewMode,
    selectedTableId,
    selectedGuestId,
    highlightedTableId,
    activeMoveAnimation,
    lastHeaterOutage,
    heatmapMode,
    moveDiffOverlayActive,
    panelCollapsed,
  });
  renderInputsRef.current = {
    event: effectiveEvent,
    viewMode,
    selectedTableId,
    selectedGuestId,
    highlightedTableId,
    activeMoveAnimation,
    lastHeaterOutage,
    heatmapMode,
    moveDiffOverlayActive,
    panelCollapsed,
  };

  const guestById = useMemo(() => {
    const map = new Map<string, Guest>();
    for (const g of event.guests) {
      map.set(g.id, g);
    }
    return map;
  }, [event.guests]);

  const tableById = useMemo(() => {
    const map = new Map<string, Table>();
    for (const t of event.tables) {
      map.set(t.id, t);
    }
    return map;
  }, [event.tables]);

  const heaterById = useMemo(() => {
    const map = new Map<string, Heater>();
    for (const h of event.heaters) {
      map.set(h.id, h);
    }
    return map;
  }, [event.heaters]);

  const selectedTable = useMemo(
    () => event.tables.find((t) => t.id === selectedTableId) ?? null,
    [event.tables, selectedTableId],
  );

  const selectedTableOccupants = useMemo(() => {
    if (!selectedTableId) return [];
    const list: Guest[] = [];
    for (const [guestId, tableId] of Object.entries(effectiveEvent.currentPlan.assignments)) {
      if (tableId === selectedTableId) {
        const g = guestById.get(guestId);
        if (g) list.push(g);
      }
    }
    return list;
  }, [effectiveEvent.currentPlan.assignments, guestById, selectedTableId]);

  const describeTableHover = useCallback(
    (table: Table, screenX = 0, screenY = 0): HoverTarget => {
      const occupants = Object.entries(effectiveEvent.currentPlan.assignments).filter(
        ([, tId]) => tId === table.id,
      );
      const wcCount = occupants.filter(([gId]) =>
        guestById.get(gId)?.tags.includes('wheelchair'),
      ).length;
      const effCap = getEffectiveCapacity(table, wcCount, effectiveEvent.config);
      const status = table.isDisabled
        ? 'Disabled'
        : table.isFrozen
          ? 'Frozen'
          : occupants.length > effCap
            ? 'OVER CAPACITY'
            : `${occupants.length}/${effCap} seated`;
      return {
        kind: 'table',
        id: table.id,
        label: `${table.label} · ${table.zone}`,
        detail: `${status} · Warmth ${table.warmthScore} · Noise ${table.noiseScore}`,
        screenX,
        screenY,
      };
    },
    [effectiveEvent.config, effectiveEvent.currentPlan.assignments, guestById],
  );

  const describeHeaterHover = useCallback(
    (heater: Heater, screenX = 0, screenY = 0): HoverTarget => ({
      kind: 'heater',
      id: heater.id,
      label: heater.label,
      detail: heater.isActive
        ? 'Active · Click to simulate outage'
        : 'OFF · Click to restore heat',
      screenX,
      screenY,
    }),
    [],
  );

  const describeHoverLive = useCallback(
    (
      kind: 'heater' | 'table',
      id: string,
      screenX: number,
      screenY: number,
    ): HoverTarget | null => {
      const live = useVenueStore.getState();
      const liveEvent = live.event;
      if (kind === 'heater') {
        const heater = liveEvent.heaters.find((h) => h.id === id);
        return heater ? describeHeaterHover(heater, screenX, screenY) : null;
      }
      const table = liveEvent.tables.find((t) => t.id === id);
      if (!table) return null;
      let assignments = liveEvent.currentPlan.assignments;
      if (
        live.moveDiffOverlayActive &&
        live.moveDiffCompareMode === 'before' &&
        live.planHistory.length >= 2
      ) {
        const activeIdx = live.planHistory.findIndex((s) => s.version === liveEvent.activeVersion);
        const prev =
          activeIdx > 0
            ? live.planHistory[activeIdx - 1]
            : activeIdx === 0
              ? null
              : live.planHistory[live.planHistory.length - 2];
        if (prev) assignments = prev.assignments;
      }
      const occupants = Object.entries(assignments).filter(([, tId]) => tId === table.id);
      const liveGuestById = new Map(liveEvent.guests.map((g) => [g.id, g]));
      const wcCount = occupants.filter(([gId]) =>
        liveGuestById.get(gId)?.tags.includes('wheelchair'),
      ).length;
      const effCap = getEffectiveCapacity(table, wcCount, liveEvent.config);
      const status = table.isDisabled
        ? 'Disabled'
        : table.isFrozen
          ? 'Frozen'
          : occupants.length > effCap
            ? 'OVER CAPACITY'
            : `${occupants.length}/${effCap} seated`;
      return {
        kind: 'table',
        id: table.id,
        label: `${table.label} · ${table.zone}`,
        detail: `${status} · Warmth ${table.warmthScore} · Noise ${table.noiseScore}`,
        screenX,
        screenY,
      };
    },
    [describeHeaterHover],
  );

  const hoverDescribersRef = useRef({
    describeHoverLive,
    selectTable,
    toggleHeater,
  });
  hoverDescribersRef.current = {
    describeHoverLive,
    selectTable,
    toggleHeater,
  };

  const applyProjectedLabels = useCallback((labels: ProjectedLabel[]) => {
    const layer = labelLayerRef.current;
    if (!layer) return;
    const pool = labelDomPoolRef.current;
    const activeIds = new Set<string>();

    for (const item of labels) {
      activeIds.add(item.id);
      let el = pool.get(item.id);
      if (!el) {
        el = document.createElement('div');
        layer.appendChild(el);
        pool.set(item.id, el);
      }

      const toneCls = LABEL_TONE_CLASSES[item.tone];
      const baseCls =
        item.tone === 'landmark'
          ? 'pointer-events-none absolute top-0 left-0 -translate-x-1/2 -translate-y-1/2 rounded-full border px-2.5 py-0.5 text-[13px] font-semibold tracking-wider uppercase whitespace-nowrap backdrop-blur-md'
          : item.tone === 'aisle'
            ? 'pointer-events-none absolute top-0 left-0 -translate-x-1/2 -translate-y-1/2 rounded-full border px-2 py-0.5 text-[13px] font-semibold tracking-wider uppercase whitespace-nowrap backdrop-blur-sm'
            : 'pointer-events-none absolute top-0 left-0 -translate-x-1/2 -translate-y-1/2 rounded-full border px-2.5 py-0.5 font-mono text-[13px] font-bold tracking-tight whitespace-nowrap backdrop-blur-md';

      el.className = `${baseCls} ${toneCls}`;
      if (el.textContent !== item.text) {
        el.textContent = item.text;
      }
      if (!item.visible) {
        el.style.display = 'none';
      } else {
        el.style.display = 'block';
        el.style.transform = `translate3d(${Math.round(item.x)}px, ${Math.round(item.y)}px, 0)`;
      }
    }

    for (const [id, el] of pool.entries()) {
      if (!activeIds.has(id)) {
        el.remove();
        pool.delete(id);
      }
    }
  }, []);

  const clearProjectedLabels = useCallback(() => {
    const pool = labelDomPoolRef.current;
    for (const el of pool.values()) {
      el.remove();
    }
    pool.clear();
  }, []);

  // Mount & manage Three.js 2.5D Diorama Engine when in WebGL 2.5D mode
  useEffect(() => {
    if (!useWebGl3D) {
      clearProjectedLabels();
      return;
    }
    const canvas = glCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const w = Math.max(240, container.clientWidth || size.width);
    const h = Math.max(240, container.clientHeight || size.height);

    let engine: ShaadiDioramaEngine;
    try {
      engine = new ShaadiDioramaEngine(canvas, w, h, {
        onFps: (nextFps) => setFps(nextFps),
        onZoomChange: (pct) => setZoomPct(pct),
        onHoverChange: (hit) => {
          if (!hit) {
            hoveredHeaterIdRef.current = null;
            hoveredTableIdRef.current = null;
            setHoverTarget(null);
            return;
          }
          if (hit.kind === 'heater') {
            hoveredHeaterIdRef.current = hit.id;
            hoveredTableIdRef.current = null;
          } else {
            hoveredHeaterIdRef.current = null;
            hoveredTableIdRef.current = hit.id;
          }
          setHoverTarget(
            hoverDescribersRef.current.describeHoverLive(
              hit.kind,
              hit.id,
              hit.screenX,
              hit.screenY,
            ),
          );
        },
        onTableSelect: (tableId) => hoverDescribersRef.current.selectTable(tableId),
        onHeaterToggle: (heaterId) => hoverDescribersRef.current.toggleHeater(heaterId),
        onProjectedLabels: applyProjectedLabels,
        onContextLost: () => {
          setWebglFailed(true);
        },
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    engineRef.current = engine;
    engine.setRightInsetPx(
      getDesktopRightInset(w, renderInputsRef.current.panelCollapsed),
      true,
    );
    const initialInput: DioramaInputState = {
      event: renderInputsRef.current.event,
      selectedTableId: renderInputsRef.current.selectedTableId,
      selectedGuestId: renderInputsRef.current.selectedGuestId,
      highlightedTableId: renderInputsRef.current.highlightedTableId,
      activeMoveAnimation: renderInputsRef.current.activeMoveAnimation,
      lastHeaterOutage: renderInputsRef.current.lastHeaterOutage,
      heatmapMode: renderInputsRef.current.heatmapMode,
      moveDiffOverlayActive: renderInputsRef.current.moveDiffOverlayActive,
    };
    engine.updateState(initialInput);
    setZoomPct(engine.getZoomPct());

    return () => {
      engine.dispose();
      engineRef.current = null;
      clearProjectedLabels();
    };
  }, [useWebGl3D, ShaadiDioramaEngine]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep active hover tooltip synchronized whenever live store state updates externally
  useEffect(() => {
    setHoverTarget((prev) => {
      if (!prev) return null;
      if (prev.kind === 'heater') {
        const heater = heaterById.get(prev.id);
        if (!heater) return null;
        const next = describeHeaterHover(heater, prev.screenX, prev.screenY);
        if (next.label === prev.label && next.detail === prev.detail) return prev;
        return next;
      }
      const table = tableById.get(prev.id);
      if (!table) return null;
      const next = describeTableHover(table, prev.screenX, prev.screenY);
      if (next.label === prev.label && next.detail === prev.detail) return prev;
      return next;
    });
  }, [effectiveEvent, heaterById, tableById, describeHeaterHover, describeTableHover]);

  // Sync reactive store state into Three.js engine without remounting
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !useWebGl3D) return;
    engine.updateState({
      event: effectiveEvent,
      selectedTableId,
      selectedGuestId,
      highlightedTableId,
      activeMoveAnimation,
      lastHeaterOutage,
      heatmapMode,
      moveDiffOverlayActive,
    });
  }, [
    useWebGl3D,
    effectiveEvent,
    selectedTableId,
    selectedGuestId,
    highlightedTableId,
    activeMoveAnimation,
    lastHeaterOutage,
    heatmapMode,
    moveDiffOverlayActive,
  ]);

  const resetView = useCallback(() => {
    focusTween2DRef.current = null;
    if (useWebGl3D && engineRef.current) {
      engineRef.current.setRightInsetPx(
        getDesktopRightInset(size.width, panelCollapsed),
        false,
      );
      engineRef.current.resetView();
      setZoomPct(engineRef.current.getZoomPct());
      return;
    }
    const container = containerRef.current;
    const w = container ? container.clientWidth : size.width;
    const h = container ? container.clientHeight : size.height;
    const fitted = fitViewportToCanvas(
      w,
      h,
      viewMode,
      getCanvasViewportInsets(w, panelCollapsed),
    );
    viewportRef.current = fitted;
    setZoomPct(Math.round(fitted.zoom * 100));
  }, [panelCollapsed, size.height, size.width, useWebGl3D, viewMode]);

  // Re-fit 2D viewport & clear hover/drag state when switching modes
  useEffect(() => {
    focusTween2DRef.current = null;
    hoveredTableIdRef.current = null;
    hoveredHeaterIdRef.current = null;
    dragTargetTableIdRef.current = null;
    pointerGridPos2DRef.current = null;
    setHoverTarget(null);
    if (useWebGl3D) return;
    const container = containerRef.current;
    const w = container ? container.clientWidth : size.width;
    const h = container ? container.clientHeight : size.height;
    if (w > 0 && h > 0) {
      const fitted = fitViewportToCanvas(
        w,
        h,
        viewMode,
        getCanvasViewportInsets(w, panelCollapsed),
      );
      viewportRef.current = fitted;
      setZoomPct(Math.round(fitted.zoom * 100));
    }
    dragPreviewRef.current = null;
  }, [viewMode, useWebGl3D]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-frame cleanly when panelCollapsed toggles
  useEffect(() => {
    if (prevPanelCollapsedRef.current === panelCollapsed) return;
    prevPanelCollapsedRef.current = panelCollapsed;
    resetView();
  }, [panelCollapsed, resetView]);

  // Smoothly focus camera onto target table on cameraFocusRequest
  useEffect(() => {
    if (!cameraFocusRequest) return;
    if (cameraFocusRequest.nonce === lastHandledFocusNonceRef.current) return;
    lastHandledFocusNonceRef.current = cameraFocusRequest.nonce;

    if (useWebGl3D && engineRef.current) {
      engineRef.current.focusOnTable(cameraFocusRequest.tableId);
      return;
    }

    const table = tableById.get(cameraFocusRequest.tableId);
    if (!table) return;
    const vp = viewportRef.current;
    const targetZoom = clampZoom(Math.max(vp.zoom, 1.55));
    const open = computeOpenViewportBounds(
      vp.width,
      vp.height,
      getCanvasViewportInsets(vp.width, panelCollapsed),
    );

    let toPanX: number;
    let toPanY: number;
    if (viewMode === '2.5d') {
      const halfW = (vp.tileWidth * targetZoom) / 2;
      const halfH = (vp.tileHeight * targetZoom) / 2;
      toPanX = open.centerX - (table.x - table.y) * halfW;
      toPanY = open.centerY - (table.x + table.y) * halfH;
    } else {
      const unit = BASE_2D_UNIT * targetZoom;
      toPanX = open.centerX - table.x * unit;
      toPanY = open.centerY - table.y * unit;
    }

    if (reducedMotionRef.current) {
      focusTween2DRef.current = null;
      viewportRef.current = {
        ...vp,
        panX: toPanX,
        panY: toPanY,
        zoom: targetZoom,
      };
      setZoomPct(Math.round(targetZoom * 100));
      return;
    }

    focusTween2DRef.current = {
      startTime: performance.now(),
      durationMs: 400,
      fromPanX: vp.panX,
      fromPanY: vp.panY,
      fromZoom: vp.zoom,
      toPanX,
      toPanY,
      toZoom: targetZoom,
    };
  }, [cameraFocusRequest, panelCollapsed, tableById, useWebGl3D, viewMode]);

  // Track container size via ResizeObserver
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = (w: number, h: number) => {
      const width = Math.max(240, Math.floor(w));
      const height = Math.max(240, Math.floor(h));
      setSize((prev) => {
        if (prev.width === width && prev.height === height) return prev;
        return { width, height };
      });

      if (engineRef.current) {
        engineRef.current.setRightInsetPx(
          getDesktopRightInset(width, renderInputsRef.current.panelCollapsed),
          false,
        );
        engineRef.current.resize(width, height, false);
      }

      const prevVp = viewportRef.current;
      if (prevVp.width === 960 && prevVp.height === 620 && prevVp.zoom === 1) {
        const fitted = fitViewportToCanvas(
          width,
          height,
          renderInputsRef.current.viewMode,
          getCanvasViewportInsets(width, renderInputsRef.current.panelCollapsed),
        );
        viewportRef.current = fitted;
        if (!engineRef.current) {
          setZoomPct(Math.round(fitted.zoom * 100));
        }
      } else {
        viewportRef.current = {
          ...prevVp,
          width,
          height,
          panX: prevVp.panX + (width - prevVp.width) / 2,
          panY: prevVp.panY + (height - prevVp.height) / 2,
        };
      }
    };

    updateSize(container.clientWidth, container.clientHeight);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Spacebar pan modifier + FPS badge keyboard toggle (Alt+F / Shift+D)
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName.toUpperCase();
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target.isContentEditable
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;

      if (e.code === 'Space') {
        setSpacePressed(true);
        return;
      }

      if (
        (e.altKey && (e.key === 'f' || e.key === 'F')) ||
        (e.shiftKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          (e.key === 'f' || e.key === 'F' || e.key === 'd' || e.key === 'D'))
      ) {
        e.preventDefault();
        setShowFps((prev) => !prev);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // Track prefers-reduced-motion live
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotionRef.current = mq.matches;
    const onChange = (ev: MediaQueryListEvent) => {
      reducedMotionRef.current = ev.matches;
      if (ev.matches) {
        focusTween2DRef.current = null;
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Non-passive wheel listener for smooth cursor-anchored zoom on active canvas
  useEffect(() => {
    const canvas = useWebGl3D ? glCanvasRef.current : canvas2dRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;

      if (useWebGl3D && engineRef.current) {
        engineRef.current.zoomAtScreenPoint(factor, sx, sy);
        return;
      }

      focusTween2DRef.current = null;
      const vp = viewportRef.current;
      const next = zoomViewportAt(
        vp,
        vp.zoom * factor,
        sx,
        sy,
        renderInputsRef.current.viewMode,
      );
      viewportRef.current = next;
      setZoomPct(Math.round(next.zoom * 100));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [useWebGl3D]);

  // 2D Blueprint & WebGL-Fallback 2D Canvas rAF loop
  useEffect(() => {
    if (useWebGl3D) return;
    const canvas = canvas2dRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastFramePerf = performance.now();
    let emaFps = 60;
    let lastFpsPublish = lastFramePerf;

    const frame = (perfNow: number) => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        rafId = window.requestAnimationFrame(frame);
        return;
      }
      const dt = Math.max(1, perfNow - lastFramePerf);
      lastFramePerf = perfNow;
      const instFps = Math.min(120, 1000 / dt);
      emaFps = emaFps * 0.9 + instFps * 0.1;
      if (perfNow - lastFpsPublish > 400) {
        lastFpsPublish = perfNow;
        setFps(Math.round(emaFps));
      }

      // Step smooth 2D camera focus tween if active
      const tween = focusTween2DRef.current;
      if (tween) {
        const elapsed = perfNow - tween.startTime;
        const rawT = Math.min(1, Math.max(0, elapsed / tween.durationMs));
        const eased = 1 - Math.pow(1 - rawT, 3);
        const nextZoom = tween.fromZoom + (tween.toZoom - tween.fromZoom) * eased;
        viewportRef.current = {
          ...viewportRef.current,
          panX: tween.fromPanX + (tween.toPanX - tween.fromPanX) * eased,
          panY: tween.fromPanY + (tween.toPanY - tween.fromPanY) * eased,
          zoom: nextZoom,
        };
        setZoomPct(Math.round(nextZoom * 100));
        if (rawT >= 1) {
          focusTween2DRef.current = null;
        }
      }

      const vp = viewportRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(vp.width * dpr);
      const targetH = Math.round(vp.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const inputs = renderInputsRef.current;
      const nowMs = Date.now();

      if (inputs.viewMode === '2.5d') {
        render25D(ctx, {
          event: inputs.event,
          viewport: vp,
          selectedTableId: inputs.selectedTableId,
          selectedGuestId: inputs.selectedGuestId,
          highlightedTableId: inputs.highlightedTableId,
          hoveredTableId: hoveredTableIdRef.current,
          hoveredHeaterId: hoveredHeaterIdRef.current,
          dragTargetTableId: dragTargetTableIdRef.current,
          activeMoveAnimation: inputs.activeMoveAnimation,
          lastHeaterOutage: inputs.lastHeaterOutage,
          nowMs,
        });
      } else {
        render2D(ctx, {
          event: inputs.event,
          viewport: vp,
          selectedTableId: inputs.selectedTableId,
          selectedGuestId: inputs.selectedGuestId,
          highlightedTableId: inputs.highlightedTableId,
          hoveredTableId: hoveredTableIdRef.current,
          hoveredHeaterId: hoveredHeaterIdRef.current,
          dragTargetTableId: dragTargetTableIdRef.current,
          dragPreview: dragPreviewRef.current,
          activeMoveAnimation: inputs.activeMoveAnimation,
          lastHeaterOutage: inputs.lastHeaterOutage,
          heatmapMode: inputs.heatmapMode,
          moveDiffOverlayActive: inputs.moveDiffOverlayActive,
          pointerGridPos: pointerGridPos2DRef.current,
          reducedMotion: reducedMotionRef.current,
          nowMs,
        });
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, [useWebGl3D]);

  const getLocalCoords = (clientX: number, clientY: number) => {
    const activeCanvas = useWebGl3D ? glCanvasRef.current : canvas2dRef.current;
    if (!activeCanvas) return { sx: 0, sy: 0 };
    const rect = activeCanvas.getBoundingClientRect();
    return {
      sx: clientX - rect.left,
      sy: clientY - rect.top,
    };
  };

  const updateHover2D = useCallback(
    (sx: number, sy: number) => {
      const vp = viewportRef.current;
      pointerGridPos2DRef.current =
        viewMode === '2d' ? toGridFrom2D(sx, sy, vp) : toCartesian(sx, sy, vp);
      const heater = hitTestHeater(sx, sy, event.heaters, vp, viewMode);
      if (heater) {
        hoveredHeaterIdRef.current = heater.id;
        hoveredTableIdRef.current = null;
        setHoverTarget(describeHeaterHover(heater, sx, sy));
        return;
      }
      const table = hitTestTable(sx, sy, event.tables, vp, viewMode);
      if (table) {
        hoveredHeaterIdRef.current = null;
        hoveredTableIdRef.current = table.id;
        setHoverTarget(describeTableHover(table, sx, sy));
        return;
      }
      hoveredHeaterIdRef.current = null;
      hoveredTableIdRef.current = null;
      setHoverTarget(null);
    },
    [describeHeaterHover, describeTableHover, event.heaters, event.tables, viewMode],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const activeCanvas = e.currentTarget;
    activeCanvas.setPointerCapture(e.pointerId);
    const { sx, sy } = getLocalCoords(e.clientX, e.clientY);
    const vp = viewportRef.current;

    if (
      viewMode === '2d' &&
      e.button === 0 &&
      !spacePressed &&
      selectedTable &&
      selectedTableOccupants.length > 0
    ) {
      const seats = getTableGuestSeatPositions2D(selectedTable, selectedTableOccupants, vp);
      for (const seat of seats) {
        if (Math.hypot(sx - seat.x, sy - seat.y) <= Math.max(9, seat.radius + 5)) {
          pointerSessionRef.current = {
            mode: 'drag-guest',
            pointerId: e.pointerId,
            startX: sx,
            startY: sy,
            lastX: sx,
            lastY: sy,
            moved: false,
            startPanX: vp.panX,
            startPanY: vp.panY,
            guestId: seat.guest.id,
            guestName: seat.guest.name,
            sourceTableId: selectedTable.id,
          };
          selectGuest(seat.guest.id);
          dragPreviewRef.current = {
            guestId: seat.guest.id,
            guestName: seat.guest.name,
            sourceTableId: selectedTable.id,
            hoverTableId: selectedTable.id,
            screenX: sx,
            screenY: sy,
          };
          return;
        }
      }
    }

    pointerSessionRef.current = {
      mode: 'pan',
      pointerId: e.pointerId,
      startX: sx,
      startY: sy,
      lastX: sx,
      lastY: sy,
      moved: false,
      startPanX: vp.panX,
      startPanY: vp.panY,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { sx, sy } = getLocalCoords(e.clientX, e.clientY);
    const session = pointerSessionRef.current;

    if (!session) {
      if (useWebGl3D && engineRef.current) {
        engineRef.current.handlePointerMove(sx, sy);
      } else {
        updateHover2D(sx, sy);
      }
      return;
    }

    const dx = sx - session.startX;
    const dy = sy - session.startY;
    const stepDx = sx - session.lastX;
    const stepDy = sy - session.lastY;

    if (!session.moved && Math.hypot(dx, dy) > 6) {
      session.moved = true;
      if (session.mode === 'pan') {
        setIsPanning(true);
      }
    }

    session.lastX = sx;
    session.lastY = sy;

    if (session.mode === 'drag-guest' && session.guestId) {
      const targetTable = hitTestTable(
        sx,
        sy,
        event.tables,
        viewportRef.current,
        viewMode,
      );
      dragPreviewRef.current = {
        guestId: session.guestId,
        guestName: session.guestName ?? 'Guest',
        sourceTableId: session.sourceTableId ?? null,
        hoverTableId: targetTable?.id ?? null,
        screenX: sx,
        screenY: sy,
      };
      return;
    }

    if (session.mode === 'pan' && session.moved) {
      focusTween2DRef.current = null;
      if (useWebGl3D && engineRef.current) {
        engineRef.current.panByScreenDelta(stepDx, stepDy);
      } else {
        viewportRef.current = {
          ...viewportRef.current,
          panX: session.startPanX + dx,
          panY: session.startPanY + dy,
        };
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const activeCanvas = e.currentTarget;
    if (activeCanvas.hasPointerCapture(e.pointerId)) {
      activeCanvas.releasePointerCapture(e.pointerId);
    }

    const session = pointerSessionRef.current;
    pointerSessionRef.current = null;
    setIsPanning(false);

    if (!session) return;
    const { sx, sy } = getLocalCoords(e.clientX, e.clientY);
    const vp = viewportRef.current;

    if (session.mode === 'drag-guest') {
      dragPreviewRef.current = null;
      if (session.moved && session.guestId) {
        const target = hitTestTable(sx, sy, event.tables, vp, viewMode);
        if (target && target.id !== session.sourceTableId) {
          moveGuestManual(session.guestId, target.id);
          selectTable(target.id);
        }
      }
      return;
    }

    if (!session.moved && e.button === 0 && !spacePressed && !e.altKey && !e.shiftKey) {
      if (useWebGl3D && engineRef.current) {
        engineRef.current.handleClick(sx, sy);
        engineRef.current.handlePointerMove(sx, sy);
        return;
      }

      const heater = hitTestHeater(sx, sy, event.heaters, vp, viewMode);
      if (heater) {
        toggleHeater(heater.id);
        updateHover2D(sx, sy);
        return;
      }
      const table = hitTestTable(sx, sy, event.tables, vp, viewMode);
      if (table) {
        selectTable(table.id);
        return;
      }
      selectTable(null);
    }
  };

  const handlePointerLeave = () => {
    pointerGridPos2DRef.current = null;
    if (!pointerSessionRef.current) {
      if (useWebGl3D && engineRef.current) {
        engineRef.current.handlePointerLeave();
      } else {
        hoveredHeaterIdRef.current = null;
        hoveredTableIdRef.current = null;
        setHoverTarget(null);
      }
    }
  };

  // HTML5 Drag & Drop support (3D WebGL Diorama AND 2D Blueprint)
  const extractDragPayload = (
    dt: DataTransfer,
  ): { guestId: string | null; fromTableId: string | null } => {
    const parseJson = (raw: string): { guestId: string | null; fromTableId: string | null } | null => {
      if (!raw || !raw.trim().startsWith('{')) return null;
      try {
        const parsed = JSON.parse(raw) as { guestId?: unknown; fromTableId?: unknown };
        if (typeof parsed.guestId === 'string' && guestById.has(parsed.guestId)) {
          return {
            guestId: parsed.guestId,
            fromTableId: typeof parsed.fromTableId === 'string' ? parsed.fromTableId : null,
          };
        }
      } catch {
        // Ignore non-JSON plain text
      }
      return null;
    };

    const jsonPayload = parseJson(dt.getData('application/json'));
    if (jsonPayload) return jsonPayload;

    const plainRaw = dt.getData('text/plain');
    const plainJson = parseJson(plainRaw);
    if (plainJson) return plainJson;

    const customId =
      dt.getData('application/x-shaadi-guest-id') || dt.getData('text/shaadi-guest-id');
    if (customId && guestById.has(customId)) {
      return {
        guestId: customId,
        fromTableId: event.currentPlan.assignments[customId] ?? null,
      };
    }

    if (plainRaw && guestById.has(plainRaw)) {
      return {
        guestId: plainRaw,
        fromTableId: event.currentPlan.assignments[plainRaw] ?? null,
      };
    }

    if (dragPreviewRef.current?.guestId && guestById.has(dragPreviewRef.current.guestId)) {
      return {
        guestId: dragPreviewRef.current.guestId,
        fromTableId: dragPreviewRef.current.sourceTableId ?? null,
      };
    }

    return { guestId: null, fromTableId: null };
  };

  const handleCanvasDragOver = (e: React.DragEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const { sx, sy } = getLocalCoords(e.clientX, e.clientY);

    if (useWebGl3D && engineRef.current) {
      const targetTableId = engineRef.current.hitTestTableAtScreen(sx, sy);
      engineRef.current.setDragTargetTable(targetTableId);
      const targetTable = targetTableId ? (tableById.get(targetTableId) ?? null) : null;
      setHoverTarget(targetTable ? describeTableHover(targetTable, sx, sy) : null);
      return;
    }

    const target = hitTestTable(sx, sy, event.tables, viewportRef.current, viewMode);
    dragTargetTableIdRef.current = target?.id ?? null;
    setHoverTarget(target ? describeTableHover(target, sx, sy) : null);

    const { guestId, fromTableId } = extractDragPayload(e.dataTransfer);
    if (guestId) {
      const guest = guestById.get(guestId);
      dragPreviewRef.current = {
        guestId,
        guestName: guest?.name ?? 'Guest',
        sourceTableId: fromTableId ?? event.currentPlan.assignments[guestId] ?? null,
        hoverTableId: target?.id ?? null,
        screenX: sx,
        screenY: sy,
      };
    }
  };

  const handleCanvasDrop = (e: React.DragEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { sx, sy } = getLocalCoords(e.clientX, e.clientY);
    const { guestId, fromTableId } = extractDragPayload(e.dataTransfer);

    dragPreviewRef.current = null;
    dragTargetTableIdRef.current = null;
    setHoverTarget(null);

    if (useWebGl3D && engineRef.current) {
      const targetTableId = engineRef.current.hitTestTableAtScreen(sx, sy);
      engineRef.current.setDragTargetTable(null);
      if (guestId && targetTableId && targetTableId !== fromTableId) {
        moveGuestManual(guestId, targetTableId);
        selectGuest(guestId);
        selectTable(targetTableId);
      }
      return;
    }

    const target = hitTestTable(sx, sy, event.tables, viewportRef.current, viewMode);
    if (guestId && target && target.id !== fromTableId) {
      moveGuestManual(guestId, target.id);
      selectGuest(guestId);
      selectTable(target.id);
    }
  };

  const handleCanvasDragLeave = () => {
    dragPreviewRef.current = null;
    dragTargetTableIdRef.current = null;
    engineRef.current?.setDragTargetTable(null);
    setHoverTarget(null);
  };

  const handleChipDragStart = (e: React.DragEvent<HTMLDivElement>, guest: Guest) => {
    const payload = JSON.stringify({
      guestId: guest.id,
      fromTableId: selectedTableId,
    });
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-shaadi-guest-id', guest.id);
    e.dataTransfer.setData('application/json', payload);
    e.dataTransfer.setData('text/plain', payload);
    dragPreviewRef.current = {
      guestId: guest.id,
      guestName: guest.name,
      sourceTableId: selectedTableId,
      hoverTableId: selectedTableId,
      screenX: 0,
      screenY: 0,
    };
    selectGuest(guest.id);
  };

  const nudgeZoom = (factor: number) => {
    focusTween2DRef.current = null;
    if (useWebGl3D && engineRef.current) {
      engineRef.current.zoomBy(factor);
      return;
    }
    const vp = viewportRef.current;
    const open = computeOpenViewportBounds(
      vp.width,
      vp.height,
      getCanvasViewportInsets(vp.width, panelCollapsed),
    );
    const next = zoomViewportAt(
      vp,
      vp.zoom * factor,
      open.centerX,
      open.centerY,
      viewMode,
    );
    viewportRef.current = next;
    setZoomPct(Math.round(next.zoom * 100));
  };

  const heatmapScaleInfo = useMemo(
    () =>
      heatmapMode === 'off'
        ? null
        : computeHeatmapScaleInfo(
            heatmapMode,
            event.draughtZones,
            event.config.warmZoneThreshold,
          ),
    [heatmapMode, event.draughtZones, event.config.warmZoneThreshold],
  );

  const cursorClass = isPanning
    ? 'cursor-grabbing'
    : spacePressed
      ? 'cursor-grab'
      : hoverTarget
        ? 'cursor-pointer'
        : 'cursor-default';

  // Clamp floating tooltip within safe canvas bounds
  const tooltipStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!hoverTarget) return undefined;
    const maxRight = size.width >= 1024 ? size.width - 376 : size.width - 20;
    const left = Math.min(Math.max(16, hoverTarget.screenX + 16), Math.max(16, maxRight - 260));
    const top = Math.min(Math.max(76, hoverTarget.screenY - 14), Math.max(76, size.height - 140));
    return { transform: `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)` };
  }, [hoverTarget, size.height, size.width]);

  return (
    <div
      ref={containerRef}
      style={{ isolation: 'isolate' }}
      className="relative h-full w-full max-w-full overflow-hidden overflow-x-hidden bg-gradient-to-b from-[#8EC8FA] via-[#AED8FD] to-[#DCEDFF] select-none"
    >
      {useWebGl3D ? (
        <canvas
          key="gl-25d"
          ref={glCanvasRef}
          aria-label="2.5D Isometric Winter Lawn Seating Diorama"
          data-active-heaters={event.heaters.filter((h) => h.isActive).length}
          data-total-heaters={event.heaters.length}
          className={`block h-full w-full touch-none ${cursorClass}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          onContextMenu={(e) => e.preventDefault()}
          onDragOver={handleCanvasDragOver}
          onDrop={handleCanvasDrop}
          onDragLeave={handleCanvasDragLeave}
        />
      ) : (
        <canvas
          key="canvas-2d"
          ref={canvas2dRef}
          aria-label={
            viewMode === '2d'
              ? '2D Precision Seating Blueprint'
              : '2.5D Isometric Winter Lawn Fallback Canvas'
          }
          className={`block h-full w-full touch-none ${cursorClass}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          onContextMenu={(e) => e.preventDefault()}
          onDragOver={handleCanvasDragOver}
          onDrop={handleCanvasDrop}
          onDragLeave={handleCanvasDragLeave}
        />
      )}

      {/* Projected 3D Landmark / Selection / Conflict Callout Layer (DOM-pooled, zero React re-renders) */}
      {useWebGl3D && (
        <div
          ref={labelLayerRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden"
        />
      )}

      {/* Floating Hovered Table / Heater Glassmorphic Tooltip */}
      {hoverTarget && tooltipStyle && (
        <div
          style={tooltipStyle}
          className="pointer-events-none absolute top-0 left-0 z-20 max-w-xs rounded-xl frozen-glass px-3 py-2 text-[13px] text-[#0B1A33]"
        >
          <div className="font-semibold text-[#92400E]">{hoverTarget.label}</div>
          <div className="mt-0.5 text-[13px] text-[#1E293B]">{hoverTarget.detail}</div>
        </div>
      )}

      {/* Top-Left Stack: Chilled Elders Alert (when active) + Collapsible Map Legend */}
      <div className="pointer-events-none absolute top-28 sm:top-[106px] xl:top-[72px] left-4 z-[15] flex max-w-[calc(100%-2rem)] flex-col items-start gap-2">
        {hasChilledElders && (
          <div
            role="alert"
            className="pointer-events-auto flex w-full max-w-[440px] flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-500/60 bg-rose-50/75 px-3 py-2 text-[13px] text-rose-950 shadow-[0_8px_28px_rgba(225,29,72,0.18)] backdrop-blur-[20px] backdrop-saturate-[160%]"
          >
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="size-4 shrink-0 text-rose-600" />
              <span>
                <strong className="font-semibold text-rose-900">
                  Chilled Elders Alert:
                </strong>{' '}
                <span className="font-mono font-semibold">{chilledEldersCount}</span> elder
                {chilledEldersCount === 1 ? '' : 's'} below warmth threshold
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <PillButton
                variant="danger"
                size="sm"
                disabled={isSolving}
                onClick={() => {
                  applyPreset('heater_emergency');
                  void runSolve('Heater Emergency Repair', 'incremental_repair');
                }}
              >
                Auto-Rescue Elders
              </PillButton>
              <PillButton
                variant="secondary"
                size="sm"
                disabled={isSolving}
                onClick={addHeaterNearColdest}
              >
                <Flame className="size-3.5 text-[#D97706]" />
                Add 2 Heaters
              </PillButton>
            </div>
          </div>
        )}

        {/* Collapsible Map Legend */}
        <div className="pointer-events-auto flex max-w-full flex-col items-start gap-1.5">
          <button
            type="button"
            onClick={() => setLegendOpen(!legendOpen)}
            aria-expanded={legendOpen}
            className="frozen-glass inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-semibold tracking-wide text-[#0B1A33] transition-[border-color,background-color,color] duration-150 hover:border-amber-600/60 hover:bg-white/62 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            <Layers className="h-3.5 w-3.5 text-[#B45309]" />
            <span>Legend</span>
            {legendOpen ? (
              <ChevronUp className="h-3.5 w-3.5 text-[#1E293B]" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-[#1E293B]" />
            )}
          </button>

          {legendOpen && (
            <div className="frozen-glass w-[296px] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-14rem)] overflow-y-auto rounded-2xl px-3 py-2.5 text-[13px] text-[#0B1A33]">
              <div className="mb-1.5 text-[13px] font-bold tracking-wider text-[#0F172A] uppercase">
                Venue Features
              </div>
              <div className="grid grid-cols-3 gap-x-2.5 gap-y-1.5 text-[#1E293B]">
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <Flame className="h-3.5 w-3.5 shrink-0 text-[#D97706]" />
                  Heater
                </span>
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <Wind className="h-3.5 w-3.5 shrink-0 text-[#0284C7]" />
                  Draught
                </span>
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-amber-700/60 bg-[#F59E0B]" />
                  Elder
                </span>
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-cyan-800/60 bg-[#06B6D4]" />
                  Wheelchair
                </span>
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <Users className="h-3.5 w-3.5 shrink-0 text-[#C026D3]" />
                  VIP
                </span>
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  <Snowflake className="h-3.5 w-3.5 shrink-0 text-[#0284C7]" />
                  Frozen
                </span>
              </div>

              <div className="my-2 h-px w-full bg-slate-400/35" />

              <div className="mb-1.5 text-[13px] font-bold tracking-wider text-[#0F172A] uppercase">
                Table Key
              </div>
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-[#B45309] bg-[#F2994A]" />
                    Marigold · Sunburst
                  </span>
                  <span className="text-[#1E293B]">Elder / VIP</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <span className="h-2.5 w-2.5 shrink-0 rotate-45 border border-[#0E7490] bg-[#06B6D4]" />
                    Teal · Diamond
                  </span>
                  <span className="text-[#1E293B]">Accessible</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-[#86198F] bg-[#D946EF]" />
                    Fuchsia · Lotus
                  </span>
                  <span className="text-[#1E293B]">Bride Side</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-[#B45309] bg-[#FFF8EB]" />
                    Cream · Stripe
                  </span>
                  <span className="text-[#1E293B]">Groom / Mutual</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <Snowflake className="h-3 w-3 shrink-0 text-[#0284C7]" />
                    Ice · Snowflake
                  </span>
                  <span className="text-[#1E293B]">Frozen</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-[#0F172A]">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-[#475569] bg-[#94A3B8]" />
                    Slate · Hatch
                  </span>
                  <span className="text-[#1E293B]">Disabled</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Top-Right Stack: FPS Debug Badge, Heatmap Segmented Bar, Scale Bar & Move Diff Pill */}
      <div
        className={`pointer-events-none absolute top-28 sm:top-[106px] xl:top-[72px] right-4 z-10 flex flex-col items-end gap-1.5 ${
          panelCollapsed ? '' : 'lg:right-[336px] xl:right-[364px]'
        }`}
      >
        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5">
          {showFps && (
            <div className="frozen-glass rounded-xl px-2.5 py-1.5 font-mono text-[13px] font-semibold tabular-nums text-emerald-900">
              {fps} FPS
            </div>
          )}

          {/* Heatmap Overlay Segmented Control */}
          <div
            role="group"
            aria-label="Heatmap Overlay"
            className="frozen-glass flex items-center gap-0.5 rounded-xl p-0.5"
          >
            {HEATMAP_OPTIONS.map((opt) => {
              const active = heatmapMode === opt.value;
              const activeCls =
                opt.value === 'warmth'
                  ? 'bg-[#B45309] text-white font-semibold shadow-xs'
                  : opt.value === 'draught'
                    ? 'bg-[#0369A1] text-white font-semibold shadow-xs'
                    : opt.value === 'noise'
                      ? 'bg-[#A21CAF] text-white font-semibold shadow-xs'
                      : 'border border-amber-600/40 bg-amber-500/20 text-[#92400E] font-semibold shadow-xs';
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setHeatmapMode(opt.value)}
                  className={`rounded-lg px-2.5 py-1 text-[13px] transition-[background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    active
                      ? activeCls
                      : 'text-[#334155] hover:bg-white/75 hover:text-[#0F172A]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Compact Heatmap Gradient Scale Bar */}
        {heatmapMode !== 'off' && heatmapScaleInfo && (
          <div className="frozen-glass pointer-events-none flex w-64 flex-col gap-1 rounded-xl px-2.5 py-2 text-[13px] text-[#0B1A33]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold tracking-wide text-[#0F172A] uppercase">
                {heatmapScaleInfo.title}
              </span>
              {heatmapScaleInfo.cutoffLabel && (
                <span className="font-mono font-semibold text-[#92400E]">
                  {heatmapScaleInfo.cutoffLabel}
                </span>
              )}
            </div>
            <div
              className="h-2 w-full rounded-full border border-slate-900/15"
              style={{
                background:
                  heatmapMode === 'warmth'
                    ? 'linear-gradient(90deg, #1e3a8a 0%, #38bdf8 55%, #fde047 68%, #f59e0b 78%, #ef4444 100%)'
                    : heatmapMode === 'draught'
                      ? 'linear-gradient(90deg, rgba(220,239,250,0.9) 0%, #0e7490 35%, #38bdf8 70%, #bae6fd 100%)'
                      : 'linear-gradient(90deg, rgba(220,239,250,0.9) 0%, #6d28d9 35%, #d946ef 70%, #f43f5e 100%)',
              }}
            />
            <div className="flex items-center justify-between font-mono text-[13px] text-[#334155]">
              <span>Min {heatmapScaleInfo.minLabel}</span>
              <span>Max {heatmapScaleInfo.maxLabel}</span>
            </div>
          </div>
        )}

        {/* Floating Move Diff Before/After Pill & Reason Legend */}
        {moveDiffOverlayActive && (event.currentPlan.diff?.movedGuests.length ?? 0) > 0 && (
          <div className="frozen-glass pointer-events-auto flex flex-wrap items-center justify-end gap-2.5 rounded-full px-3 py-1.5 text-[13px] text-[#0B1A33]">
            <div
              role="group"
              aria-label="Move Diff Before or After"
              className="flex items-center rounded-full border border-white/80 bg-white/38 p-0.5"
            >
              <button
                type="button"
                disabled={!prevSnap}
                onClick={() => setMoveDiffCompareMode('before')}
                title={
                  prevSnap
                    ? 'Compare previous seating plan'
                    : 'No prior snapshot available'
                }
                className={`rounded-full px-2.5 py-0.5 text-[13px] font-semibold transition-[background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:cursor-not-allowed disabled:opacity-40 ${
                  moveDiffCompareMode === 'before'
                    ? 'bg-[#B45309] text-white'
                    : 'text-[#334155] hover:text-[#0F172A]'
                }`}
              >
                Before
              </button>
              <button
                type="button"
                onClick={() => setMoveDiffCompareMode('after')}
                className={`rounded-full px-2.5 py-0.5 text-[13px] font-semibold transition-[background-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  moveDiffCompareMode === 'after'
                    ? 'bg-[#B45309] text-white'
                    : 'text-[#334155] hover:text-[#0F172A]'
                }`}
              >
                After
              </button>
            </div>

            <span aria-hidden="true" className="h-4 w-px bg-slate-400/45" />

            <div className="flex flex-wrap items-center gap-3 font-semibold">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-emerald-800">
                <span className="h-2.5 w-2.5 rounded-full bg-[#059669]" />
                New RSVP
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[#92400E]">
                <span className="h-2.5 w-2.5 rounded-full bg-[#D97706]" />
                Thermal Rescue
              </span>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[#0369A1]">
                <span className="h-2.5 w-2.5 rounded-full bg-[#0284C7]" />
                Rebalance
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Bottom-Right Zoom & Fit to View Bar */}
      <div
        className={`frozen-glass pointer-events-auto absolute bottom-[150px] right-4 z-10 flex items-center rounded-xl p-0.5 text-[#0B1A33] ${
          panelCollapsed ? '' : 'lg:right-[336px] xl:right-[364px]'
        }`}
      >
        <button
          type="button"
          onClick={() => nudgeZoom(0.85)}
          title="Zoom Out"
          aria-label="Zoom Out"
          className="rounded-lg p-1.5 text-[#1E293B] transition-[background-color,color] duration-150 hover:bg-white/80 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
        >
          <ZoomOut className="h-3.5 w-3.5" />
        </button>
        <span className="px-1.5 font-mono text-[13px] font-semibold tabular-nums text-[#0F172A]">
          {zoomPct}%
        </span>
        <button
          type="button"
          onClick={() => nudgeZoom(1.18)}
          title="Zoom In"
          aria-label="Zoom In"
          className="rounded-lg p-1.5 text-[#1E293B] transition-[background-color,color] duration-150 hover:bg-white/80 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
        >
          <ZoomIn className="h-3.5 w-3.5" />
        </button>
        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-slate-400/40" />
        <button
          type="button"
          onClick={resetView}
          title="Fit to view"
          aria-label="Fit to view"
          className="flex items-center gap-1 rounded-lg px-2 py-1 text-[13px] font-semibold text-[#0F172A] transition-[background-color,color] duration-150 hover:bg-white/80 hover:text-[#92400E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
        >
          <Maximize2 className="h-3.5 w-3.5 text-[#B45309]" />
          <span>Fit to view</span>
        </button>
      </div>

      {/* Selected Table Draggable Guest Bar (in 2D Blueprint Mode) */}
      {viewMode === '2d' && selectedTable && (
        <div
          className={`frozen-glass absolute bottom-[192px] sm:bottom-[150px] left-4 z-10 max-w-[calc(100vw-2rem)] sm:max-w-[min(28rem,calc(100vw-16rem))] rounded-2xl p-2.5 text-[#0B1A33] ${
            panelCollapsed ? '' : 'lg:max-w-[min(28rem,calc(100vw-38rem))]'
          }`}
        >
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-3 text-[13px]">
            <div className="flex items-center gap-1.5 font-semibold text-emerald-800">
              <Move className="h-3.5 w-3.5 text-emerald-700" />
              <span>
                {selectedTable.label} Guests ({selectedTableOccupants.length}/
                {getEffectiveCapacity(
                  selectedTable,
                  selectedTableOccupants.filter((g) => g.tags.includes('wheelchair')).length,
                  event.config,
                )}
                )
              </span>
            </div>
            <span className="text-[13px] text-[#334155]">
              Drag any guest chip onto another table (supports over-capacity override)
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {selectedTableOccupants.map((guest) => (
              <div
                key={guest.id}
                draggable
                onDragStart={(e) => handleChipDragStart(e, guest)}
                onDragEnd={() => {
                  dragPreviewRef.current = null;
                  dragTargetTableIdRef.current = null;
                }}
                onClick={() => selectGuest(guest.id)}
                className={`flex cursor-grab items-center gap-1 rounded-full border px-2 py-0.5 text-[13px] font-medium transition-[border-color,background-color,color] duration-150 active:cursor-grabbing ${
                  selectedGuestId === guest.id
                    ? 'border-[#B45309] bg-amber-500/20 text-[#92400E]'
                    : 'border-slate-300/80 bg-white/80 text-[#0F172A] hover:border-amber-600/60'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full border border-slate-900/20 ${
                    guest.tags.includes('wheelchair')
                      ? 'bg-[#06B6D4]'
                      : guest.ageGroup === 'elder' || guest.tags.includes('elderly')
                        ? 'bg-[#F59E0B]'
                        : guest.tags.includes('vip')
                          ? 'bg-[#D946EF]'
                          : 'bg-slate-400'
                  }`}
                />
                <span>{guest.name}</span>
                {guest.isLocked && <Lock className="h-3 w-3 text-[#0369A1]" />}
              </div>
            ))}
          </div>
        </div>
      )}

    </div>
  );
};
