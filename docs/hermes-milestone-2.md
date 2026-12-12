# HERMES — Milestone 2: BOM warnings + AFDRS fire danger

Branch: `hermes/milestone-2-bom-afdrs` (off `hermes/milestone-1-cesiumjs-au-tier1` @ 569dc3d)
Upstream: `simplifaisoul/osiris` (MIT), fork `Darth-Random/osiris`.

Dan's go-ahead: 9 Dec 2026 — "Proceed to Milestone 2, BOM and AFDRS inputs.
HAZARD layers to follow." HAZARD porting (FIRMS / USGS / EONET) is
explicitly OUT of scope here.

## Stage 1 — research (9 Dec 2026, all live checks from the VM)

### BOM warnings — VERIFIED, via the WMO CAP aggregator

- **Direct bom.gov.au is blocked:** `https://www.bom.gov.au/fwo/IDZ00054.warnings_land.xml`
  and the NSW equivalent both return **HTTP 403** (verified 9 Dec 2026).
  Scraping bom.gov.au is not a route.
- **Working route:** `https://severeweather.wmo.int/v2/cap-alerts/au-bom-en/rss.xml`
  — the WMO severe-weather hub republishing BOM's official CAP alerts.
  HTTP 200, ~315 KB, **500 items, 1–9 Dec 2026**, newest 9 Dec 06:31 UTC.
  Items: title (warning + forecast districts), description, pubDate, link
  to the full CAP XML, guid `AusBoM-<product>-<ISO>`.
- **CAP XML verified live** (sample: Severe Thunderstorm Warning, QLD):
  CAP 1.2, sender `CAP.Message@bom.gov.au`, `<info>` with category Met,
  event, urgency/severity/certainty "Unknown", effective/expires,
  headline, description, instruction, and `<area>` with `<areaDesc>` plus
  AMOC geocodes (`QLD_PW008` …). **No `<polygon>` and no `<circle>`** —
  BOM warnings cannot be plotted as points without a district-centroid
  lookup table, so they are **panel-listed** (lat/lng null), like the QLD
  BOM warnings in milestone 1.
- **AWS levels:** BOM warnings carry none — `awsLevel` is `'other'`,
  explicitly, never mapped. A BOM "Severe Thunderstorm Warning" is not
  an AWS warning, and milestone 1's "never guess a level" rule applies.
- **Window:** RSS is a rolling ~8-day list of 500. The normaliser keeps
  items published in the **last 72 h**, skips titles starting with
  "Cancellation", and dedupes by title keeping the newest (re-issues
  share a title). Live counts 9 Dec: 137 items ≤48 h (13 cancellations),
  203 ≤72 h. Known limitation: a cancelled warning's original still
  shows if inside the window — the RSS carries no per-item status.
- **Sovereignty trade-off (flagged, not hidden):** the feed is hosted by
  WMO in Geneva — foreign-hosted, but an intergovernmental public hub
  republishing BOM's own alerts, no key, no account, no commercial
  vendor, no lock-in. There is no Australian-hosted public CAP route
  (BOM 403s). If BOM ever publishes a direct public CAP feed, switch
  to it. The viewer links each warning to its CAP XML on the WMO hub.

### AFDRS fire danger ratings — VERIFIED for NSW + VIC, QLD partial

No single national AFDRS API exists; ratings are published per state by
the state fire agencies. What verified live 9 Dec 2026:

| State | Source | Result |
|---|---|---|
| NSW | `https://www.rfs.nsw.gov.au/feeds/fdrToban.xml` | **Live** — 21 districts, DangerLevelToday/Tomorrow + FireBanToday/Tomorrow. Today: 12 HIGH, 7 MODERATE, 2 EXTREME; 4 total fire bans. |
| VIC | VicEmergency osom-geojson top-level `properties.conditions` (`fdr` + `tfb` per district, today + `forecasts[]`) | **Live, no new fetch** — 9 districts. Cross-checked against the CFA RSS (`cfa.vic.gov.au/cfa/rssfeed/tfbfdrforecast_rss.xml`, also live): identical values. CFA RSS is the fallback, not polled. |
| QLD | QIT Plus `fireDangerRating` (Toowoomba dashboard, as in milestone 1) | **Partial, as before** — 2 districts only (Darling Downs and Granite Belt, Wide Bay and Burnett). Other councils' endpoints fail or return HTML. |
| SA | — | **Blocked.** CFS publishes an HTML ratings table only; no public machine-readable feed found. Third-party republishers (ozincidents, fireban.com.au) are not authoritative. |
| WA | — | **Blocked.** Emergency WA homepage is a JS shell; the DFES FAQ points to Emergency WA RSS/CAP feeds but the URLs are not discoverable from static HTML. DataQuoll notes SLIP access needs a free account + restricted group + Esri token (gated). |
| TAS / ACT / NT | — | Not covered in this milestone (no check run). |

Ratings are the AFDRS words (MODERATE / HIGH / EXTREME / CATASTROPHIC /
NO RATING). A total fire ban is a separate legal control and is carried
as its own flag, never folded into the rating.

**Viewer gap found in milestone 1:** `/api/au-incidents` returned
`fireDanger` but nothing in the viewer rendered it. Milestone 2 adds the
fire-danger section to the AU panel (see below) — otherwise the AFDRS
work would be invisible.

## What was implemented

### `src/lib/au-incidents.ts`

- `AuEntity.type` gains `'bom-cap'`.
- `normaliseBomCap(items, nowMs)` — 72 h window, skip "Cancellation*",
  dedupe by title (newest wins), newest first. Entity: id
  `bom-cap:<guid>`, lat/lng null, source "Bureau of Meteorology",
  metadata title / event (leading phrase of the title) / description /
  awsLevel `'other'` / url (CAP XML link).
- `FireDangerRow` — `{ district, day, rating, state: 'NSW'|'VIC'|'QLD',
  fireBan: boolean|null, tomorrow: string|null }`. `FDR_COLOR` — the
  AFDRS scale colours (Moderate green, High yellow, Extreme orange,
  Catastrophic red, No Rating grey).
- `parseNswFdrXml(xml)` — regex-parses fdrToban.xml districts.
- `normaliseVicFdr(doc)` — reads osom `properties.conditions`; today
  from `fdr`/`tfb`, tomorrow from the later `forecasts[]` entry.
  `tfb` "YES…" → ban true, "NO…" → false.
- `normaliseFireDanger` (QLD) now returns `FireDangerRow[]` (state
  'QLD', fireBan null — the feed carries no TFB field).

### `src/app/api/au-incidents/route.ts`

- New fetchers `fetchBom` (rss-parser over the WMO RSS) and
  `fetchNswFdr` (fdrToban.xml). `fetchVic` also returns the VIC fire
  danger rows from the same osom payload.
- `GET` aggregates nine feeds now (`bom`, `nsw_fdr` added to the feeds
  record). `fireDanger` combines QLD + VIC + NSW rows. Same resilience
  rules as milestone 1: one dead feed never fails the response; 5-min
  server cache with stale-serve when everything fails.

### `src/components/HermesViewer.tsx`

- Two new feed rows: "BOM warnings" and "NSW fire danger".
- **Fire danger section** in the AU panel (below the feed rows):
  "FIRE DANGER — AFDRS (TODAY)", grouped by state (NSW / VIC / QLD),
  scrollable; each row shows district, AFDRS-coloured dot + rating,
  tomorrow's rating as "→ …", and a red TFB badge when a total fire ban
  is in force. Footer notes SA / WA / TAS / NT / ACT are not covered.
- **Unplotted list sorting:** BOM warnings (~150, all unplotted) are
  sorted after the state warnings so they don't crowd them out.
- No change to markers: BOM warnings are panel-listed only; no new
  globe entities are plotted by this milestone (nothing new has
  coordinates).

## Verification

Done 9 Dec 2026 on the VM (fresh clone of 569dc3d, branch
`hermes/milestone-2-bom-afdrs`).

- `npm install` — 550 packages in 32 s. `npm run build` — clean
  (Compiled successfully, 59 pages; only the pre-existing geocoder/vision
  warnings from milestone 1).
- `GET /api/au-incidents` (production server, first live round) —
  HTTP 200 in 6.8 s, **all nine feeds ok**: RFS 33, VIC 26, SA CFS 21,
  QLD 3, WA 99, TAS 19, SES 1, **BOM 94**, **NSW FDR 21 rows**.
  296 entities (199 plotted, 97 panel-listed). BOM entities all
  `awsLevel: 'other'` as designed; sample titles are live warnings
  (Severe Thunderstorm Warning for Greater Brisbane and Surrounds;
  Extreme Fire Weather Warning for Ashburton Coast…).
  Fire danger 32 rows: NSW 21 (12 HIGH, 7 MODERATE, 2 EXTREME, 4 TFB),
  VIC 9 (6 MODERATE, 3 HIGH, 0 TFB), QLD 2 (Moderate).
- **Panel render, headless Chromium** (`verify-m2.js`, tile mirror as in
  milestone 1): all nine feed rows LIVE; fire-danger section renders
  NSW 21 + VIC 9 + QLD 2 rows with tomorrow ratings and red TFB badges
  (4 NSW: Greater Sydney Region, Illawarra/Shoalhaven, Central Ranges,
  Lower Central West Plains); unplotted list shows state warnings first,
  then BOM warnings ("+ 91 more"); toggle reads "200 on globe".
  Screenshot: `~/workspace/hermes-render-test/m2-panel.png`.
  Follow-up check (`verify-m2-vic.js`) scrolled the section: VIC and
  QLD groups confirmed rendering; footer corrected (the NSW feed also
  carries the ACT district, so ACT is covered — footer now reads
  "SA / WA / TAS / NT not covered"). One round caught TasALERT FAILED
  (sandbox egress flake, same environmental caveat as milestone 1 —
  the route reports it honestly; the next round was green).
- **Caveats (environment, not code):** sandbox egress flakes in waves
  (tunnel failures in the browser console; OSM tiles served via the
  local mirror as in milestone 1). On a machine with real internet
  (Dan's Surface) the real OSM tiles load directly.
- Not verified here: on-Surface visual check by Dan (pull, build,
  start, localhost:3000) — same as milestone 1.

## Open items (after this milestone)

- SA / WA / TAS / ACT / NT fire danger — no clean public feed (see
  Stage 1). SA CFS HTML table only; WA Emergency WA RSS/CAP URLs not
  discoverable, SLIP gated; TAS/ACT/NT not checked.
- BOM via WMO is a foreign-hosted mirror — switch to a direct BOM CAP
  feed if one ever becomes public.
- BOM window is 72 h with cancellations excluded — a cancelled
  warning's original still shows inside the window.
- HAZARD layers next (FIRMS / USGS / EONET), per Dan's order.
- Full MapLibre removal, Cesium ion decision, NJCOP — unchanged from
  milestone 1.
