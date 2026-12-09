// HERMES milestone 3 — global HAZARD layers (Tier 2): NASA FIRMS active
// fires, USGS earthquakes M2.5+, NASA EONET severe weather.
//
// Native severity only — these are global feeds, never AWS levels.
// Entity shape follows the SED unified Entity model:
//   id, type, lat, lng, source, metadata, lastUpdated
// lat/lng are non-null: all three feeds carry coordinates; anything
// without coordinates is dropped, not panel-listed.
//
// Sources (all public, no key), verified live 9 Dec 2026:
//   FIRMS   https://firms.modaps.eosdis.nasa.gov/data/active_fire/
//             suomi-npp-viirs-c2/csv/SUOMI_VIIRS_C2_Global_24h.csv
//             modis-c6.1/csv/MODIS_C6_1_Global_24h.csv
//           Public CSV downloads via the inherited /api/fires route
//           (not the keyed FIRMS API). The route tries VIIRS first,
//           then MODIS; VIIRS returned header-only (0 rows) on three
//           checks 9 Dec — a transient NRT gap, MODIS carries the layer.
//           The route also appends EONET volcanoes as [VOLCANO] entries.
//   USGS    https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/
//             2.5_day.geojson — via the inherited /api/earthquakes route.
//   EONET   https://eonet.gsfc.nasa.gov/api/v3/events?status=open&
//             category=severeStorms,seaLakeIce&limit=100
//           Fetched per-category from the viewer (CORS: Access-Control-
//           Allow-Origin: *, verified 9 Dec 2026). The inherited
//           /api/weather route's unfiltered limit=100 is ~95% wildfires,
//           so it yields only ~5 weather events; per-category fetches
//           are the fix. Volcanoes stay fires-only (they already surface
//           as [VOLCANO] entries in the fires layer) to avoid duplication.
//           NWS (US-only) and GDACS are out of this milestone's scope.

export type HazardKind = 'fire' | 'earthquake' | 'weather';

/** Native severity word: low / medium / high. Never an AWS level. */
export type HazardSeverity = 'low' | 'medium' | 'high';

export interface HazardEntity {
  id: string;
  kind: HazardKind;
  lat: number;
  lng: number;
  source: string;
  metadata: Record<string, unknown>;
  lastUpdated: string | null;
}

/** Native severity colours (shared with the inherited /api/weather route's
 *  EONET mapping: severeStorms high, seaLakeIce medium, other low). */
export const HAZARD_COLOR: Record<HazardSeverity, string> = {
  low: '#2E86FF',
  medium: '#FFC107',
  high: '#E53935',
};

export const HAZARD_LABEL: Record<HazardSeverity, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

/** Fire confidence colours. */
export const FIRE_COLOR: Record<'high' | 'nominal' | 'low' | 'unknown', string> = {
  high: '#FF6D00',
  nominal: '#FFC107',
  low: '#9E9E9E',
  unknown: '#9E9E9E',
};

/** Earthquake magnitude colours. */
export function quakeColor(mag: number | null): string {
  if (mag === null || !Number.isFinite(mag)) return '#9E9E9E';
  if (mag >= 5) return '#E53935';
  if (mag >= 4) return '#FFC107';
  return '#2E86FF';
}

/** Earthquake marker size, scaled by magnitude. */
export function quakeSize(mag: number | null): number {
  if (mag === null || !Number.isFinite(mag)) return 10;
  return Math.min(24, 8 + mag * 2);
}

export type FireConfidence = 'high' | 'nominal' | 'low' | 'unknown';

/** Normalise a FIRMS confidence value. VIIRS gives the words
 *  high / nominal / low; MODIS gives a number 0–100 as a string.
 *  Never guesses: anything else is 'unknown'. */
export function fireConfidence(raw: unknown): FireConfidence {
  if (typeof raw === 'string') {
    const t = raw.trim().toLowerCase();
    if (t === 'high' || t === 'nominal' || t === 'low') return t;
    const n = Number(t);
    if (Number.isFinite(n)) {
      if (n >= 80) return 'high';
      if (n >= 30) return 'nominal';
      return 'low';
    }
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw >= 80) return 'high';
    if (raw >= 30) return 'nominal';
    return 'low';
  }
  return 'unknown';
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const str = (v: unknown): string | null =>
  typeof v === 'string' && v ? v : null;

function acqIso(date: string | null, time: string | null): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const t = time && /^\d{4}$/.test(time) ? `${time.slice(0, 2)}:${time.slice(2)}:00Z` : '00:00:00Z';
  const d = new Date(`${date}T${t}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ── Fires (/api/fires) ───────────────────────────────────────────────────
// Response: { fires: [{ lat, lng, brightness, confidence, date, time,
// frp, type ('fire' | 'volcano'), satellite, instrument, daynight,
// title? }], total, source, timestamp }. The route samples to ~2,000
// points. Volcano entries carry a [VOLCANO] title from EONET.
export interface FiresRouteResponse {
  fires?: unknown[];
  total?: number;
  source?: string;
  timestamp?: string;
  error?: string;
}

export function normaliseFires(body: FiresRouteResponse): { entities: HazardEntity[]; source: string | null } {
  const rows = Array.isArray(body.fires) ? body.fires : [];
  const source = typeof body.source === 'string' && body.source ? body.source : null;
  const out: HazardEntity[] = [];
  for (const raw of rows) {
    const f = raw as Record<string, unknown>;
    const lat = num(f.lat);
    const lng = num(f.lng);
    if (lat === null || lng === null) continue;
    const isVolcano = f.type === 'volcano';
    const confidence = fireConfidence(f.confidence);
    const date = str(f.date);
    const time = str(f.time);
    const title = isVolcano
      ? (str(f.title) ?? 'Volcano')
      : `Active fire · ${confidence} confidence`;
    out.push({
      id: `fire:${lat.toFixed(3)}:${lng.toFixed(3)}:${date ?? ''}:${time ?? ''}:${isVolcano ? 'volcano' : ''}`,
      kind: 'fire',
      lat,
      lng,
      source: isVolcano ? 'NASA EONET' : 'NASA FIRMS',
      metadata: {
        title,
        isVolcano,
        confidence,
        confidenceRaw: f.confidence ?? null,
        brightness: num(f.brightness),
        frp: num(f.frp),
        satellite: str(f.satellite),
        instrument: str(f.instrument),
        daynight: str(f.daynight),
        acqDate: date,
        acqTime: time,
        firmsSource: source,
        url: isVolcano ? 'https://eonet.gsfc.nasa.gov/' : 'https://firms.modaps.eosdis.nasa.gov/',
      },
      lastUpdated: acqIso(date, time) ?? (typeof body.timestamp === 'string' ? body.timestamp : null),
    });
  }
  return { entities: out, source };
}

/** Marker colour for a fire entity (confidence-based). */
export function fireColor(entity: HazardEntity): string {
  const c = entity.metadata.confidence;
  if (c === 'high' || c === 'nominal' || c === 'low') return FIRE_COLOR[c];
  return FIRE_COLOR.unknown;
}

// ── Earthquakes (/api/earthquakes) ───────────────────────────────────────
// Response: { earthquakes: [{ id, lat, lng, depth, magnitude, place,
// time (epoch ms), url, tsunami, type, felt, alert }], total, timestamp }.
export interface EarthquakesRouteResponse {
  earthquakes?: unknown[];
  total?: number;
  timestamp?: string;
  error?: string;
}

export function normaliseEarthquakes(body: EarthquakesRouteResponse): HazardEntity[] {
  const rows = Array.isArray(body.earthquakes) ? body.earthquakes : [];
  const out: HazardEntity[] = [];
  for (const raw of rows) {
    const q = raw as Record<string, unknown>;
    const lat = num(q.lat);
    const lng = num(q.lng);
    if (lat === null || lng === null) continue;
    const mag = num(q.magnitude);
    const time = typeof q.time === 'number' ? new Date(q.time) : null;
    const place = str(q.place);
    out.push({
      id: `eq:${String(q.id ?? `${lat}:${lng}:${q.time ?? ''}`)}`,
      kind: 'earthquake',
      lat,
      lng,
      source: 'USGS',
      metadata: {
        title: place ?? (mag !== null ? `M${mag} earthquake` : 'Earthquake'),
        magnitude: mag,
        depthKm: num(q.depth),
        place,
        tsunami: typeof q.tsunami === 'number' ? q.tsunami : null,
        felt: num(q.felt),
        alert: str(q.alert),
        type: str(q.type),
        url: str(q.url),
      },
      lastUpdated: time && !Number.isNaN(time.getTime()) ? time.toISOString() : null,
    });
  }
  return out;
}

// ── Severe weather (NASA EONET, per-category) ────────────────────────────
// EONET v3: GET https://eonet.gsfc.nasa.gov/api/v3/events?status=open&
// category=<id>&limit=100 — public, no key, CORS * (verified 9 Dec 2026).
// Categories fetched: severeStorms, seaLakeIce. Volcanoes are NOT fetched
// here — they already surface as [VOLCANO] entries in the fires layer.
// Wildfires and earthquakes are skipped (FIRMS / USGS cover them).
// Severity mirrors the inherited /api/weather route: severeStorms high,
// seaLakeIce medium, anything else low.
export interface EonetEvent {
  id?: string;
  title?: string;
  categories?: { id?: string; title?: string }[];
  geometry?: { type?: string; coordinates?: number[]; date?: string }[];
  sources?: { url?: string }[];
  link?: string;
}

export const EONET_CATEGORIES = ['severeStorms', 'seaLakeIce'] as const;

export function eonetSeverity(categoryId: string | null): HazardSeverity {
  if (categoryId === 'severeStorms') return 'high';
  if (categoryId === 'seaLakeIce') return 'medium';
  return 'low';
}

export function normaliseEonet(events: EonetEvent[]): HazardEntity[] {
  const out: HazardEntity[] = [];
  for (const e of events) {
    const categoryId = e.categories?.[0]?.id ?? null;
    if (categoryId === 'wildfires' || categoryId === 'earthquakes' || categoryId === 'volcanoes') continue;
    const geom = Array.isArray(e.geometry) && e.geometry.length > 0
      ? e.geometry[e.geometry.length - 1]
      : null;
    if (!geom || geom.type !== 'Point' || !Array.isArray(geom.coordinates) || geom.coordinates.length < 2) continue;
    const lng = geom.coordinates[0];
    const lat = geom.coordinates[1];
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const severity = eonetSeverity(categoryId);
    out.push({
      id: `eonet:${String(e.id ?? e.title ?? `${lat}:${lng}`)}`,
      kind: 'weather',
      lat,
      lng,
      source: 'NASA EONET',
      metadata: {
        title: e.title ?? 'EONET event',
        category: categoryId,
        categoryTitle: e.categories?.[0]?.title ?? null,
        severity,
        date: typeof geom.date === 'string' ? geom.date : null,
        sourceUrl: e.sources?.[0]?.url ?? null,
        url: typeof e.link === 'string' ? e.link : 'https://eonet.gsfc.nasa.gov/',
      },
      lastUpdated: typeof geom.date === 'string' ? geom.date : null,
    });
  }
  return out;
}

/** Marker colour for a hazard entity (native severity). */
export function hazardColor(entity: HazardEntity): string {
  if (entity.kind === 'fire') return fireColor(entity);
  if (entity.kind === 'earthquake') return quakeColor(num(entity.metadata.magnitude));
  const sev = entity.metadata.severity;
  if (sev === 'high' || sev === 'medium' || sev === 'low') return HAZARD_COLOR[sev];
  return '#9E9E9E';
}

/** Marker size for a hazard entity (earthquakes scale with magnitude). */
export function hazardSize(entity: HazardEntity): number {
  if (entity.kind === 'earthquake') return quakeSize(num(entity.metadata.magnitude));
  return entity.kind === 'fire' ? 10 : 12;
}

/** Extra detail line for the click panel (beyond the severity subtitle). */
export function hazardDetailLine(entity: HazardEntity): string | null {
  const m = entity.metadata;
  if (entity.kind === 'fire') {
    const parts: string[] = [];
    if (typeof m.brightness === 'number') parts.push(`brightness ${m.brightness}`);
    if (typeof m.firmsSource === 'string' && m.firmsSource) parts.push(m.firmsSource);
    if (typeof m.acqDate === 'string' && m.acqDate) {
      parts.push(m.acqDate + (typeof m.acqTime === 'string' && m.acqTime ? ` ${m.acqTime}` : ''));
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  if (entity.kind === 'earthquake') {
    const parts: string[] = [];
    if (typeof m.felt === 'number') parts.push(`${m.felt} felt reports`);
    if (typeof m.type === 'string' && m.type) parts.push(m.type);
    return parts.length > 0 ? parts.join(' · ') : null;
  }
  return typeof m.sourceUrl === 'string' ? m.sourceUrl : null;
}

/** One-line native-severity detail for the click panel / tooltip. */
export function hazardSeverityLine(entity: HazardEntity): string {
  const m = entity.metadata;
  if (entity.kind === 'fire') {
    const parts: string[] = [];
    if (typeof m.frp === 'number') parts.push(`FRP ${m.frp}`);
    if (typeof m.satellite === 'string' && m.satellite) parts.push(m.satellite);
    if (typeof m.confidence === 'string') parts.push(`confidence ${m.confidence}`);
    if (typeof m.daynight === 'string' && m.daynight) parts.push(m.daynight === 'D' ? 'day' : 'night');
    return parts.length > 0 ? parts.join(' · ') : 'Active fire';
  }
  if (entity.kind === 'earthquake') {
    const parts: string[] = [];
    if (typeof m.magnitude === 'number') parts.push(`M${m.magnitude}`);
    if (typeof m.depthKm === 'number') parts.push(`${m.depthKm} km deep`);
    if (typeof m.alert === 'string' && m.alert) parts.push(`USGS alert: ${m.alert}`);
    if (m.tsunami === 1) parts.push('tsunami possible');
    return parts.length > 0 ? parts.join(' · ') : 'Earthquake';
  }
  const sev = typeof m.severity === 'string' ? m.severity : 'low';
  const cat = typeof m.categoryTitle === 'string' && m.categoryTitle ? m.categoryTitle : 'Severe weather';
  return `${cat} · ${HAZARD_LABEL[sev as HazardSeverity] ?? sev}`;
}
