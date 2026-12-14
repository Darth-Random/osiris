// HERMES milestone 1 — GET /api/au-incidents
// (milestone 2 adds BOM warnings + AFDRS fire danger; see below)
//
// Server-side aggregation of the Tier 1 Australian authoritative
// warning feeds, normalised to the SED unified Entity model. All feeds are
// public and keyless. Feeds are fetched in parallel with a 15 s timeout
// each; one dead feed never fails the whole response — its status is
// reported as failed/stale and the feeds that worked still return data.
//
// Milestone 2 (9 Dec 2026): BOM warnings via the WMO CAP aggregator
// (bom.gov.au blocks scraping) as panel-listed entities, and AFDRS fire
// danger ratings for NSW (RFS fdrToban.xml), VIC (VicEmergency osom
// conditions) and QLD (QIT Plus, as before) in `fireDanger`. SA/WA/TAS/
// ACT/NT fire danger has no clean public feed — pending, see
// docs/hermes-milestone-2.md.
//
// Freshness: a 5-minute server-side cache. On a failed refresh the last
// good payload is served with per-feed status 'stale' and servedFromCache.
// The viewer additionally flags a feed stale in the UI when its fetchedAt
// is more than 30 minutes old (state feeds publish on 10–30 min cycles).
// TasALERT is the exception: a 16.6 MB file with no gzip, so it is polled
// at 10 min with conditional GET (Last-Modified) — see fetchTas.
//
// AWS severity mapping per feed is documented in lib/au-incidents.ts.
// The VicEmergency mapping was calibrated against the live payload at
// smoke test on 5 Dec 2026 (sourceTitle is the AWS level field).

import { NextResponse } from 'next/server';
import Parser from 'rss-parser';
import {
  normaliseRfs,
  normaliseVic,
  normaliseCfs,
  normaliseQldBulletins,
  normaliseQfd,
  normaliseQldBom,
  normaliseFireDanger,
  normaliseWaWarnings,
  normaliseWaIncidents,
  normaliseTas,
  normaliseSes,
  normaliseBomCap,
  normaliseQldTraffic,
  parseNswFdrXml,
  normaliseVicFdr,
  type AuEntity,
  type AuIncidentsResponse,
  type CfsEntry,
  type BomCapItem,
  type FeedStatus,
  type FireDangerRow,
} from '@/lib/au-incidents';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const UA = 'Mozilla/5.0 (HERMES AU incident layer; +https://github.com/Darth-Random/osiris)';

const RFS_URL = 'https://www.rfs.nsw.gov.au/feeds/majorIncidents.json';
const VIC_URL = 'https://emergency.vic.gov.au/public/osom-geojson.json';
const CFS_URL = 'https://data.eso.sa.gov.au/feeds/prod/cap-au.xml';
const WA_WARNINGS_URL = 'https://api.emergency.wa.gov.au/v1/warnings';
const WA_INCIDENTS_URL = 'https://api.emergency.wa.gov.au/v1/incidents';
const TAS_URL = 'https://alert.tas.gov.au/data/data.geojson';
const SES_URL = 'https://hazardwatch.gov.au/app-api/alerts';
// BOM warnings via the WMO CAP aggregator (bom.gov.au blocks scraping,
// 403 — verified 9 Dec 2026). Public RSS, no key. See lib/au-incidents.ts
// (normaliseBomCap) and docs/hermes-milestone-2.md for the trade-off note.
const BOM_URL = 'https://severeweather.wmo.int/v2/cap-alerts/au-bom-en/rss.xml';
// NSW AFDRS ratings + total fire bans (RFS). Public XML, no key.
const NSW_FDR_URL = 'https://www.rfs.nsw.gov.au/feeds/fdrToban.xml';
// QLDTraffic closures (milestone 5). CC BY 4.0, TMR-hosted. Key required;
// TMR publishes an official public key in the API spec v1.10 for
// developers who do not wish to register (globally limited 100 req/min).
// QLD_TRAFFIC_API_KEY overrides it with a registered key when set.
const QLD_TRAFFIC_PUBLIC_KEY = '3e83add325cbb69ac4d8e5bf433d770b';

// QIT Plus council disaster dashboards. Toowoomba (TR) carries the extra
// BOM / fireDetailed / fireDangerRating endpoints; the other councils are
// polled for imsBulletin only, as the watch hook does.
const QLD_COUNCILS = [
  'disaster.tr.qld.gov.au',
  'disaster.wdrc.qld.gov.au',
  'disasterdashboard.sdrc.qld.gov.au',
  'disaster.lvrc.qld.gov.au',
  'disaster.somerset.qld.gov.au',
  'dashboard.southburnett.qld.gov.au',
  'dashboard.grc.qld.gov.au',
  'dashboard.maranoa.qld.gov.au',
  'disaster.ipswich.qld.gov.au',
];

let cached: { body: AuIncidentsResponse; expiresAt: number } | null = null;

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: 'no-store',
    headers: { 'User-Agent': UA, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: 'no-store',
    headers: { 'User-Agent': UA },
  });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.text();
}

const cfsParser = new Parser();

// The CFS feed is Atom; each entry's <content> holds an embedded CAP
// alert document — there are no cap:* sibling elements, so the CAP fields
// are read out of that embedded XML. CAP severity is metadata only; it is
// never an AWS level.
function capField(content: string, tag: 'event' | 'urgency' | 'severity' | 'certainty'): string | undefined {
  const m = content.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return m ? m[1].trim() : undefined;
}

// Read a CAP <parameter> value by its valueName
// (<parameter><valueName>Status</valueName><value>Going</value></parameter>).
function capParameter(content: string, name: string): string | undefined {
  const m = content.match(new RegExp(`<parameter>\\s*<valueName>${name}</valueName>\\s*<value>([^<]*)</value>\\s*</parameter>`));
  return m ? m[1].trim() : undefined;
}

// Read the CAP <area><circle> point ("lat,lng radius") — radius is 0.0
// on every live entry, so it is a point, never a circle.
function capCircle(content: string): { lat: number; lng: number } | null {
  const m = content.match(/<circle>\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s+[\d.]+\s*<\/circle>/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

async function fetchRfs(): Promise<{ entities: AuEntity[]; status: FeedStatus }> {
  const fetchedAt = new Date().toISOString();
  try {
    const entities = normaliseRfs(await fetchJson(RFS_URL));
    return { entities, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

async function fetchVic(): Promise<{ entities: AuEntity[]; fireDanger: FireDangerRow[]; status: FeedStatus }> {
  const fetchedAt = new Date().toISOString();
  try {
    const doc = await fetchJson(VIC_URL);
    const entities = normaliseVic(doc);
    // VIC AFDRS ratings ride in the same payload (top-level
    // properties.conditions) — no extra fetch; see normaliseVicFdr.
    const fireDanger = normaliseVicFdr(doc);
    return { entities, fireDanger, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    return { entities: [], fireDanger: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

async function fetchCfs(): Promise<{ entities: AuEntity[]; status: FeedStatus }> {
  const fetchedAt = new Date().toISOString();
  try {
    const xml = await fetchText(CFS_URL);
    const feed = await cfsParser.parseString(xml);
    const entries: CfsEntry[] = (feed.items ?? []).map((item) => {
      const it = item as Record<string, unknown>;
      const content = typeof it.content === 'string' ? it.content : '';
      const circle = capCircle(content);
      return {
        title: typeof it.title === 'string' ? it.title : undefined,
        id: typeof it.id === 'string' ? it.id : typeof it.guid === 'string' ? it.guid : undefined,
        updated: typeof it.isoDate === 'string' ? it.isoDate : typeof it.pubDate === 'string' ? it.pubDate : undefined,
        link: typeof it.link === 'string' ? it.link : undefined,
        severity: capField(content, 'severity'),
        urgency: capField(content, 'urgency'),
        certainty: capField(content, 'certainty'),
        event: capField(content, 'event'),
        lat: circle?.lat,
        lng: circle?.lng,
        status: capParameter(content, 'Status'),
        warningLevel: capParameter(content, 'WarningLevel'),
        location: capParameter(content, 'Location'),
        incidentName: capParameter(content, 'IncidentName'),
      };
    });
    const entities = normaliseCfs(entries);
    return { entities, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

async function fetchQld(): Promise<{
  entities: AuEntity[];
  fireDanger: FireDangerRow[];
  status: FeedStatus;
}> {
  const fetchedAt = new Date().toISOString();
  try {
    const entities: AuEntity[] = [];
    let fireDanger: FireDangerRow[] = [];
    const settled = await Promise.allSettled(
      QLD_COUNCILS.map((domain) =>
        fetchJson(`https://${domain}/dashboard/imsBulletin?t=1`).then((doc) => ({ domain, doc })),
      ),
    );
    for (const s of settled) {
      if (s.status === 'fulfilled') {
        entities.push(...normaliseQldBulletins(s.value.doc, s.value.domain));
      }
    }
    // Toowoomba extras: BOM warnings, QFD bushfire warnings, fire danger.
    const tr = await Promise.allSettled([
      fetchJson('https://disaster.tr.qld.gov.au/dashboard/bom?t=1'),
      fetchText('https://disaster.tr.qld.gov.au/dashboard/fireDetailed?t=1'),
      fetchJson('https://disaster.tr.qld.gov.au/dashboard/fireDangerRating?t=1'),
    ]);
    if (tr[0].status === 'fulfilled') entities.push(...normaliseQldBom(tr[0].value));
    if (tr[1].status === 'fulfilled') {
      // fireDetailed is a double-encoded JSON string.
      try {
        entities.push(...normaliseQfd(JSON.parse(JSON.parse(tr[1].value))));
      } catch {
        /* malformed fire payload — the bulletin entities above still stand */
      }
    }
    if (tr[2].status === 'fulfilled') fireDanger = normaliseFireDanger(tr[2].value);
    return { entities, fireDanger, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    return {
      entities: [],
      fireDanger: [],
      status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) },
    };
  }
}

async function fetchWa(): Promise<{ entities: AuEntity[]; status: FeedStatus }> {
  const fetchedAt = new Date().toISOString();
  try {
    // Warnings and incidents are separate endpoints; one may fail while
    // the other works — partial success still counts as ok, with the
    // failure recorded, as the QLD fetcher does for its councils.
    const [warnings, incidents] = await Promise.allSettled([
      fetchJson(WA_WARNINGS_URL).then(normaliseWaWarnings),
      fetchJson(WA_INCIDENTS_URL).then(normaliseWaIncidents),
    ]);
    const entities: AuEntity[] = [];
    const errors: string[] = [];
    if (warnings.status === 'fulfilled') entities.push(...warnings.value);
    else errors.push(`warnings: ${warnings.reason}`);
    if (incidents.status === 'fulfilled') entities.push(...incidents.value);
    else errors.push(`incidents: ${incidents.reason}`);
    if (entities.length === 0) {
      return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: errors.join('; ') } };
    }
    return {
      entities,
      status: { status: 'ok', fetchedAt, count: entities.length, ...(errors.length ? { error: errors.join('; ') } : {}) },
    };
  } catch (e) {
    return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

// TasALERT is a 16.6 MB GeoJSON file with no gzip: poll at 10 min, not 5,
// and use conditional GET (Last-Modified) so unchanged polls return 304
// and cost nothing. A failed refresh keeps the last good payload as
// stale rather than dropping Tasmania from the map entirely.
const TAS_TTL_MS = 10 * 60 * 1000;
let tasCache: {
  entities: AuEntity[];
  fetchedAt: string;
  lastModified: string | null;
  expiresAt: number;
} | null = null;

async function fetchTas(): Promise<{ entities: AuEntity[]; status: FeedStatus }> {
  const now = Date.now();
  if (tasCache && now < tasCache.expiresAt) {
    return { entities: tasCache.entities, status: { status: 'ok', fetchedAt: tasCache.fetchedAt, count: tasCache.entities.length } };
  }
  const fetchedAt = new Date().toISOString();
  try {
    const headers: Record<string, string> = { 'User-Agent': UA, Accept: 'application/json' };
    if (tasCache?.lastModified) headers['If-Modified-Since'] = tasCache.lastModified;
    const res = await fetch(TAS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), cache: 'no-store', headers });
    if (res.status === 304 && tasCache) {
      // Unchanged: same entities, fresh fetch time.
      tasCache = { ...tasCache, fetchedAt, expiresAt: now + TAS_TTL_MS };
      return { entities: tasCache.entities, status: { status: 'ok', fetchedAt, count: tasCache.entities.length } };
    }
    if (!res.ok) throw new Error(`${TAS_URL} → HTTP ${res.status}`);
    const entities = normaliseTas(await res.json());
    tasCache = {
      entities,
      fetchedAt,
      lastModified: res.headers.get('last-modified'),
      expiresAt: now + TAS_TTL_MS,
    };
    return { entities, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    if (tasCache) {
      return { entities: tasCache.entities, status: { status: 'stale', fetchedAt: tasCache.fetchedAt, count: tasCache.entities.length, error: String(e) } };
    }
    return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

async function fetchSes(): Promise<{ entities: AuEntity[]; status: FeedStatus }> {
  const fetchedAt = new Date().toISOString();
  try {
    const entities = normaliseSes(await fetchJson(SES_URL));
    return { entities, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

async function fetchBom(): Promise<{ entities: AuEntity[]; status: FeedStatus }> {
  const fetchedAt = new Date().toISOString();
  try {
    const xml = await fetchText(BOM_URL);
    const feed = await cfsParser.parseString(xml);
    const items: BomCapItem[] = (feed.items ?? []).map((item) => {
      const it = item as Record<string, unknown>;
      return {
        title: typeof it.title === 'string' ? it.title : undefined,
        description: typeof it.contentSnippet === 'string'
          ? it.contentSnippet
          : typeof it.content === 'string' ? it.content : undefined,
        link: typeof it.link === 'string' ? it.link : undefined,
        pubDate: typeof it.isoDate === 'string' ? it.isoDate : typeof it.pubDate === 'string' ? it.pubDate : undefined,
        guid: typeof it.guid === 'string' ? it.guid : undefined,
      };
    });
    const entities = normaliseBomCap(items);
    return { entities, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

async function fetchNswFdr(): Promise<{ fireDanger: FireDangerRow[]; status: FeedStatus }> {
  const fetchedAt = new Date().toISOString();
  try {
    const rows = parseNswFdrXml(await fetchText(NSW_FDR_URL));
    if (rows.length === 0) throw new Error(`${NSW_FDR_URL} → no districts parsed`);
    return { fireDanger: rows, status: { status: 'ok', fetchedAt, count: rows.length } };
  } catch (e) {
    return { fireDanger: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

// QLDTraffic is a 2.8 MB payload: poll at 10 min like TasALERT, keep the
// last good payload as stale on a failed refresh. The key rides in the
// query string, so errors are reported without the URL — never leak a
// registered key into the response or logs.
const QLD_TRAFFIC_TTL_MS = 10 * 60 * 1000;
let qldTrafficCache: { entities: AuEntity[]; fetchedAt: string; expiresAt: number } | null = null;

async function fetchQldTraffic(): Promise<{ entities: AuEntity[]; status: FeedStatus }> {
  const now = Date.now();
  if (qldTrafficCache && now < qldTrafficCache.expiresAt) {
    return { entities: qldTrafficCache.entities, status: { status: 'ok', fetchedAt: qldTrafficCache.fetchedAt, count: qldTrafficCache.entities.length } };
  }
  const fetchedAt = new Date().toISOString();
  try {
    const key = process.env.QLD_TRAFFIC_API_KEY?.trim() || QLD_TRAFFIC_PUBLIC_KEY;
    const res = await fetch(`https://api.qldtraffic.qld.gov.au/v2/events?apikey=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: 'no-store',
      headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`QLDTraffic events → HTTP ${res.status}`);
    const entities = normaliseQldTraffic(await res.json());
    qldTrafficCache = { entities, fetchedAt, expiresAt: now + QLD_TRAFFIC_TTL_MS };
    return { entities, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    if (qldTrafficCache) {
      return { entities: qldTrafficCache.entities, status: { status: 'stale', fetchedAt: qldTrafficCache.fetchedAt, count: qldTrafficCache.entities.length, error: String(e) } };
    }
    return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

export async function GET() {
  const now = Date.now();
  if (cached && now < cached.expiresAt) {
    return NextResponse.json(cached.body, { headers: { 'Cache-Control': 'public, max-age=60' } });
  }

  const [rfs, vic, cfs, qld, wa, tas, ses, bom, nswFdr, qldTraffic] = await Promise.all([
    fetchRfs(), fetchVic(), fetchCfs(), fetchQld(), fetchWa(), fetchTas(), fetchSes(),
    fetchBom(), fetchNswFdr(), fetchQldTraffic(),
  ]);

  const allFailed = [rfs, vic, cfs, qld, wa, tas, ses, bom, nswFdr, qldTraffic].every((r) => r.status.status === 'failed');
  if (allFailed && cached) {
    // Every feed down: serve the last good payload, flagged stale.
    const staleBody: AuIncidentsResponse = {
      ...cached.body,
      generatedAt: new Date().toISOString(),
      feeds: Object.fromEntries(
        Object.entries(cached.body.feeds).map(([k, v]) => [
          k,
          { ...v, status: 'stale' as const, servedFromCache: true },
        ]),
      ) as AuIncidentsResponse['feeds'],
    };
    return NextResponse.json(staleBody, { headers: { 'Cache-Control': 'public, max-age=60' } });
  }

  const body: AuIncidentsResponse = {
    generatedAt: new Date().toISOString(),
    entities: [...rfs.entities, ...vic.entities, ...cfs.entities, ...qld.entities, ...wa.entities, ...tas.entities, ...ses.entities, ...bom.entities, ...qldTraffic.entities],
    feeds: { nsw_rfs: rfs.status, vic: vic.status, sa_cfs: cfs.status, qld: qld.status, wa: wa.status, tas: tas.status, ses: ses.status, bom: bom.status, nsw_fdr: nswFdr.status, qld_traffic: qldTraffic.status },
    fireDanger: [...qld.fireDanger, ...vic.fireDanger, ...nswFdr.fireDanger],
  };
  cached = { body, expiresAt: now + TTL_MS };
  return NextResponse.json(body, { headers: { 'Cache-Control': 'public, max-age=60' } });
}
