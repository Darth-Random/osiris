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
//   WA DFES      https://api.emergency.wa.gov.au/v1/warnings
//                https://api.emergency.wa.gov.au/v1/incidents
//   TasALERT     https://alert.tas.gov.au/data/data.geojson
//   NSW SES      https://hazardwatch.gov.au/app-api/alerts
//
// Entity shape follows the SED unified Entity model:
//   id, type, lat, lng, altitude?, source, metadata, lastUpdated
// with lat/lng nullable: a feed that carries no coordinates for an
// entry leaves it panel-listed, not plotted. (The SA CFS CAP feed was
// thought to carry no coordinates; it does — a <circle> point on every
// entry — so SA is plotted since the 5 Dec 2026 expansion.)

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
  type: 'nsw-rfs' | 'vic-emergency' | 'sa-cfs' | 'qld-bulletin' | 'qfd-warning' | 'bom-warning' | 'wa-dfes' | 'tas-alert' | 'nsw-ses';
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
  feeds: Record<'nsw_rfs' | 'vic' | 'sa_cfs' | 'qld' | 'wa' | 'tas' | 'ses', FeedStatus>;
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
  // FeatureCollection (e.g. WA DFES geo-source): scan each feature's geometry.
  if (Array.isArray((g as { features?: unknown[] }).features)) {
    for (const feat of (g as { features: { geometry?: unknown }[] }).features) {
      const p = firstPoint(feat.geometry);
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
//
// The `description` HTML holds structured "LABEL: value" lines separated
// by <br /> — ALERT LEVEL, LOCATION, COUNCIL AREA, STATUS, TYPE, FIRE,
// SIZE, RESPONSIBLE AGENCY, UPDATED. Parsed into metadata below; anything
// missing stays absent, never guessed.
function parseRfsDescription(desc: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of desc.split(/<br\s*\/?>/gi)) {
    const text = part.replace(/<[^>]*>/g, '').trim();
    const m = text.match(/^([A-Z][A-Z ]+):\s*(.+)$/);
    if (m) out[m[1].trim().toLowerCase().replace(/ /g, '_')] = m[2].trim();
  }
  return out;
}

export function normaliseRfs(doc: unknown): AuEntity[] {
  const features = (doc as { features?: unknown[] } | null)?.features ?? [];
  const out: AuEntity[] = [];
  for (const f of features) {
    const feat = f as { properties?: Record<string, unknown>; geometry?: unknown };
    const p = feat.properties ?? {};
    const pt = firstPoint(feat.geometry);
    const title = String(p.title ?? 'NSW RFS incident');
    const category = typeof p.category === 'string' ? p.category : null;
    const detail = parseRfsDescription(typeof p.description === 'string' ? p.description : '');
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
        status: detail.status ?? null,
        fireType: detail.type ?? null,
        sizeHa: detail.size ?? null,
        responsibleAgency: detail.responsible_agency ?? null,
        councilArea: detail.council_area ?? null,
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
// CORRECTION (5 Dec 2026): the feed DOES carry coordinates — every entry
// has <area><circle>lat,lng 0.0</circle></area> — so SA entities are
// plotted, not panel-listed. Radius is 0.0 everywhere: treat as a point,
// never draw a circle. The <parameter> Status (Going/Controlled/Safe) is
// kept in metadata; WarningLevel ("Incident") is not an AWS level.
export interface CfsEntry {
  title?: string;
  id?: string;
  updated?: string;
  link?: string;
  severity?: string;
  urgency?: string;
  certainty?: string;
  event?: string;
  /** Point from the CAP <area><circle> element, when present. */
  lat?: number;
  lng?: number;
  /** CAP <parameter> values. */
  status?: string;
  warningLevel?: string;
  location?: string;
  incidentName?: string;
}

export function normaliseCfs(entries: CfsEntry[]): AuEntity[] {
  return entries.map((e) => {
    const title = e.title ?? 'SA CFS warning';
    const lat = typeof e.lat === 'number' && Number.isFinite(e.lat) ? e.lat : null;
    const lng = typeof e.lng === 'number' && Number.isFinite(e.lng) ? e.lng : null;
    return {
      id: `cfs:${String(e.id ?? title)}`,
      type: 'sa-cfs',
      lat,
      lng,
      source: 'SA CFS',
      metadata: {
        title: `SA CFS: ${title}`,
        awsLevel: levelFromText(title),
        capSeverity: e.severity ?? null,
        capUrgency: e.urgency ?? null,
        capCertainty: e.certainty ?? null,
        capEvent: e.event ?? null,
        status: e.status ?? null,
        warningLevel: e.warningLevel ?? null,
        location: e.location ?? null,
        incidentName: e.incidentName ?? null,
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

// ── WA DFES (Emergency WA) ───────────────────────────────────────────────
// Two JSON endpoints, no key, no auth:
//   /v1/warnings — warning records (bushfire/storm/smoke), each with a
//   geo-source FeatureCollection (Point + warning-area Polygon).
//   /v1/incidents — incident records (bushfire/other/structure/earthquake/
//   hazmat), each with a location {latitude, longitude, value} and a
//   geo-source Point. /v1/events is historical (2 MB) and is NOT polled.
// AWS LEVEL: warnings carry it in `warning-type` / `name` in plain words
// ("Bushfire Advice" / "Bushfire Watch and Act" / "Bushfire Emergency
// Warning") — levelFromText reads it. `action-statement--type` is a trend
// (Emergency / Escalating / De-escalating), NOT a level; `cap-severity`
// ("Minor - minimal threat" / "Extreme - extraordinary threat") is DFES
// severity wording, metadata only. Incidents carry no AWS level → 'other'.
export function normaliseWaWarnings(doc: unknown): AuEntity[] {
  // The endpoint returns an envelope {"warnings": [...]}, not a bare array.
  const items = Array.isArray(doc) ? doc : ((doc as { warnings?: unknown[] } | null)?.warnings ?? []);
  const out: AuEntity[] = [];
  for (const raw of items) {
    const w = raw as Record<string, unknown>;
    const pt = firstPoint(w['geo-source']);
    const title = String(w.title ?? w.name ?? 'DFES WA warning');
    const warningType = typeof w['warning-type'] === 'string' ? (w['warning-type'] as string) : null;
    const name = typeof w.name === 'string' ? (w.name as string) : null;
    out.push({
      id: `wa:${String(w.id ?? title)}`,
      type: 'wa-dfes',
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
      source: 'DFES WA',
      metadata: {
        title,
        kind: 'warning',
        warningType,
        name,
        entitySubType: typeof w.entitySubType === 'string' ? w.entitySubType : null,
        actionStatement: typeof w['action-statement'] === 'string' ? (w['action-statement'] as string) : null,
        capSeverity: typeof w['cap-severity'] === 'string' ? (w['cap-severity'] as string) : null,
        capCategory: typeof w['cap-category'] === 'string' ? (w['cap-category'] as string) : null,
        awsLevel: levelFromText(`${warningType ?? ''} ${name ?? ''} ${title}`),
        url: 'https://www.emergency.wa.gov.au/',
      },
      lastUpdated: iso(w.updatedAt ?? w['issued-date-time'] ?? w['published-date-time']),
    });
  }
  return out;
}

export function normaliseWaIncidents(doc: unknown): AuEntity[] {
  // The endpoint returns an envelope {"incidents": [...]}, not a bare array.
  const items = Array.isArray(doc) ? doc : ((doc as { incidents?: unknown[] } | null)?.incidents ?? []);
  const out: AuEntity[] = [];
  for (const raw of items) {
    const inc = raw as Record<string, unknown>;
    const loc = inc.location as { latitude?: unknown; longitude?: unknown; value?: unknown } | undefined;
    const locLat = typeof loc?.latitude === 'number' ? loc.latitude : null;
    const locLng = typeof loc?.longitude === 'number' ? loc.longitude : null;
    const pt = locLat !== null && locLng !== null ? { lat: locLat, lng: locLng } : firstPoint(inc['geo-source']);
    const name = typeof inc.name === 'string' ? inc.name : 'Incident';
    const place = typeof loc?.value === 'string' ? loc.value : null;
    const title = place ? `${name} — ${place}` : name;
    out.push({
      id: `wa:${String(inc.id ?? title)}`,
      type: 'wa-dfes',
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
      source: 'DFES WA',
      metadata: {
        title,
        kind: 'incident',
        incidentType: typeof inc['incident-type'] === 'string' ? inc['incident-type'] : null,
        incidentStatus: typeof inc['incident-status'] === 'string' ? inc['incident-status'] : null,
        entitySubType: typeof inc.entitySubType === 'string' ? inc.entitySubType : null,
        cadId: typeof inc['cad-id'] === 'string' ? inc['cad-id'] : null,
        awsLevel: 'other' as AwsLevel,
        url: 'https://www.emergency.wa.gov.au/',
      },
      lastUpdated: iso(inc['updated-date-time'] ?? inc['issued-date-time']),
    });
  }
  return out;
}

// ── TasALERT ─────────────────────────────────────────────────────────────
// One public GeoJSON file (alert.tas.gov.au/data/data.geojson), ~17 MB.
// Features carry their fields at the top level (or under `properties` —
// both shapes are read) and a GeometryCollection (Point + Polygon).
// AWS LEVEL: `alertLevel` is already the lowercase AWS word
// (advice / watch_and_act / emergency_warning; null → 'other') — mapped
// directly, with levelFromText(title) as fallback. `feedType` is
// warning | incident; `type.eventCode` (bushFire / smoke / other) is the
// hazard type. ?view=both is display-only; the file holds both.
const TAS_LEVEL: Record<string, AwsLevel> = {
  advice: 'advice',
  watch_and_act: 'watch_and_act',
  emergency_warning: 'emergency_warning',
};

export function normaliseTas(doc: unknown): AuEntity[] {
  const features = (doc as { features?: unknown[] } | null)?.features ?? [];
  const out: AuEntity[] = [];
  for (const f of features) {
    const feat = f as { properties?: Record<string, unknown>; geometry?: unknown; id?: unknown };
    const p = feat.properties ?? (feat as unknown as Record<string, unknown>);
    const pt = firstPoint(feat.geometry);
    const title = String(p.title ?? 'TasALERT warning');
    const alertLevel = typeof p.alertLevel === 'string' ? p.alertLevel : null;
    let level: AwsLevel = alertLevel !== null ? (TAS_LEVEL[alertLevel] ?? 'other') : 'other';
    if (level === 'other') level = levelFromText(title);
    const typeObj = (p.type ?? {}) as Record<string, unknown>;
    out.push({
      id: `tas:${String(feat.id ?? p.id ?? title)}`,
      type: 'tas-alert',
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
      source: 'TasALERT',
      metadata: {
        title,
        alertLevel,
        feedType: typeof p.feedType === 'string' ? p.feedType : null,
        hazardType: typeof typeObj.name === 'string' ? typeObj.name : null,
        eventCode: typeof typeObj.eventCode === 'string' ? typeObj.eventCode : null,
        area: typeof p.area === 'string' ? p.area : null,
        awsLevel: level,
        url: 'https://alert.tas.gov.au/',
      },
      lastUpdated: iso(p.changed ?? p.publishedAt ?? p.created),
    });
  }
  return out;
}

// ── NSW SES (HazardWatch) ────────────────────────────────────────────────
// GET hazardwatch.gov.au/app-api/alerts — JSON, no key. Response:
//   {"alerts": [...CAP alerts...], "geojson": {"type": "FeatureCollection",
//   "features": [...]}} — the GeoJSON feature links to its alert by
//   properties.alertIdentifier and carries a warning-area Polygon + Point.
// AWS LEVEL: info.parameter["AustralianWarningSystem:WarningLevel"] is
// literally Advice / Watch and Act / Emergency Warning; fallback is
// levelFromText(headline). CAP severity ("Minor"/"Moderate") is flood
// severity, metadata only.
export function normaliseSes(doc: unknown): AuEntity[] {
  const d = (doc as { alerts?: unknown[]; geojson?: { features?: unknown[] } } | null) ?? {};
  const alerts = d.alerts ?? [];
  const byId = new Map<string, unknown>();
  for (const feat of d.geojson?.features ?? []) {
    const f = feat as { properties?: Record<string, unknown>; geometry?: unknown };
    const aid = typeof f.properties?.alertIdentifier === 'string' ? f.properties.alertIdentifier : null;
    if (aid) byId.set(aid, f.geometry);
  }
  const out: AuEntity[] = [];
  for (const raw of alerts) {
    const a = raw as Record<string, unknown>;
    const info = (a.info ?? {}) as Record<string, unknown>;
    const params = (info.parameter ?? {}) as Record<string, unknown>;
    const headline = String(info.headline ?? 'NSW SES warning').replace(/\s+/g, ' ').trim();
    const levelParam = typeof params['AustralianWarningSystem:WarningLevel'] === 'string'
      ? (params['AustralianWarningSystem:WarningLevel'] as string) : null;
    let level = levelFromText(levelParam);
    if (level === 'other') level = levelFromText(headline);
    const identifier = typeof a.identifier === 'string' ? a.identifier : headline;
    const geom = byId.get(identifier);
    const pt = geom !== undefined ? firstPoint(geom) : null;
    out.push({
      id: `ses:${identifier}`,
      type: 'nsw-ses',
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
      source: 'NSW SES',
      metadata: {
        title: headline,
        event: typeof info.event === 'string' ? info.event : null,
        capSeverity: typeof info.severity === 'string' ? info.severity : null,
        callToAction: typeof params['AustralianWarningSystem:CallToAction'] === 'string'
          ? (params['AustralianWarningSystem:CallToAction'] as string) : null,
        affectedLocation: typeof params.AffectedLocation === 'string' ? (params.AffectedLocation as string) : null,
        nextUpdate: typeof params.NextUpdateDate === 'string' ? (params.NextUpdateDate as string) : null,
        awsLevel: level,
        url: `https://hazardwatch.gov.au/a/${identifier}`,
      },
      lastUpdated: iso(a.sent),
    });
  }
  return out;
}
