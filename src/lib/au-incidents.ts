// HERMES milestone 1 — Australian Tier 1 incident feeds: types, AWS
// severity mapping and per-feed normalisers.
//
// Sources (all public, no key), reused from the OSIRIS incident watch hook
// (~/hooks/scripts/osiris-incident-watch.sh):
//   NSW RFS      https://www.rfs.nsw.gov.au/feeds/majorIncidents.json
//   VicEmergency https://emergency.vic.gov.au/public/osom-geojson.json (gzip, UA required)
//   SA CFS       https://data.eso.sa.gov.au/feeds/prod/cap-au.xml (CAP-AU Atom)
//   QLD (QIT Plus dashboards, Toowoomba + 8 councils)
//                https://disaster.tr.qld.gov.au/dashboard/imsBulletin?t=1 (+ bom,
//                fireDetailed, fireDangerRating)
//
// Entity shape follows the SED unified Entity model:
//   id, type, lat, lng, altitude?, source, metadata, lastUpdated
// with lat/lng nullable: the SA CFS CAP feed carries no coordinates
// (place-name matched), so SA entities are panel-listed, not plotted.

export type AwsLevel = 'advice' | 'watch_and_act' | 'emergency_warning' | 'other';

export const AWS_LABEL: Record<AwsLevel, string> = {
  advice: 'Advice',
  watch_and_act: 'Watch and Act',
  emergency_warning: 'Emergency Warning',
  other: 'Other / unclassified',
};

// Australian Warning System standard colours.
export const AWS_COLOR: Record<AwsLevel, string> = {
  advice: '#2E86FF',
  watch_and_act: '#FFC107',
  emergency_warning: '#E53935',
  other: '#9E9E9E',
};

export interface AuEntity {
  id: string;
  type: 'nsw-rfs' | 'vic-emergency' | 'sa-cfs' | 'qld-bulletin' | 'qfd-warning' | 'bom-warning';
  lat: number | null;
  lng: number | null;
  altitude?: number;
  source: string;
  metadata: Record<string, unknown>;
  lastUpdated: string | null;
}

export interface FeedStatus {
  status: 'ok' | 'stale' | 'failed';
  fetchedAt: string | null;
  count: number;
  error?: string;
  /** True when the response is served from the server-side cache. */
  servedFromCache?: boolean;
}

export interface AuIncidentsResponse {
  generatedAt: string;
  entities: AuEntity[];
  feeds: Record<'nsw_rfs' | 'vic' | 'sa_cfs' | 'qld', FeedStatus>;
  /** QLD fire danger ratings (district/day/rating), not incidents. */
  fireDanger: { district: string; day: string; rating: string }[];
}

/** Map free text onto an AWS level by substring. Returns 'other' when
 *  nothing matches — never guesses a level. */
export function levelFromText(text: string | null | undefined): AwsLevel {
  // '&' normalises to 'and': VicEmergency writes "Watch & Act".
  const t = (text ?? '').toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ');
  if (t.includes('emergency warning')) return 'emergency_warning';
  if (t.includes('watch and act')) return 'watch_and_act';
  if (t.includes('advice')) return 'advice';
  return 'other';
}

function firstPoint(geometry: unknown): { lat: number; lng: number } | null {
  if (!geometry || typeof geometry !== 'object') return null;
  const g = geometry as { type?: string; coordinates?: unknown; geometries?: unknown[] };
  if (g.type === 'Point' && Array.isArray(g.coordinates) && g.coordinates.length >= 2) {
    const [lng, lat] = g.coordinates as number[];
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  }
  if (Array.isArray(g.geometries)) {
    for (const sub of g.geometries) {
      const p = firstPoint(sub);
      if (p) return p;
    }
  }
  // Polygon / MultiPolygon / LineString: take the first coordinate pair.
  const coords = g.coordinates as unknown;
  const walk = (c: unknown): [number, number] | null => {
    if (Array.isArray(c) && c.length >= 2 && typeof c[0] === 'number' && typeof c[1] === 'number') {
      return [c[0], c[1]];
    }
    if (Array.isArray(c)) {
      for (const sub of c) {
        const hit = walk(sub);
        if (hit) return hit;
      }
    }
    return null;
  };
  const hit = walk(coords);
  if (!hit) return null;
  const [lng, lat] = hit;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

function iso(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ── NSW RFS ────────────────────────────────────────────────────────────────
// majorIncidents.json is GeoJSON. properties: title, category, guid,
// pubDate, link. category carries the AWS level ("Emergency Warning" /
// "Watch and Act" / "Advice" / ...).
export function normaliseRfs(doc: unknown): AuEntity[] {
  const features = (doc as { features?: unknown[] } | null)?.features ?? [];
  const out: AuEntity[] = [];
  for (const f of features) {
    const feat = f as { properties?: Record<string, unknown>; geometry?: unknown };
    const p = feat.properties ?? {};
    const pt = firstPoint(feat.geometry);
    const title = String(p.title ?? 'NSW RFS incident');
    const category = typeof p.category === 'string' ? p.category : null;
    out.push({
      id: `rfs:${String(p.guid ?? title)}`,
      type: 'nsw-rfs',
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
      source: 'NSW RFS',
      metadata: {
        title,
        category,
        awsLevel: levelFromText(category ?? title),
        url: typeof p.link === 'string' ? p.link : 'https://www.rfs.nsw.gov.au/fire-information/major-fire-updates',
      },
      lastUpdated: iso(p.pubDate),
    });
  }
  return out;
}

// ── VicEmergency ───────────────────────────────────────────────────────────
// osom-geojson.json is GeoJSON. properties: sourceId, feedType
// (warning | incident | burn-area), category1, category2, status, location,
// updated, created. burn-area features are polygons of burnt ground, not
// live incidents — skipped, as the watch hook does.
//
// AWS LEVEL — CALIBRATED 5 Dec 2026 against the live payload: warning
// features carry the AWS level in `sourceTitle` (also `name`): "Advice" /
// "Watch & Act" / "Emergency Warning". `category1` mirrors it for
// warnings. `cap.severity` ("Minor"/"Moderate") and `status` are the flood
// severity, NOT an AWS level, and are never used here. Non-warning
// features (incidents) carry no AWS level and stay 'other'; a warning with
// no level is never silently promoted to Watch and Act.
const VIC_LEVEL_FIELDS = ['sourceTitle', 'name', 'category1'] as const;

export function normaliseVic(doc: unknown): AuEntity[] {
  const features = (doc as { features?: unknown[] } | null)?.features ?? [];
  const out: AuEntity[] = [];
  for (const f of features) {
    const feat = f as { properties?: Record<string, unknown>; geometry?: unknown };
    const p = feat.properties ?? {};
    if (p.feedType === 'burn-area') continue;
    const pt = firstPoint(feat.geometry);
    if (!pt) continue;
    const feedType = typeof p.feedType === 'string' ? p.feedType : 'incident';
    const location = typeof p.location === 'string' ? p.location : '';
    const rawCandidates: Record<string, unknown> = {};
    for (const field of VIC_LEVEL_FIELDS) {
      if (p[field] !== undefined) rawCandidates[field] = p[field];
    }
    // Only warnings carry an AWS level; incidents stay 'other'.
    let level: AwsLevel = 'other';
    if (feedType === 'warning') {
      for (const field of VIC_LEVEL_FIELDS) {
        const v = levelFromText(typeof p[field] === 'string' ? (p[field] as string) : null);
        if (v !== 'other') { level = v; break; }
      }
      if (level === 'other') {
        level = levelFromText(`${p.category1 ?? ''} ${p.category2 ?? ''} ${location}`);
      }
    }
    const title = `VicEmergency ${feedType} ${String(p.category1 ?? '')}/${String(p.category2 ?? '')}: ${location}`.trim();
    out.push({
      id: `vic:${String(p.sourceId ?? `${location}|${p.updated ?? ''}`)}`,
      type: 'vic-emergency',
      lat: pt.lat,
      lng: pt.lng,
      source: 'VicEmergency',
      metadata: {
        title,
        feedType,
        category1: p.category1 ?? null,
        category2: p.category2 ?? null,
        status: p.status ?? null,
        sourceTitle: typeof p.sourceTitle === 'string' ? p.sourceTitle : null,
        location,
        awsLevel: level,
        rawLevelCandidates: rawCandidates,
        url: 'https://emergency.vic.gov.au/respond/',
      },
      lastUpdated: iso(p.updated ?? p.created),
    });
  }
  return out;
}

// ── SA CFS (CAP-AU Atom) ───────────────────────────────────────────────────
// Entries carry title / id / updated and CAP fields (cap:severity,
// cap:urgency, cap:certainty, cap:event). CAP severity is NOT an AWS level
// and is never mapped to one — the AWS level comes from the title text
// ("Emergency Warning - ...", "Watch and Act - ...", "Advice - ...").
// The feed carries NO coordinates, so entities are panel-listed only.
export interface CfsEntry {
  title?: string;
  id?: string;
  updated?: string;
  link?: string;
  severity?: string;
  urgency?: string;
  certainty?: string;
  event?: string;
}

export function normaliseCfs(entries: CfsEntry[]): AuEntity[] {
  return entries.map((e) => {
    const title = e.title ?? 'SA CFS warning';
    return {
      id: `cfs:${String(e.id ?? title)}`,
      type: 'sa-cfs',
      lat: null,
      lng: null,
      source: 'SA CFS',
      metadata: {
        title: `SA CFS: ${title}`,
        awsLevel: levelFromText(title),
        capSeverity: e.severity ?? null,
        capUrgency: e.urgency ?? null,
        capCertainty: e.certainty ?? null,
        capEvent: e.event ?? null,
        url: 'https://www.cfs.sa.gov.au/warnings-restrictions/warnings/',
      },
      lastUpdated: iso(e.updated),
    };
  });
}

// ── Queensland (QIT Plus dashboards) ──────────────────────────────────────
// imsBulletin: GeoJSON features, properties title / published / date / id.
// Geometry is present on some councils' bulletins and absent on others —
// extract a point when present, otherwise panel-list. Bulletins are council
// news, not AWS warnings: coded 'other'.
// fireDetailed: double-encoded JSON string; features with WarningTitle /
// WarningLevel / WarningDateTime / LastUpdated / UniqueID. WarningLevel
// carries the AWS level directly.
// bom: { item: [{ title, locations, pubDate, link }] } — BOM warnings for the
// council area; AWS level from the title text where present, else 'other'.
export function normaliseQldBulletins(doc: unknown, domain: string): AuEntity[] {
  const features = (doc as { features?: unknown[] } | null)?.features ?? [];
  const out: AuEntity[] = [];
  for (const f of features) {
    const feat = f as { properties?: Record<string, unknown>; geometry?: unknown; id?: unknown };
    const p = feat.properties ?? {};
    const pt = firstPoint(feat.geometry);
    const title = String(p.title ?? 'Council bulletin');
    out.push({
      id: `qld-bulletin:${domain}:${String(feat.id ?? p.id ?? title)}`,
      type: 'qld-bulletin',
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
      source: `QLD ${domain}`,
      metadata: {
        title: `${domain}: ${title}`,
        awsLevel: 'other' as AwsLevel,
        url: `https://${domain}/`,
      },
      lastUpdated: iso(p.published ?? p.date),
    });
  }
  return out;
}

export function normaliseQfd(doc: unknown): AuEntity[] {
  const features = (doc as { features?: unknown[] } | null)?.features ?? [];
  const out: AuEntity[] = [];
  for (const f of features) {
    const feat = f as { properties?: Record<string, unknown>; geometry?: unknown };
    const p = feat.properties ?? {};
    const pt = firstPoint(feat.geometry);
    const title = String(p.WarningTitle ?? 'QFD bushfire warning');
    const levelText = typeof p.WarningLevel === 'string' ? p.WarningLevel : null;
    out.push({
      id: `qfd:${String(p.UniqueID ?? title)}`,
      type: 'qfd-warning',
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
      source: 'Queensland Fire Department',
      metadata: {
        title: `${title} (level: ${levelText ?? 'unknown'})`,
        awsLevel: levelFromText(levelText ?? title),
        warningLevel: levelText,
        url: 'https://www.qfes.qld.gov.au/',
      },
      lastUpdated: iso(p.WarningDateTime ?? p.LastUpdated),
    });
  }
  return out;
}

export function normaliseQldBom(doc: unknown): AuEntity[] {
  const items = (doc as { item?: unknown[] } | null)?.item ?? [];
  return items.map((raw) => {
    const item = raw as Record<string, unknown>;
    const title = String(item.title ?? 'BOM warning');
    return {
      id: `bom:${String(item.link ?? title)}`,
      type: 'bom-warning',
      lat: null,
      lng: null,
      source: 'Bureau of Meteorology',
      metadata: {
        title,
        locations: typeof item.locations === 'string' ? item.locations : null,
        awsLevel: levelFromText(title),
        url: typeof item.link === 'string' ? item.link : 'http://www.bom.gov.au/',
      },
      lastUpdated: iso(item.pubDate),
    };
  });
}

export function normaliseFireDanger(doc: unknown): { district: string; day: string; rating: string }[] {
  const rows = (doc as { Data?: unknown[] } | null)?.Data ?? [];
  return rows
    .map((r) => {
      const row = r as Record<string, unknown>;
      return {
        district: String(row.District_Name ?? ''),
        day: String(row.Day ?? ''),
        rating: String(row.FDR ?? ''),
      };
    })
    .filter((r) => r.district && r.rating);
}
