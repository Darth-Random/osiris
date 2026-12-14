import { describe, it, expect } from 'vitest';
import { normaliseRfs, normaliseCfs, parseNswFdrXml, normaliseQldTraffic, QLD_TRAFFIC_ATTRIBUTION } from './au-incidents';

// Fixtures shaped from live payloads fetched 13 Dec 2026 (HERMES M4
// verification): RFS majorIncidents.json (35 features), SA CFS CAP-AU
// (28 entries), RFS fdrToban.xml (21 districts).

describe('normaliseRfs description parsing', () => {
  const doc = {
    features: [
      {
        properties: {
          title: 'AYRES RD, CLIFDEN',
          category: 'Advice',
          guid: 'https://www.rfs.nsw.gov.au/fire-information/fires-near-me',
          pubDate: '2026-12-13T01:28:00+11:00',
          link: 'https://www.rfs.nsw.gov.au/fire-information/major-fire-updates',
          description:
            'ALERT LEVEL: Advice <br />LOCATION: AYRES RD, CLIFDEN 2460 <br />' +
            'COUNCIL AREA: Clarence Valley <br />STATUS: Under control <br />' +
            'TYPE: Bush Fire <br />FIRE: Yes <br />SIZE: 1174 ha <br />' +
            'RESPONSIBLE AGENCY: Rural Fire Service <br />UPDATED: 13 Dec 2026 01:28',
        },
        geometry: { type: 'Point', coordinates: [152.94655073, -29.541805456] },
      },
      {
        properties: { title: 'NO DETAIL', category: 'Watch and Act', description: '' },
        geometry: null,
      },
    ],
  };

  it('extracts STATUS/TYPE/SIZE/AGENCY/COUNCIL into metadata', () => {
    const [e] = normaliseRfs(doc);
    expect(e.metadata.status).toBe('Under control');
    expect(e.metadata.fireType).toBe('Bush Fire');
    expect(e.metadata.sizeHa).toBe('1174 ha');
    expect(e.metadata.responsibleAgency).toBe('Rural Fire Service');
    expect(e.metadata.councilArea).toBe('Clarence Valley');
    expect(e.metadata.awsLevel).toBe('advice');
    expect(e.lat).toBeCloseTo(-29.5418, 3);
    expect(e.lng).toBeCloseTo(152.9466, 3);
  });

  it('missing description fields stay null, never guessed', () => {
    const [, e] = normaliseRfs(doc);
    expect(e.metadata.status).toBeNull();
    expect(e.metadata.sizeHa).toBeNull();
    expect(e.metadata.councilArea).toBeNull();
    expect(e.metadata.awsLevel).toBe('watch_and_act');
    expect(e.lat).toBeNull();
  });
});

describe('normaliseCfs Status parameter', () => {
  it('surfaces Status and circle point; CAP severity never becomes a level', () => {
    const [e] = normaliseCfs([
      {
        title: 'STRUCTURE FIRE : MURRAY BRIDGE',
        id: 'F2612120130',
        updated: '2026-12-13T08:34:33+10:30',
        severity: 'Unknown',
        status: 'Going',
        warningLevel: 'Incident',
        location: 'THOMAS, MURRAY BRIDGE',
        incidentName: 'MURRAY BRIDGE',
        lat: -35.122221,
        lng: 139.261454,
      },
    ]);
    expect(e.metadata.status).toBe('Going');
    expect(e.metadata.warningLevel).toBe('Incident');
    expect(e.metadata.awsLevel).toBe('other');
    expect(e.lat).toBeCloseTo(-35.122221);
    expect(e.lng).toBeCloseTo(139.261454);
  });

  it('AWS level comes from title text when present', () => {
    const [e] = normaliseCfs([{ title: 'Watch and Act - Bushfire - Example', status: 'Controlled' }]);
    expect(e.metadata.awsLevel).toBe('watch_and_act');
    expect(e.metadata.status).toBe('Controlled');
    expect(e.lat).toBeNull();
  });
});

describe('parseNswFdrXml', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<FireDangerMap>
  <District>
    <Name>Far North Coast</Name>
    <RegionNumber>1</RegionNumber>
    <Councils>Ballina; Byron; Clarence Valley; Kyogle; Lismore; Richmond Valley; Tweed</Councils>
    <DangerLevelToday>MODERATE</DangerLevelToday>
    <DangerLevelTomorrow>HIGH</DangerLevelTomorrow>
    <FireBanToday>No</FireBanToday>
    <FireBanTomorrow>Yes</FireBanTomorrow>
  </District>
  <District>
    <Name>Broken District</Name>
  </District>
</FireDangerMap>`;

  it('parses rating, tomorrow and fire-ban flag per district', () => {
    const rows = parseNswFdrXml(xml);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      district: 'Far North Coast',
      state: 'NSW',
      day: 'Today',
      rating: 'MODERATE',
      tomorrow: 'HIGH',
      fireBan: false,
    });
  });

  it('empty input yields no rows', () => {
    expect(parseNswFdrXml('')).toEqual([]);
  });
});


// Fixtures shaped from the live QLDTraffic payload fetched 14 Dec 2026
// (561 features; Closures 82, Lanes blocked 13, Lanes affected 334).
describe('normaliseQldTraffic closures filter', () => {
  const NOW = new Date('2026-12-14T05:00:00Z').getTime();
  const feat = (over: Record<string, unknown>) => ({
    properties: {
      id: 248797,
      event_type: 'Hazard',
      event_subtype: 'Road damage',
      impact: { direction: 'All directions', impact_type: 'Closures', impact_subtype: 'Road closed to all traffic' },
      duration: { start: '2017-09-06T09:39:00+10:00', end: null },
      event_priority: 'Low',
      description: 'Vehicle access is closed to all vehicles ',
      advice: 'Use alternative route',
      road_summary: {
        road_name: 'Duck Creek Road',
        locality: 'Cainbable / Kerry',
        local_government_area: 'Scenic Rim Regional',
        district: 'South Coast',
      },
      last_updated: '2026-12-13T02:09:51.186938+10:00',
      status: 'Published',
      ...over,
    },
    geometry: { type: 'MultiLineString', coordinates: [[[153.1, -28.1], [153.2, -28.2]]] },
  });

  it('keeps closures, plots first point, never maps an AWS level', () => {
    const [e] = normaliseQldTraffic({ features: [feat({})] }, NOW);
    expect(e.type).toBe('qld-traffic');
    expect(e.metadata.title).toBe('Duck Creek Road, Cainbable / Kerry');
    expect(e.metadata.impactType).toBe('Closures');
    expect(e.metadata.impactSubtype).toBe('Road closed to all traffic');
    expect(e.metadata.awsLevel).toBe('other');
    expect(e.metadata.attribution).toBe(QLD_TRAFFIC_ATTRIBUTION);
    expect(e.lat).toBeCloseTo(-28.1, 3);
    expect(e.lng).toBeCloseTo(153.1, 3);
  });

  it('keeps lanes blocked; drops lanes affected / no blockage / N/A', () => {
    const doc = {
      features: [
        feat({ id: 1, impact: { impact_type: 'Lanes blocked', impact_subtype: 'Lane blocked' } }),
        feat({ id: 2, impact: { impact_type: 'Lanes affected' } }),
        feat({ id: 3, impact: { impact_type: 'No blockage' } }),
        feat({ id: 4, impact: { impact_type: 'N/A' } }),
        feat({ id: 5, impact: null }),
      ],
    };
    const out = normaliseQldTraffic(doc, NOW);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('qld-traffic:1');
  });

  it('drops ended and stale (>90d un-updated) records', () => {
    const doc = {
      features: [
        feat({ id: 1, duration: { start: '2026-12-01T00:00:00+10:00', end: '2026-12-10T00:00:00+10:00' } }),
        feat({ id: 2, last_updated: '2026-08-01T00:00:00+10:00' }),
        feat({ id: 3, last_updated: null, duration: { start: '2026-12-01T00:00:00+10:00', end: null } }),
      ],
    };
    const out = normaliseQldTraffic(doc, NOW);
    expect(out.map((e) => e.id)).toEqual(['qld-traffic:3']);
  });
});
