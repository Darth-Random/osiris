import { describe, it, expect } from 'vitest';
import { normaliseRfs, normaliseCfs, parseNswFdrXml } from './au-incidents';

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
