// HERMES milestone 1 — the CesiumJS viewer.
//
// The fork's sole map engine (design principle 1: single engine). Replaces
// the MapLibre viewer (OsirisMap) on the main page. CesiumJS is loaded from
// this app's own vendor directory (tools/prepare-cesium-assets.mjs) — no
// CDN, no Cesium ion token: OpenStreetMap imagery + ellipsoid terrain.
//
// Milestone 1 scope: OSM base map, 3D/2D/Columbus view switching, the
// Australian Tier 1 incident layer (from /api/au-incidents, AWS-coded),
// RainViewer radar as an imagery layer, and feed freshness state. Other
// OSIRIS layers are NOT ported yet — see docs/hermes-milestone-1.md.
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AWS_COLOR, AWS_LABEL, FDR_COLOR, QLD_TRAFFIC_ATTRIBUTION, type AuEntity, type AuIncidentsResponse, type AwsLevel, type FeedStatus } from '@/lib/au-incidents';
import {
  EONET_CATEGORIES,
  hazardColor,
  hazardDetailLine,
  hazardSeverityLine,
  hazardSize,
  normaliseEarthquakes,
  normaliseEonet,
  normaliseFires,
  type EonetEvent,
  type HazardEntity,
} from '@/lib/hazard';

// CesiumJS is loaded at runtime from /vendor/cesium/<version>/Cesium.js
// (combined UMD build), so the viewer works with the library's own
// workers/assets served by this app. `any` here is deliberate: the UMD
// global has no bundled types in this setup, and the viewer only touches
// the API surface used below.
/* eslint-disable @typescript-eslint/no-explicit-any */
type CesiumStatic = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

declare global {
  interface Window {
    Cesium?: CesiumStatic;
    CESIUM_BASE_URL?: string;
  }
}

export interface HermesViewerProps {
  onReady?: () => void;
  flyToLocation?: { lat: number; lng: number; zoom?: number; duration?: number; ts: number } | null;
  onMouseCoords?: (coords: { lat: number; lng: number }) => void;
  onViewStateChange?: (vs: { zoom: number; latitude: number }) => void;
  onMapCenter?: (center: { lat: number; lng: number }) => void;
  /** Australian Tier 1 incident layer. Default true. */
  auLayerVisible?: boolean;
  /** RainViewer radar imagery layer. Default false. */
  rainVisible?: boolean;
  /** HAZARD Tier 2 layers (global, native severity). Defaults match the
   *  OSIRIS initial layer state: earthquakes on, fires and weather off
   *  (fires is the heavy layer at ~2,000 points). */
  firesVisible?: boolean;
  earthquakesVisible?: boolean;
  weatherVisible?: boolean;
  onEntityClick?: (entity: AuEntity | HazardEntity) => void;
}

/** Anything the viewer can select or hover: an AU Tier 1 incident or a
 *  HAZARD Tier 2 entity. Hazard entities carry `kind`; AU entities carry
 *  `type`. */
export type PanelEntity = AuEntity | HazardEntity;

export function isHazardEntity(entity: PanelEntity): entity is HazardEntity {
  return 'kind' in entity;
}

/** Marker dot colour for either layer (AWS colours for AU, native
 *  severity colours for HAZARD). */
/** QLDTraffic marker colours by impact — traffic is not an AWS level,
 *  so closures/lanes-blocked get their own colours, never AWS_COLOR. */
function trafficColor(entity: AuEntity): string {
  return entity.metadata.impactType === 'Closures' ? '#FF6D00' : '#FFC107';
}

function dotColor(entity: PanelEntity): string {
  if (isHazardEntity(entity)) return hazardColor(entity);
  return entity.type === 'qld-traffic' ? trafficColor(entity) : AWS_COLOR[levelOf(entity)];
}

/** Second line for the detail panel / tooltip: AWS level + source for AU,
 *  native severity line + source for HAZARD. */
function subtitleLine(entity: PanelEntity): string {
  const when = entity.lastUpdated ? new Date(entity.lastUpdated).toLocaleString('en-AU') : 'updated unknown';
  if (isHazardEntity(entity)) {
    return `${hazardSeverityLine(entity)} · ${entity.source} · ${when}`;
  }
  if (entity.type === 'qld-traffic') {
    const impact = typeof entity.metadata.impactSubtype === 'string'
      ? entity.metadata.impactSubtype
      : typeof entity.metadata.impactType === 'string' ? entity.metadata.impactType : 'Traffic impact';
    return `${impact} · ${entity.source} · ${when}`;
  }
  return `${AWS_LABEL[levelOf(entity)]} · ${entity.source} · ${when}`;
}

type HazardFeedKey = 'fires' | 'earthquakes' | 'weather';

interface HazardData {
  fires: HazardEntity[];
  earthquakes: HazardEntity[];
  weather: HazardEntity[];
  feeds: Record<HazardFeedKey, FeedStatus>;
  /** Which FIRMS source served the fires data (VIIRS vs MODIS). */
  firesSource: string | null;
}

const HAZARD_POLL_MS = 5 * 60 * 1000;

const EMPTY_FEED: FeedStatus = { status: 'failed', fetchedAt: null, count: 0 };

function initialHazardFeeds(): Record<HazardFeedKey, FeedStatus> {
  return { fires: EMPTY_FEED, earthquakes: EMPTY_FEED, weather: EMPTY_FEED };
}

type SceneMode = '3D' | '2D' | 'Columbus';

const AU_POLL_MS = 5 * 60 * 1000;
/** A feed whose last successful fetch is older than this reads stale. */
const STALE_AFTER_MS = 30 * 60 * 1000;
const AUSTRALIA_VIEW = { lng: 133.77, lat: -25.27, height: 7_500_000 };

function levelOf(entity: AuEntity): AwsLevel {
  const level = entity.metadata.awsLevel;
  return level === 'advice' || level === 'watch_and_act' || level === 'emergency_warning'
    ? level
    : 'other';
}

function titleOf(entity: PanelEntity): string {
  return typeof entity.metadata.title === 'string' ? entity.metadata.title : entity.id;
}

/** One-line incident detail from parsed metadata, when the feed carries
 *  it — RFS status / fire type / size, SA CFS status, WA incident status.
 *  Shown in the click detail panel only; the hover tooltip stays compact. */
function detailLine(entity: AuEntity): string | null {
  const m = entity.metadata;
  const parts: string[] = [];
  const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  const status = str(m.status) ?? str(m.incidentStatus);
  if (status) parts.push(status);
  const fireType = str(m.fireType);
  if (fireType) parts.push(fireType);
  const size = str(m.sizeHa);
  if (size) parts.push(size);
  const agency = str(m.responsibleAgency);
  if (agency) parts.push(agency);
  const eventType = str(m.eventType);
  if (eventType) parts.push(eventType);
  const advice = str(m.advice);
  if (advice) parts.push(advice);
  const council = str(m.councilArea);
  if (council) parts.push(`${council} council`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Approximate Web-Mercator zoom from camera height (for the page's view state). */
function heightToZoom(heightM: number, latDeg: number, canvasHeightPx: number): number {
  const fovRad = (60 * Math.PI) / 180; // Cesium default frustum fov
  const groundHeightM = 2 * heightM * Math.tan(fovRad / 2);
  const mpp = groundHeightM / Math.max(canvasHeightPx, 1);
  const zoom = Math.log2((156543.03392 * Math.cos((latDeg * Math.PI) / 180)) / Math.max(mpp, 0.001));
  return Math.max(0, Math.min(19, zoom));
}

function heightForZoom(zoom: number): number {
  // Inverse of the zoom approximation at the equator, screen-height 800 px.
  const mpp = 156543.03392 / Math.pow(2, zoom);
  const groundHeightM = mpp * 800;
  return groundHeightM / (2 * Math.tan(((60 * Math.PI) / 180) / 2));
}

function feedAgeLabel(fetchedAt: string | null): string {
  if (!fetchedAt) return 'never';
  const ageMin = Math.max(0, Math.round((Date.now() - new Date(fetchedAt).getTime()) / 60000));
  if (ageMin < 1) return 'just now';
  if (ageMin === 1) return '1 min ago';
  return `${ageMin} min ago`;
}

function FeedRow({ name, status, fetchedAt, count }: {
  name: string;
  status: 'ok' | 'stale' | 'failed';
  fetchedAt: string | null;
  count: number;
}) {
  const ageStale = fetchedAt !== null && Date.now() - new Date(fetchedAt).getTime() > STALE_AFTER_MS;
  const dot =
    status === 'failed' ? '#E53935' : status === 'stale' || ageStale ? '#FFC107' : '#4CAF50';
  const label =
    status === 'failed' ? 'FAILED' : status === 'stale' || ageStale ? 'STALE' : 'LIVE';
  return (
    <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono leading-5">
      <span className="flex items-center gap-1.5 text-[var(--text-primary)]">
        <span className="inline-block h-2 w-2 rounded-full" style={{ background: dot }} />
        {name}
      </span>
      <span className="text-[var(--text-secondary)]">
        {label} · {count} · {feedAgeLabel(fetchedAt)}
      </span>
    </div>
  );
}

export default function HermesViewer({
  onReady,
  flyToLocation,
  onMouseCoords,
  onViewStateChange,
  onMapCenter,
  auLayerVisible = true,
  rainVisible = false,
  firesVisible = false,
  earthquakesVisible = true,
  weatherVisible = false,
  onEntityClick,
}: HermesViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<any>(null);
  const dataSourceRef = useRef<any>(null);
  const hazardDataSourceRef = useRef<Record<HazardFeedKey, any>>({ fires: null, earthquakes: null, weather: null });
  const rainLayerRef = useRef<any>(null);
  const entityByCesiumId = useRef<Map<string, AuEntity>>(new Map());
  const hazardByCesiumId = useRef<Map<string, HazardEntity>>(new Map());
  const onReadyRef = useRef(onReady);
  const onMouseCoordsRef = useRef(onMouseCoords);
  const onViewStateChangeRef = useRef(onViewStateChange);
  const onMapCenterRef = useRef(onMapCenter);
  const onEntityClickRef = useRef(onEntityClick);
  const readyFired = useRef(false);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [auData, setAuData] = useState<AuIncidentsResponse | null>(null);
  const [auError, setAuError] = useState<string | null>(null);
  const [hazardData, setHazardData] = useState<HazardData | null>(null);
  const [sceneMode, setSceneMode] = useState<SceneMode>('3D');
  const [selected, setSelected] = useState<PanelEntity | null>(null);
  const [hovered, setHovered] = useState<{ entity: PanelEntity; x: number; y: number } | null>(null);
  const hoveredIdRef = useRef<string | null>(null);
  // The AU panel is hidden by default — a compact toggle only. It opens
  // when the toggle is clicked, or when a marker is clicked (the detail
  // panel lives inside it).
  const [panelOpen, setPanelOpen] = useState(false);

  useEffect(() => { onReadyRef.current = onReady; }, [onReady]);
  useEffect(() => { onMouseCoordsRef.current = onMouseCoords; }, [onMouseCoords]);
  useEffect(() => { onViewStateChangeRef.current = onViewStateChange; }, [onViewStateChange]);
  useEffect(() => { onMapCenterRef.current = onMapCenter; }, [onMapCenter]);
  useEffect(() => { onEntityClickRef.current = onEntityClick; }, [onEntityClick]);

  const fetchAu = useCallback(async () => {
    try {
      const res = await fetch('/api/au-incidents', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as AuIncidentsResponse;
      setAuData(body);
      setAuError(null);
    } catch (e) {
      setAuError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  // ── HAZARD Tier 2 fetchers (Milestone 3) ─────────────────────────────
  // One dead feed never clears the panel: a failed fetch marks that feed
  // FAILED and keeps the last good entities, same resilience rule as the
  // AU feeds. FeedRow derives STALE from the fetch age (> 30 min).
  const setHazardFeed = useCallback(
    (key: HazardFeedKey, entities: HazardEntity[], feed: FeedStatus, firesSource?: string | null) => {
      setHazardData((prev) => {
        const base: HazardData = prev ?? { fires: [], earthquakes: [], weather: [], feeds: initialHazardFeeds(), firesSource: null };
        return {
          ...base,
          [key]: entities,
          feeds: { ...base.feeds, [key]: feed },
          firesSource: key === 'fires' ? (firesSource ?? base.firesSource) : base.firesSource,
        };
      });
    },
    [],
  );

  const markHazardFeedFailed = useCallback((key: HazardFeedKey, error: string) => {
    setHazardData((prev) => {
      const base: HazardData = prev ?? { fires: [], earthquakes: [], weather: [], feeds: initialHazardFeeds(), firesSource: null };
      return {
        ...base,
        feeds: { ...base.feeds, [key]: { status: 'failed', fetchedAt: new Date().toISOString(), count: base[key].length, error } },
      };
    });
  }, []);

  /** FIRMS via the inherited /api/fires route. VIIRS returning zero rows
   *  is normal (MODIS fallback); both sources empty is a failure. */
  const fetchFires = useCallback(async () => {
    try {
      const res = await fetch('/api/fires', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { entities, source } = normaliseFires(await res.json());
      if (entities.length === 0) throw new Error('no fire data from FIRMS or EONET');
      setHazardFeed('fires', entities, { status: 'ok', fetchedAt: new Date().toISOString(), count: entities.length }, source);
    } catch (e) {
      markHazardFeedFailed('fires', e instanceof Error ? e.message : String(e));
    }
  }, [setHazardFeed, markHazardFeedFailed]);

  const fetchEarthquakes = useCallback(async () => {
    try {
      const res = await fetch('/api/earthquakes', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const entities = normaliseEarthquakes(await res.json());
      setHazardFeed('earthquakes', entities, { status: 'ok', fetchedAt: new Date().toISOString(), count: entities.length });
    } catch (e) {
      markHazardFeedFailed('earthquakes', e instanceof Error ? e.message : String(e));
    }
  }, [setHazardFeed, markHazardFeedFailed]);

  /** EONET per-category, direct from the viewer (CORS *, verified
   *  9 Dec 2026). Volcanoes are NOT fetched here — they already surface
   *  as [VOLCANO] entries in the fires layer. */
  const fetchWeather = useCallback(async () => {
    try {
      const results = await Promise.allSettled(
        EONET_CATEGORIES.map(async (cat) => {
          const res = await fetch(`https://eonet.gsfc.nasa.gov/api/v3/events?status=open&category=${cat}&limit=100`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return (await res.json()) as { events?: EonetEvent[] };
        }),
      );
      const events: EonetEvent[] = [];
      let anyOk = false;
      for (const r of results) {
        if (r.status === 'fulfilled') {
          anyOk = true;
          events.push(...(r.value.events ?? []));
        }
      }
      if (!anyOk) throw new Error('EONET unreachable');
      const entities = normaliseEonet(events);
      setHazardFeed('weather', entities, { status: 'ok', fetchedAt: new Date().toISOString(), count: entities.length });
    } catch (e) {
      markHazardFeedFailed('weather', e instanceof Error ? e.message : String(e));
    }
  }, [setHazardFeed, markHazardFeedFailed]);

  const fetchHazard = useCallback(() => {
    void fetchFires();
    void fetchEarthquakes();
    void fetchWeather();
  }, [fetchFires, fetchEarthquakes, fetchWeather]);

  /** Look an entity up by its Cesium id across both layers. */
  const lookupEntity = (cesiumId: string | undefined): PanelEntity | undefined => {
    if (!cesiumId) return undefined;
    return entityByCesiumId.current.get(cesiumId) ?? hazardByCesiumId.current.get(cesiumId);
  };

  // ── Viewer lifecycle: load Cesium UMD, create the globe, wire events ──
  useEffect(() => {
    let cancelled = false;
    let viewer: any = null;
    let auTimer: ReturnType<typeof setInterval> | undefined;

    const init = async () => {
      try {
        const Cesium = window.Cesium;
        if (!Cesium) {
          const manifest = await fetch('/vendor/cesium/current.json', { cache: 'no-store' });
          if (!manifest.ok) throw new Error('Cesium assets not staged (missing /vendor/cesium/current.json — run npm run dev/build so the prepare script stages them)');
          const { version } = (await manifest.json()) as { version: string };
          const base = `/vendor/cesium/${version}/`;
          window.CESIUM_BASE_URL = base;
          await new Promise<void>((resolve, reject) => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = `${base}Widgets/widgets.css`;
            document.head.appendChild(link);
            const script = document.createElement('script');
            script.src = `${base}Cesium.js`;
            script.onload = () => resolve();
            script.onerror = () => reject(new Error(`failed to load ${base}Cesium.js`));
            document.head.appendChild(script);
          });
          if (cancelled) return;
          if (!window.Cesium) throw new Error('Cesium.js loaded but window.Cesium is missing');
        }
        const C = window.Cesium as CesiumStatic;
        // No Cesium ion in the critical path: never set an ion token, and
        // always use explicit imagery/terrain providers so the Viewer
        // never falls back to ion defaults.
        //
        // CesiumJS 1.107 REMOVED the Viewer's `imageryProvider` option
        // (deprecated in 1.104): the constructor silently ignores it — the
        // provider is constructed and discarded, the scene ends up with
        // zero imagery layers, no tiles are ever requested, and the globe
        // renders as a featureless blue disc. (Verified against the 1.148
        // source: `options.imageryProvider` is only read to decide
        // `baseLayer: false` for the widget; the layer itself is added
        // only from `options.baseLayer`.) So pass `baseLayer: false` to
        // suppress the ion default layer, then attach the explicit OSM
        // provider to imageryLayers below. `terrainProvider` IS still
        // honoured by the constructor, so it stays in the options.
        C.Ion.defaultAccessToken = undefined;
        const container = containerRef.current;
        if (!container || cancelled) return;

        viewer = new C.Viewer(container, {
          animation: false,
          timeline: false,
          baseLayerPicker: false,
          geocoder: false,
          homeButton: false,
          sceneModePicker: false,
          navigationHelpButton: false,
          fullscreenButton: false,
          // No built-in info box: the app shows its own detail panel on
          // click (see `selected` below), and the built-in box's sandboxed
          // iframe errors in the console. Markers carry no permanent label
          // either — hover (tooltip) or click (panel) is how an incident
          // reveals itself (viewer-wide rule, 5 Dec 2026).
          infoBox: false,
          selectionIndicator: true,
          shouldAnimate: false,
          baseLayer: false,
          terrainProvider: new C.EllipsoidTerrainProvider(),
        });
        viewerRef.current = viewer;
        // Debug/verification handle for the headless render-test harness
        // (~/workspace/hermes-render-test/): lets a check read the
        // datasources (entity counts, label presence, show flags) without
        // touching the app. Harmless in production.
        (window as unknown as { __hermesViewer?: unknown }).__hermesViewer = viewer;
        // OSM base imagery — attached explicitly (see the note above).
        viewer.imageryLayers.addImageryProvider(
          new C.UrlTemplateImageryProvider({
            url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            credit: '© OpenStreetMap contributors',
            maximumLevel: 19,
          }),
        );
        viewer.scene.globe.enableLighting = false;
        viewer.camera.setView({
          destination: C.Cartesian3.fromDegrees(AUSTRALIA_VIEW.lng, AUSTRALIA_VIEW.lat, AUSTRALIA_VIEW.height),
        });

        const ds = new C.CustomDataSource('au-incidents');
        viewer.dataSources.add(ds);
        dataSourceRef.current = ds;

        // HAZARD Tier 2: one datasource per layer so each toggles
        // independently (fires / earthquakes / weather). Apply the
        // initial visibility here: the toggle effects below run before
        // init completes, so a defaults-off layer would otherwise show.
        const initialVisibility: Record<HazardFeedKey, boolean> = {
          fires: firesVisible,
          earthquakes: earthquakesVisible,
          weather: weatherVisible,
        };
        for (const key of ['fires', 'earthquakes', 'weather'] as HazardFeedKey[]) {
          const hds = new C.CustomDataSource(`hazard-${key}`);
          hds.show = initialVisibility[key];
          viewer.dataSources.add(hds);
          hazardDataSourceRef.current[key] = hds;
        }

        // Click an incident: select it, open the AU panel (the detail
        // panel lives inside it), and hand the entity up to the page.
        // Clicking empty space clears the selection only.
        viewer.screenSpaceEventHandler.setInputAction((click: { position: any }) => {
          const picked = viewer.scene.pick(click.position);
          const cesiumId = picked?.id?.id as string | undefined;
          const entity = lookupEntity(cesiumId);
          if (entity) {
            setSelected(entity);
            setPanelOpen(true);
            onEntityClickRef.current?.(entity);
          } else {
            setSelected(null);
          }
        }, C.ScreenSpaceEventType.LEFT_CLICK);

        // Mouse coordinates + view state, for the page HUD (same contract
        // OsirisMap provided).
        viewer.scene.canvas.addEventListener('mousemove', (e: MouseEvent) => {
          const rect = viewer.scene.canvas.getBoundingClientRect();
          const pos = new C.Cartesian2(e.clientX - rect.left, e.clientY - rect.top);
          // Hover: pick the entity under the cursor for the tooltip.
          const picked = viewer.scene.pick(pos);
          const pickedId = picked?.id?.id as string | undefined;
          const pickedEntity = lookupEntity(pickedId);
          if (pickedEntity) {
            if (hoveredIdRef.current !== pickedId) {
              hoveredIdRef.current = pickedId ?? null;
              setHovered({
                entity: pickedEntity,
                x: e.clientX - rect.left,
                y: e.clientY - rect.top,
              });
            } else {
              // Same entity, new position — move the tooltip with the cursor.
              setHovered((h) => (h ? { ...h, x: e.clientX - rect.left, y: e.clientY - rect.top } : h));
            }
            viewer.scene.canvas.style.cursor = 'pointer';
          } else {
            if (hoveredIdRef.current !== null) {
              hoveredIdRef.current = null;
              setHovered(null);
            }
            viewer.scene.canvas.style.cursor = '';
          }
          const cartographic = viewer.camera.pickEllipsoid(pos, viewer.scene.globe.ellipsoid);
          if (!cartographic) return;
          onMouseCoordsRef.current?.({
            lat: (cartographic.latitude * 180) / Math.PI,
            lng: (cartographic.longitude * 180) / Math.PI,
          });
        });
        viewer.scene.canvas.addEventListener('mouseleave', () => {
          if (hoveredIdRef.current !== null) {
            hoveredIdRef.current = null;
            setHovered(null);
          }
          viewer.scene.canvas.style.cursor = '';
        });
        viewer.camera.moveEnd.addEventListener(() => {
          const cartographic = viewer.camera.positionCartographic;
          const lat = (cartographic.latitude * 180) / Math.PI;
          const lng = (cartographic.longitude * 180) / Math.PI;
          const height = cartographic.height;
          onViewStateChangeRef.current?.({
            zoom: heightToZoom(height, lat, viewer.scene.canvas.clientHeight || 800),
            latitude: lat,
          });
          onMapCenterRef.current?.({ lat, lng });
        });

        // First rendered frame = the map is ready (the splash waits on this).
        const removePostRender = viewer.scene.postRender.addEventListener(() => {
          if (readyFired.current) return;
          readyFired.current = true;
          removePostRender();
          onReadyRef.current?.();
        });

        void fetchAu();
        void fetchHazard();
        auTimer = setInterval(() => {
          void fetchAu();
          void fetchHazard();
        }, AU_POLL_MS);
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e));
      }
    };

    void init();
    return () => {
      cancelled = true;
      if (auTimer) clearInterval(auTimer);
      try {
        if (viewer) viewer.destroy();
      } catch { /* already destroyed */ }
      viewerRef.current = null;
      dataSourceRef.current = null;
      hazardDataSourceRef.current = { fires: null, earthquakes: null, weather: null };
      rainLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── AU incidents → Cesium entities, styled by AWS severity ──
  useEffect(() => {
    const viewer = viewerRef.current;
    const ds = dataSourceRef.current;
    if (!viewer || !ds || !auData) return;
    const C = window.Cesium as CesiumStatic;
    ds.entities.removeAll();
    // Fresh data rebuilds the entities — drop any hover pointing at the old set.
    hoveredIdRef.current = null;
    setHovered(null);
    entityByCesiumId.current.clear();
    for (const entity of auData.entities) {
      if (entity.lat === null || entity.lng === null) continue; // panel-listed only (SA CFS)
      const level = levelOf(entity);
      const title = titleOf(entity);
      // Markers only: a colour-coded point per AWS level, no permanent
      // label (labels occlude the map). Detail comes from hover (tooltip)
      // or click (detail panel below) — the viewer-wide rule.
      const cesiumEntity = ds.entities.add({
        id: entity.id,
        name: title,
        position: C.Cartesian3.fromDegrees(entity.lng, entity.lat),
        point: {
          pixelSize: 12,
          color: C.Color.fromCssColorString(entity.type === 'qld-traffic' ? trafficColor(entity) : AWS_COLOR[level]),
          outlineColor: C.Color.WHITE,
          outlineWidth: 1.5,
        },
      });
      entityByCesiumId.current.set(cesiumEntity.id as string, entity);
    }
  }, [auData]);

  // ── AU layer toggle ──
  useEffect(() => {
    const ds = dataSourceRef.current;
    if (!ds) return;
    ds.show = auLayerVisible;
  }, [auLayerVisible]);

  // ── HAZARD entities → Cesium entities, styled by native severity ──
  // Markers only: a colour-coded point per native severity, no permanent
  // label (viewer-wide rule, 5 Dec 2026). Detail comes from hover
  // (tooltip) or click (detail panel) — same as the AU layer.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !hazardData) return;
    const C = window.Cesium as CesiumStatic;
    hazardByCesiumId.current.clear();
    for (const key of ['fires', 'earthquakes', 'weather'] as HazardFeedKey[]) {
      const ds = hazardDataSourceRef.current[key];
      if (!ds) continue;
      ds.entities.removeAll();
      for (const entity of hazardData[key]) {
        const cesiumEntity = ds.entities.add({
          id: entity.id,
          name: String(entity.metadata.title ?? entity.id),
          position: C.Cartesian3.fromDegrees(entity.lng, entity.lat),
          point: {
            pixelSize: hazardSize(entity),
            color: C.Color.fromCssColorString(hazardColor(entity)),
            outlineColor: C.Color.WHITE,
            outlineWidth: 1,
          },
        });
        hazardByCesiumId.current.set(cesiumEntity.id as string, entity);
      }
    }
    // Fresh data rebuilds the entities — drop any hover pointing at the old set.
    hoveredIdRef.current = null;
    setHovered(null);
  }, [hazardData]);

  // ── HAZARD layer toggles ──
  useEffect(() => {
    const ds = hazardDataSourceRef.current.fires;
    if (ds) ds.show = firesVisible;
  }, [firesVisible]);

  useEffect(() => {
    const ds = hazardDataSourceRef.current.earthquakes;
    if (ds) ds.show = earthquakesVisible;
  }, [earthquakesVisible]);

  useEffect(() => {
    const ds = hazardDataSourceRef.current.weather;
    if (ds) ds.show = weatherVisible;
  }, [weatherVisible]);

  // ── RainViewer radar as an imagery layer (latest frame) ──
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const C = window.Cesium as CesiumStatic;
    if (!rainVisible) {
      if (rainLayerRef.current) {
        viewer.imageryLayers.remove(rainLayerRef.current);
        rainLayerRef.current = null;
      }
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/rain', { cache: 'no-store' });
        if (!res.ok) return;
        const body = (await res.json()) as { host: string; frames: { time: number; path: string }[] };
        const latest = body.frames?.[body.frames.length - 1];
        if (!latest || cancelled) return;
        if (rainLayerRef.current) viewer.imageryLayers.remove(rainLayerRef.current);
        rainLayerRef.current = viewer.imageryLayers.addImageryProvider(
          new C.UrlTemplateImageryProvider({
            url: `${body.host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`,
            tilingScheme: new C.WebMercatorTilingScheme(),
            alpha: 0.55,
            credit: 'RainViewer',
          }),
        );
      } catch { /* radar unavailable — the layer stays off */ }
    })();
    return () => { cancelled = true; };
  }, [rainVisible]);

  // ── Fly-to (search, OI, directions) ──
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || !flyToLocation) return;
    const C = window.Cesium as CesiumStatic;
    const height = flyToLocation.zoom !== undefined ? heightForZoom(flyToLocation.zoom) : 500_000;
    viewer.camera.flyTo({
      destination: C.Cartesian3.fromDegrees(flyToLocation.lng, flyToLocation.lat, height),
      duration: (flyToLocation.duration ?? 2000) / 1000,
    });
  }, [flyToLocation]);

  // ── Scene mode: 3D / 2D / Columbus ──
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const C = window.Cesium as CesiumStatic;
    if (sceneMode === '3D') viewer.scene.morphTo3D(1.5);
    else if (sceneMode === '2D') viewer.scene.morphTo2D(1.5);
    else viewer.scene.morphToColumbusView(1.5);
  }, [sceneMode]);

  const plotted = auData?.entities.filter((e) => e.lat !== null && e.lng !== null) ?? [];
  // BOM warnings are panel-listed by design (no coordinates in the CAP
  // feed) and number ~150 — sort them after the state warnings in the
  // unplotted list so they don't crowd out the plotted-missing items.
  const unplotted = (auData?.entities.filter((e) => e.lat === null || e.lng === null) ?? [])
    .slice()
    .sort((a, b) => (a.type === 'bom-cap' ? 1 : 0) - (b.type === 'bom-cap' ? 1 : 0));
  const feeds = auData?.feeds;
  const fireDanger = auData?.fireDanger ?? [];
  const hazardPlotted = hazardData
    ? hazardData.fires.length + hazardData.earthquakes.length + hazardData.weather.length
    : 0;
  const selectedDetail = selected
    ? isHazardEntity(selected)
      ? hazardDetailLine(selected)
      : detailLine(selected)
    : null;

  return (
    <div className="absolute inset-0">
      <div ref={containerRef} className="absolute inset-0" />
      {loadError && (
        <div className="absolute left-1/2 top-1/2 z-20 max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-red-500/50 bg-[rgba(20,8,8,0.92)] px-4 py-3 text-[12px] leading-relaxed text-red-200">
          <div className="font-mono font-bold tracking-widest">HERMES VIEWER FAILED TO LOAD</div>
          <div className="mt-1">{loadError}</div>
        </div>
      )}

      {/* Scene mode: 3D / 2D / Columbus — SED render order, visualisation layer.
          top-16, not top-3: the page status bar (z-200) covers the top-right
          corner and made these buttons unclickable. */}
      <div className="absolute right-3 top-16 z-10 flex gap-1 rounded-md border border-[var(--border-primary)] bg-[rgba(12,14,26,0.85)] p-1 backdrop-blur">
        {(['3D', '2D', 'Columbus'] as SceneMode[]).map((mode) => (
          <button
            key={mode}
            type="button"
            onClick={() => setSceneMode(mode)}
            aria-pressed={sceneMode === mode}
            className={`rounded px-2.5 py-1 font-mono text-[10px] tracking-[0.18em] ${
              sceneMode === mode ? 'bg-[var(--gold-primary)]/20 text-[var(--gold-light)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {mode === 'Columbus' ? '2.5D' : mode}
          </button>
        ))}
      </div>

      {/* AU Tier 1 layer panel: freshness per feed + unplotted warnings */}
      {/* AU panel: hidden by default — a compact toggle only. The full
          panel opens on toggle click or marker click. top-16, not top-3:
          the page status bar (z-200) covers the top of the viewport, and
          at top-3 the panel overlapped the OSIRIS header. left-16, not
          left-3: the 48 px left icon rail (z-50) covers the left edge of
          anything at left-3 and truncates the feed names. */}
      {!panelOpen ? (
        <button
          type="button"
          onClick={() => setPanelOpen(true)}
          className="absolute left-16 top-16 z-10 flex items-center gap-2 rounded-md border border-[var(--border-primary)] bg-[rgba(12,14,26,0.85)] px-2.5 py-1.5 font-mono text-[10px] tracking-[0.18em] text-[var(--gold-primary)] backdrop-blur hover:text-[var(--gold-light)]"
        >
          AU INCIDENTS
          <span className="text-[var(--text-secondary)]">
            {auData ? `${plotted.length} on globe` : auError ? 'FEED ERROR' : 'LOADING…'}
          </span>
        </button>
      ) : (
      <div className="absolute left-16 top-16 z-10 max-h-[calc(100vh-5rem)] w-[min(88vw,320px)] overflow-y-auto rounded-lg border border-[var(--border-primary)] bg-[rgba(12,14,26,0.88)] px-3 py-2 backdrop-blur">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] font-bold tracking-[0.2em] text-[var(--gold-primary)]">AU INCIDENTS — TIER 1</span>
          <span className="flex items-center gap-2">
            <span className="font-mono text-[10px] text-[var(--text-secondary)]">
              {auData ? `${plotted.length} on globe` : auError ? 'FEED ERROR' : 'LOADING…'}
            </span>
            <button
              type="button"
              onClick={() => setPanelOpen(false)}
              aria-label="Close AU incidents panel"
              className="rounded px-1 font-mono text-[12px] leading-none text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              ×
            </button>
          </span>
        </div>
        {selected && (
          <div className="mt-2 rounded border border-[var(--border-active)] bg-[rgba(255,255,255,0.04)] px-2 py-1.5 text-[10.5px] leading-snug">
            <div className="flex items-center gap-1.5 font-medium text-[var(--text-heading)]">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: dotColor(selected) }} />
              {titleOf(selected)}
            </div>
            <div className="mt-0.5 text-[var(--text-secondary)]">
              {subtitleLine(selected)}
            </div>
            {selectedDetail && (
              <div className="mt-0.5 text-[var(--text-secondary)]">{selectedDetail}</div>
            )}
            {typeof selected.metadata.url === 'string' && (
              <a href={selected.metadata.url as string} target="_blank" rel="noreferrer" className="text-[var(--gold-primary)] underline">
                Open source
              </a>
            )}
          </div>
        )}
        {feeds && (
          <div className="mt-1">
            <FeedRow name="NSW RFS" status={feeds.nsw_rfs.status} fetchedAt={feeds.nsw_rfs.fetchedAt} count={feeds.nsw_rfs.count} />
            <FeedRow name="VicEmergency" status={feeds.vic.status} fetchedAt={feeds.vic.fetchedAt} count={feeds.vic.count} />
            <FeedRow name="SA CFS" status={feeds.sa_cfs.status} fetchedAt={feeds.sa_cfs.fetchedAt} count={feeds.sa_cfs.count} />
            <FeedRow name="QLD dashboards" status={feeds.qld.status} fetchedAt={feeds.qld.fetchedAt} count={feeds.qld.count} />
            <FeedRow name="WA DFES" status={feeds.wa.status} fetchedAt={feeds.wa.fetchedAt} count={feeds.wa.count} />
            <FeedRow name="TasALERT" status={feeds.tas.status} fetchedAt={feeds.tas.fetchedAt} count={feeds.tas.count} />
            <FeedRow name="NSW SES" status={feeds.ses.status} fetchedAt={feeds.ses.fetchedAt} count={feeds.ses.count} />
            <FeedRow name="BOM warnings" status={feeds.bom.status} fetchedAt={feeds.bom.fetchedAt} count={feeds.bom.count} />
            <FeedRow name="NSW fire danger" status={feeds.nsw_fdr.status} fetchedAt={feeds.nsw_fdr.fetchedAt} count={feeds.nsw_fdr.count} />
            <FeedRow name="QLDTraffic closures" status={feeds.qld_traffic.status} fetchedAt={feeds.qld_traffic.fetchedAt} count={feeds.qld_traffic.count} />
            <div className="text-[9px] leading-4 text-[var(--text-secondary)]">{QLD_TRAFFIC_ATTRIBUTION}</div>
          </div>
        )}
        {fireDanger.length > 0 && (
          <div className="mt-2 border-t border-[var(--border-primary)] pt-1.5">
            <div className="font-mono text-[9px] tracking-[0.18em] text-[var(--text-secondary)]">FIRE DANGER — AFDRS (TODAY)</div>
            <div className="mt-1 max-h-44 overflow-y-auto pr-1">
              {(['NSW', 'VIC', 'QLD'] as const).map((state) => {
                const rows = fireDanger.filter((r) => r.state === state);
                if (rows.length === 0) return null;
                return (
                  <div key={state} className="mt-1">
                    <div className="font-mono text-[9px] tracking-[0.18em] text-[var(--text-secondary)]">{state}</div>
                    {rows.map((r) => (
                      <div key={`${r.state}-${r.district}`} className="flex items-center justify-between gap-2 text-[10.5px] leading-5">
                        <span className="truncate text-[var(--text-primary)]">{r.district}</span>
                        <span className="flex shrink-0 items-center gap-1.5 font-mono">
                          {r.fireBan === true && (
                            <span className="rounded bg-[#E53935] px-1 text-[9px] font-bold text-white">TFB</span>
                          )}
                          <span className="inline-block h-2 w-2 rounded-full" style={{ background: FDR_COLOR[r.rating.toUpperCase()] ?? '#9E9E9E' }} />
                          <span className="text-[var(--text-primary)]">{r.rating}</span>
                          {r.tomorrow && (
                            <span className="text-[var(--text-secondary)]">→ {r.tomorrow}</span>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
            <div className="mt-1 text-[9.5px] leading-snug text-[var(--text-secondary)]">
              Rating is today&apos;s AFDRS forecast; → is tomorrow. TFB = total fire ban in force. SA / WA / TAS / NT not covered — no public feed. (The NSW feed also carries the ACT district.)
            </div>
          </div>
        )}
        {auError && !auData && (
          <div className="mt-1 text-[10.5px] leading-snug text-red-300">Could not load incidents: {auError}</div>
        )}
        {hazardData && (
          <div className="mt-2 border-t border-[var(--border-primary)] pt-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[9px] tracking-[0.18em] text-[var(--text-secondary)]">HAZARD — GLOBAL (TIER 2)</span>
              <span className="font-mono text-[10px] text-[var(--text-secondary)]">{hazardPlotted} on globe</span>
            </div>
            <div className="mt-1">
              <FeedRow name="Active Fires — FIRMS" status={hazardData.feeds.fires.status} fetchedAt={hazardData.feeds.fires.fetchedAt} count={hazardData.feeds.fires.count} />
              <FeedRow name="Earthquakes — USGS" status={hazardData.feeds.earthquakes.status} fetchedAt={hazardData.feeds.earthquakes.fetchedAt} count={hazardData.feeds.earthquakes.count} />
              <FeedRow name="Severe Weather — EONET" status={hazardData.feeds.weather.status} fetchedAt={hazardData.feeds.weather.fetchedAt} count={hazardData.feeds.weather.count} />
            </div>
            <div className="mt-1 text-[9.5px] leading-snug text-[var(--text-secondary)]">
              Global Tier 2 feeds with native severity — not AWS levels. Fires coloured by confidence ({hazardData.firesSource ?? 'FIRMS'}); earthquakes by magnitude; storms by category. Volcanoes show in the fires layer only.
            </div>
          </div>
        )}
        {unplotted.length > 0 && (
          <div className="mt-2 border-t border-[var(--border-primary)] pt-1.5">
            <div className="font-mono text-[9px] tracking-[0.18em] text-[var(--text-secondary)]">WARNINGS WITHOUT A LOCATION (NO COORDINATES IN FEED)</div>
            {unplotted.slice(0, 6).map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => setSelected(e)}
                className="mt-1 flex w-full items-start gap-1.5 text-left text-[10.5px] leading-snug text-[var(--text-primary)] hover:text-[var(--gold-light)]"
              >
                <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: dotColor(e) }} />
                <span>{titleOf(e)}</span>
              </button>
            ))}
            {unplotted.length > 6 && (
              <div className="mt-1 text-[10px] text-[var(--text-secondary)]">+ {unplotted.length - 6} more</div>
            )}
          </div>
        )}
      </div>
      )}

      {/* Hover tooltip: the marker's detail, only while the cursor is on it. */}
      {hovered && (
        <div
          className="pointer-events-none absolute z-10 max-w-[300px] rounded-lg border border-[var(--border-primary)] bg-[rgba(12,14,26,0.94)] px-3 py-2 shadow-[0_8px_32px_rgba(0,0,0,0.6)]"
          style={{ left: Math.min(hovered.x + 14, (typeof window !== 'undefined' ? window.innerWidth : 1920) - 314), top: hovered.y + 16 }}
        >
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium leading-snug text-[var(--text-heading)]">
            <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: dotColor(hovered.entity) }} />
            {titleOf(hovered.entity)}
          </div>
          <div className="mt-0.5 text-[10.5px] leading-snug text-[var(--text-secondary)]">
            {subtitleLine(hovered.entity)}
          </div>
          <div className="mt-1 text-[8.5px] font-mono tracking-[0.18em] text-[var(--gold-primary)]">CLICK FOR DETAIL</div>
        </div>
      )}
    </div>
  );
}
