// HERMES milestone 1 — GET /api/au-incidents
//
// Server-side aggregation of the four Tier 1 Australian authoritative
// warning feeds, normalised to the SED unified Entity model. All feeds are
// public and keyless. Feeds are fetched in parallel with a 15 s timeout
// each; one dead feed never fails the whole response — its status is
// reported as failed/stale and the feeds that worked still return data.
//
// Freshness: a 5-minute server-side cache. On a failed refresh the last
// good payload is served with per-feed status 'stale' and servedFromCache.
// The viewer additionally flags a feed stale in the UI when its fetchedAt
// is more than 30 minutes old (state feeds publish on 10–30 min cycles).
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
  type AuEntity,
  type AuIncidentsResponse,
  type CfsEntry,
  type FeedStatus,
} from '@/lib/au-incidents';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const UA = 'Mozilla/5.0 (HERMES AU incident layer; +https://github.com/Darth-Random/osiris)';

const RFS_URL = 'https://www.rfs.nsw.gov.au/feeds/majorIncidents.json';
const VIC_URL = 'https://emergency.vic.gov.au/public/osom-geojson.json';
const CFS_URL = 'https://data.eso.sa.gov.au/feeds/prod/cap-au.xml';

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

async function fetchRfs(): Promise<{ entities: AuEntity[]; status: FeedStatus }> {
  const fetchedAt = new Date().toISOString();
  try {
    const entities = normaliseRfs(await fetchJson(RFS_URL));
    return { entities, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
  }
}

async function fetchVic(): Promise<{ entities: AuEntity[]; status: FeedStatus }> {
  const fetchedAt = new Date().toISOString();
  try {
    const entities = normaliseVic(await fetchJson(VIC_URL));
    return { entities, status: { status: 'ok', fetchedAt, count: entities.length } };
  } catch (e) {
    return { entities: [], status: { status: 'failed', fetchedAt: null, count: 0, error: String(e) } };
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
      return {
        title: typeof it.title === 'string' ? it.title : undefined,
        id: typeof it.id === 'string' ? it.id : typeof it.guid === 'string' ? it.guid : undefined,
        updated: typeof it.isoDate === 'string' ? it.isoDate : typeof it.pubDate === 'string' ? it.pubDate : undefined,
        link: typeof it.link === 'string' ? it.link : undefined,
        severity: capField(content, 'severity'),
        urgency: capField(content, 'urgency'),
        certainty: capField(content, 'certainty'),
        event: capField(content, 'event'),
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
  fireDanger: { district: string; day: string; rating: string }[];
  status: FeedStatus;
}> {
  const fetchedAt = new Date().toISOString();
  try {
    const entities: AuEntity[] = [];
    let fireDanger: { district: string; day: string; rating: string }[] = [];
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

export async function GET() {
  const now = Date.now();
  if (cached && now < cached.expiresAt) {
    return NextResponse.json(cached.body, { headers: { 'Cache-Control': 'public, max-age=60' } });
  }

  const [rfs, vic, cfs, qld] = await Promise.all([fetchRfs(), fetchVic(), fetchCfs(), fetchQld()]);

  const allFailed = [rfs, vic, cfs, qld].every((r) => r.status.status === 'failed');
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
    entities: [...rfs.entities, ...vic.entities, ...cfs.entities, ...qld.entities],
    feeds: { nsw_rfs: rfs.status, vic: vic.status, sa_cfs: cfs.status, qld: qld.status },
    fireDanger: qld.fireDanger,
  };
  cached = { body, expiresAt: now + TTL_MS };
  return NextResponse.json(body, { headers: { 'Cache-Control': 'public, max-age=60' } });
}
