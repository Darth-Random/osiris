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
//   BOM (WMO)    https://severeweather.wmo.int/v2/cap-alerts/au-bom-en/rss.xml
//                BOM CAP alerts republished by WMO (bom.gov.au blocks
//                scraping, 403 — see milestone-2 notes). RSS items carry
//                title/description/pubDate/link to the full CAP XML;
//                CAP <area> holds AMOC geocodes only, no polygon/circle,
//                so BOM warnings are panel-listed, never plotted.
//   QLDTraffic   https://api.qldtraffic.qld.gov.au/v2/events (GeoJSON,
//                CC BY 4.0, TMR) — road closures + lanes blocked only;
//                milestone 5, see normaliseQldTraffic below.
//   NSW FDR      https://www.rfs.nsw.gov.au/feeds/fdrToban.xml
//                (AFDRS ratings today+tomorrow + total fire bans, 21 districts)
//   VIC FDR      VicEmergency osom-geojson.json top-level
//                properties.conditions (fdr + tfb per district, today +
//                forecasts) — same fetch as VicEmergency, no new endpoint.
//                Cross-checked 9 Dec 2026 against the CFA RSS
//                (cfa.vic.gov.au/cfa/rssfeed/tfbfdrforecast_rss.xml):
//                identical values. CFA RSS is the fallback, not polled.
//   QLD FDR      QIT Plus fireDangerRating (Toowoomba dashboard only —
//                2 districts: Darling Downs and Granite Belt, Wide Bay
//                and Burnett). Other councils' endpoints fail or return
//                HTML; QLD stays partial.
//   SA / WA / TAS / ACT / NT FDR — NO clean public machine-readable feed
//                found 9 Dec 2026 (SA CFS publishes an HTML table only;
//                WA Emergency WA RSS/CAP feed URLs not discoverable from
//                its JS shell, and SLIP access is gated). Pending, not
//                wired. See docs/hermes-milestone-2.md.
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
  type: 'nsw-rfs' | 'vic-emergency' | 'sa-cfs' | 'qld-bulletin' | 'qfd-warning' | 'bom-warning' | 'wa-dfes' | 'tas-alert' | 'nsw-ses' | 'bom-cap' | 'qld-traffic';
  lat: number | null;
  lng: number | null;
  altitude?: number;
  source: string;
  metadata: Record<string, unknown>;
  lastUpdated: string | null;
}

/** One AFDRS fire-danger rating row: a state fire-weather district for
 *  one day. `rating` is the AFDRS word as published (MODERATE / HIGH /
 *  EXTREME / CATASTROPHIC / NO RATING, case normalised at display).
 *  `fireBan` is true/false when the source states it, null when the
 *  source carries no total-fire-ban field (QLD). `tomorrow` is the next
 *  day's rating when the source publishes it (NSW, VIC), else null. */
export interface FireDangerRow {
  district: string;
  day: string;
  rating: string;
  state: 'NSW' | 'VIC' | 'QLD';
  fireBan: boolean | null;
  tomorrow: string | null;
}

/** AFDRS rating colours (the published AFDRS scale). */
export const FDR_COLOR: Record<string, string> = {
  MODERATE: '#4CAF50',
  HIGH: '#FFC107',
  EXTREME: '#FF6D00',
  CATASTROPHIC: '#E53935',
  'NO RATING': '#9E9E9E',
};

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
  feeds: Record<'nsw_rfs' | 'vic' | 'sa_cfs' | 'qld' | 'wa' | 'tas' | 'ses' | 'bom' | 'nsw_fdr' | 'qld_traffic', FeedStatus>;
  /** AFDRS fire danger ratings (state/district/day/rating), not incidents. */
  fireDanger: FireDangerRow[];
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

export function normaliseFireDanger(doc: unknown): FireDangerRow[] {
  const rows = (doc as { Data?: unknown[] } | null)?.Data ?? [];
  return rows
    .map((r) => {
      const row = r as Record<string, unknown>;
      return {
        district: String(row.District_Name ?? ''),
        day: String(row.Day ?? ''),
        rating: String(row.FDR ?? '').toUpperCase(),
        state: 'QLD' as const,
        // The QIT Plus feed carries no total-fire-ban field.
        fireBan: null,
        tomorrow: null,
      };
    })
    .filter((r) => r.district && r.rating);
}

// ── BOM warnings via the WMO CAP aggregator ──────────────────────────────
// RSS 2.0, no key: https://severeweather.wmo.int/v2/cap-alerts/au-bom-en/rss.xml
// — the WMO severe-weather hub republishing BOM's official CAP alerts.
// bom.gov.au itself blocks scraping (403 on the fwo XML products, verified
// 9 Dec 2026), so this public mirror of BOM's own alerts is the only
// machine-readable route. WMO is an intergovernmental public hub, not a
// commercial service; no key, no account, no vendor lock-in — but it IS
// foreign-hosted, which the sovereign-capability principle notes: if BOM
// ever publishes a direct public CAP feed, switch to it (see
// docs/hermes-milestone-2.md).
//
// Shape: 500 items, rolling ~8 days. Each item: title (warning + forecast
// districts), description, pubDate, link (full CAP XML), guid
// (AusBoM-<product>-<ISO timestamp>). The CAP XML's <area> carries AMOC
// geocodes only — no polygon/circle — so BOM warnings have no coordinates
// and are panel-listed, like the QLD BOM warnings. BOM warnings carry no
// AWS level: awsLevel is 'other', explicitly, never mapped — a BOM
// "Severe Thunderstorm Warning" is not an AWS warning.
//
// Window: items published in the last 72 h. Titles starting with
// "Cancellation" are skipped (they cancel an earlier warning, they are not
// a live warning — and the original still shows if inside the window, a
// known limitation of an RSS with no per-item status). Re-issues of the
// same warning share a title: dedupe by title, keeping the newest.
export interface BomCapItem {
  title?: string;
  description?: string;
  link?: string;
  pubDate?: string;
  guid?: string;
}

const BOM_WINDOW_MS = 72 * 60 * 60 * 1000;

export function normaliseBomCap(items: BomCapItem[], nowMs = Date.now()): AuEntity[] {
  const byTitle = new Map<string, BomCapItem>();
  for (const item of items) {
    const title = (item.title ?? '').trim();
    if (!title || title.startsWith('Cancellation')) continue;
    const pub = item.pubDate ? new Date(item.pubDate).getTime() : NaN;
    if (Number.isNaN(pub) || nowMs - pub > BOM_WINDOW_MS || pub > nowMs + 60 * 1000) continue;
    const prev = byTitle.get(title);
    if (prev) {
      const prevPub = prev.pubDate ? new Date(prev.pubDate).getTime() : NaN;
      if (!Number.isNaN(prevPub) && prevPub >= pub) continue;
    }
    byTitle.set(title, item);
  }
  const out: AuEntity[] = [];
  for (const item of byTitle.values()) {
    const title = (item.title ?? 'BOM warning').trim();
    // Event type from the title's leading phrase, e.g. "Severe
    // Thunderstorm Warning", "Extreme Fire Weather Warning", "Flood
    // Warning". Falls back to the full title's first words.
    const event = title.split(' for ')[0].trim();
    out.push({
      id: `bom-cap:${String(item.guid ?? item.link ?? title)}`,
      type: 'bom-cap',
      lat: null,
      lng: null,
      source: 'Bureau of Meteorology',
      metadata: {
        title,
        event,
        description: typeof item.description === 'string' ? item.description : null,
        // BOM warnings are not AWS warnings — never map a level.
        awsLevel: 'other' as AwsLevel,
        url: typeof item.link === 'string' ? item.link : 'http://www.bom.gov.au/australia/warnings/',
      },
      lastUpdated: iso(item.pubDate),
    });
  }
  // Newest first — the panel's unplotted list takes the first few.
  out.sort((a, b) => (b.lastUpdated ?? '').localeCompare(a.lastUpdated ?? ''));
  return out;
}

// ── NSW fire danger ratings + total fire bans (RFS fdrToban.xml) ────────
// Public XML, no key: <FireDangerMap><District><Name>…</Name>
// <RegionNumber>…</RegionNumber><Councils>…</Councils>
// <DangerLevelToday>MODERATE|HIGH|EXTREME|CATASTROPHIC|NO RATING</…>
// <DangerLevelTomorrow>…</…><FireBanToday>Yes|No</…>
// <FireBanTomorrow>Yes|No</…></District>… — 21 districts, all of NSW.
// Ratings are the AFDRS words; a total fire ban is a separate legal
// control, so it is carried as its own flag, never folded into the rating.
export function parseNswFdrXml(xml: string): FireDangerRow[] {
  const out: FireDangerRow[] = [];
  const field = (block: string, tag: string): string | null => {
    const m = block.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
    return m ? m[1].trim() : null;
  };
  for (const m of xml.matchAll(/<District>([\s\S]*?)<\/District>/g)) {
    const block = m[1];
    const district = field(block, 'Name');
    const rating = field(block, 'DangerLevelToday');
    if (!district || !rating) continue;
    const ban = field(block, 'FireBanToday');
    out.push({
      district,
      day: 'Today',
      rating: rating.toUpperCase(),
      state: 'NSW',
      fireBan: ban === null ? null : ban.toLowerCase() === 'yes',
      tomorrow: field(block, 'DangerLevelTomorrow')?.toUpperCase() ?? null,
    });
  }
  return out;
}

// ── VIC fire danger ratings + total fire bans (VicEmergency osom) ───────
// No new fetch: the osom-geojson.json HERMES already polls carries
// top-level properties.conditions — { fdr: {district: RATING},
// tfb: {district: "YES - TOTAL FIRE BAN" | "NO - RESTRICTIONS MAY
// APPLY"}, forecasts: [{date, fdr, tfb, ...}] }. Cross-checked 9 Dec
// 2026 against the CFA RSS (tfbfdrforecast_rss.xml): identical values.
// `tfb` "YES…" is a ban; anything starting "NO" is not. Tomorrow comes
// from the forecasts array entry dated after today's.
export function normaliseVicFdr(doc: unknown): FireDangerRow[] {
  const props = (doc as { properties?: Record<string, unknown> } | null)?.properties ?? {};
  const cond = (props.conditions ?? {}) as Record<string, unknown>;
  const fdr = (cond.fdr ?? {}) as Record<string, unknown>;
  const tfb = (cond.tfb ?? {}) as Record<string, unknown>;
  const forecasts = Array.isArray(cond.forecasts) ? cond.forecasts : [];
  // Tomorrow's ratings: the forecast entry dated after the first entry.
  let tomorrowFdr: Record<string, unknown> = {};
  let tomorrowTfb: Record<string, unknown> = {};
  if (forecasts.length >= 2) {
    const first = forecasts[0] as Record<string, unknown>;
    const later = forecasts.slice(1).find((f) => {
      const d = (f as Record<string, unknown>).date;
      return typeof d === 'string' && typeof first.date === 'string' && d > (first.date as string);
    }) as Record<string, unknown> | undefined;
    if (later) {
      tomorrowFdr = (later.fdr ?? {}) as Record<string, unknown>;
      tomorrowTfb = (later.tfb ?? {}) as Record<string, unknown>;
    }
  }
  const out: FireDangerRow[] = [];
  for (const [district, rating] of Object.entries(fdr)) {
    if (typeof rating !== 'string' || !rating) continue;
    const banRaw = tfb[district];
    const banTomorrowRaw = tomorrowTfb[district];
    out.push({
      district,
      day: 'Today',
      rating: rating.toUpperCase(),
      state: 'VIC',
      fireBan: typeof banRaw === 'string' ? banRaw.trim().toUpperCase().startsWith('YES') : null,
      tomorrow:
        typeof tomorrowFdr[district] === 'string'
          ? (tomorrowFdr[district] as string).toUpperCase()
          : null,
    });
    void banTomorrowRaw;
  }
  return out;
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


// ── QLDTraffic road closures (milestone 5, corridor depth) ─────────────
// GET api.qldtraffic.qld.gov.au/v2/events — GeoJSON FeatureCollection,
// CC BY 4.0 (Queensland Department of Transport and Main Roads).
// Verified live 14 Dec 2026: 561 features, 2.82 MB, geometry on every
// feature (MultiLineString / MultiPoint / GeometryCollection).
// properties: id, event_type (Roadworks/Hazard/Flooding/Crash/...),
// event_subtype, impact {impact_type, impact_subtype, direction},
// duration {start, end}, event_priority, description, advice,
// road_summary {road_name, locality, local_government_area, district},
// last_updated, status.
//
// FILTER: closures + lanes blocked only (impact_type "Closures" /
// "Lanes blocked" — 82 + 13 of 561 live). "Lanes affected" (334) is
// roadworks noise and is dropped. Stale long-term records persist for
// years (oldest start 2017): records whose duration has ended, or whose
// last_updated is more than 90 days old (8 of the 95 kept, live), are
// dropped as stale. A record with no last_updated is kept only if its
// duration has not ended — absence of evidence is not staleness.
//
// Traffic is NOT an Australian Warning System level: awsLevel is
// 'other', explicitly, never mapped. The marker colour and subtitle
// come from impact_type in the viewer, not AWS_COLOR.
export const QLD_TRAFFIC_ATTRIBUTION =
  'QLDTraffic © State of Queensland (Department of Transport and Main Roads), CC BY 4.0';

const QLD_TRAFFIC_STALE_MS = 90 * 24 * 60 * 60 * 1000;

export function normaliseQldTraffic(doc: unknown, nowMs = Date.now()): AuEntity[] {
  const features = (doc as { features?: unknown[] } | null)?.features ?? [];
  const out: AuEntity[] = [];
  for (const f of features) {
    const feat = f as { properties?: Record<string, unknown>; geometry?: unknown };
    const p = feat.properties ?? {};
    const impact = (p.impact ?? {}) as Record<string, unknown>;
    const impactType = typeof impact.impact_type === 'string' ? impact.impact_type : null;
    if (impactType !== 'Closures' && impactType !== 'Lanes blocked') continue;
    const duration = (p.duration ?? {}) as Record<string, unknown>;
    const endMs = typeof duration.end === 'string' ? new Date(duration.end).getTime() : NaN;
    if (!Number.isNaN(endMs) && endMs < nowMs) continue;
    const updatedMs = typeof p.last_updated === 'string' ? new Date(p.last_updated).getTime() : NaN;
    if (!Number.isNaN(updatedMs) && nowMs - updatedMs > QLD_TRAFFIC_STALE_MS) continue;
    const road = (p.road_summary ?? {}) as Record<string, unknown>;
    const roadName = typeof road.road_name === 'string' ? road.road_name : 'Road';
    const locality = typeof road.locality === 'string' ? road.locality : null;
    const eventType = typeof p.event_type === 'string' ? p.event_type : null;
    const impactSubtype = typeof impact.impact_subtype === 'string' ? impact.impact_subtype : null;
    const pt = firstPoint(feat.geometry);
    out.push({
      id: `qld-traffic:${String(p.id ?? `${roadName}|${locality ?? ''}`)}`,
      type: 'qld-traffic',
      lat: pt?.lat ?? null,
      lng: pt?.lng ?? null,
      source: 'QLDTraffic (TMR)',
      metadata: {
        title: locality ? `${roadName}, ${locality}` : roadName,
        eventType,
        eventSubtype: typeof p.event_subtype === 'string' ? p.event_subtype : null,
        impactType,
        impactSubtype,
        direction: typeof impact.direction === 'string' ? impact.direction : null,
        advice: typeof p.advice === 'string' ? p.advice : null,
        description: typeof p.description === 'string' ? p.description.trim() : null,
        locality,
        councilArea: typeof road.local_government_area === 'string' ? road.local_government_area : null,
        district: typeof road.district === 'string' ? road.district : null,
        priority: typeof p.event_priority === 'string' ? p.event_priority : null,
        // Traffic impact is not an AWS warning level — never map one.
        awsLevel: 'other' as AwsLevel,
        attribution: QLD_TRAFFIC_ATTRIBUTION,
        url: 'https://qldtraffic.qld.gov.au/',
      },
      lastUpdated: iso(p.last_updated),
    });
  }
  return out;
}
