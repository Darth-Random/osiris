# HERMES — Milestone 1: CesiumJS engine + Australian Tier 1 incident layer

Branch: `hermes/milestone-1-cesiumjs-au-tier1`
Upstream: `simplifaisoul/osiris` (MIT), fork `Darth-Random/osiris`.

## What works

- **CesiumJS is the sole map engine.** The main page renders
  `HermesViewer` (a CesiumJS globe) instead of the MapLibre `OsirisMap`.
  MapLibre is no longer in the viewer path. 3D / 2D / 2.5D Columbus views
  switch at runtime from the in-viewer control.
- **No Cesium ion in the critical path.** No ion token is set; the viewer
  passes explicit providers — OpenStreetMap imagery
  (`UrlTemplateImageryProvider`, © OpenStreetMap contributors) and
  ellipsoid terrain. CesiumJS itself is self-hosted: `npm install cesium`
  + `tools/prepare-cesium-assets.mjs` (predev/prebuild) stages the UMD
  build, Workers, Assets, Widgets and ThirdParty under
  `public/vendor/cesium/<version>/`; the viewer loads them from this app.
- **Australian Tier 1 incident layer** — new API route
  `GET /api/au-incidents` aggregates seven feeds: NSW RFS
  majorIncidents.json, VicEmergency osom-geojson.json, SA CFS CAP-AU
  Atom, the QLD QIT Plus dashboards (Toowoomba + 8 councils:
  imsBulletin, BOM warnings, QFD bushfire warnings, fire danger
  ratings), WA DFES warnings + incidents, TasALERT, and NSW SES via
  HazardWatch (added 5 Dec 2026 — see "Feed expansion" below).
  Entities follow the SED unified Entity model
  (`id, type, lat, lng, altitude?, source, metadata, lastUpdated`),
  styled on the globe by AWS severity (Advice blue `#2E86FF`, Watch and
  Act amber `#FFC107`, Emergency Warning red `#E53935`, unclassified
  grey). The layer has a panel toggle (HAZARD group in the layer panel,
  key `au_incidents`, on by default) and shows per-feed freshness
  (LIVE / STALE / FAILED + age + count). SA CFS entries are plotted:
  the CAP feed carries a `<circle>` point on every entry (found 5 Dec
  2026 — the feed was wrongly believed to carry no coordinates).
  QLD fire danger ratings are returned alongside, not as entities.
- **RainViewer radar as a Cesium imagery layer**, via the existing
  `/api/rain` route (latest frame, `UrlTemplateImageryProvider`,
  alpha 0.55), toggled by the existing `rain` layer key.
- **HUD / SED guard rails kept:** header status bar, Zulu clock, layer
  and entity counts and the tool dock all still come from the existing
  page shell; the viewer keeps the same `onReady` / `flyToLocation` /
  `onMouseCoords` / `onViewStateChange` / `onMapCenter` contract the
  MapLibre viewer provided, so search fly-to and the splash still work.

## What is stubbed (not ported in milestone 1)

- All other OSIRIS layers (flights, maritime, satellites, CCTV, live
  news, earthquakes, fires, severe weather, threat, network, transit,
  clouds, wind, terrain). Their toggles remain in the layer panel but
  have no map effect until ported, in AU-EM value order (HAZARD first:
  FIRMS / USGS / EONET, then WEATHER radar and wind). Their data fetching
  in `page.tsx` still runs; nothing renders it.
- OI globe bridge, drawing/AOI tools, lidar/terrain tools, directions
  and navigation overlays: MapLibre-coupled, inert in milestone 1.
  OI "locate" still works through `flyToLocation`.
- `maplibre-gl` and `react-map-gl` remain in `package.json` (installed
  but off the viewer path). Full removal waits until the last
  MapLibre-coupled component is ported or deleted; `OsirisMap.tsx` is
  retained in the tree but unimported.
- `tools/prepare-map-worker.mjs` still runs in predev/prebuild (harmless;
  remove with the MapLibre dependency).

## Decisions made

- **OSM imagery + ellipsoid terrain, no ion token** (sovereign capability:
  no foreign hosted service in the critical path). Ion terrain/imagery
  remains a follow-up decision, not a blocker.
- **Cesium UMD build via script tag** (not the ESM import): avoids
  Turbopack worker-bundling issues; workers/assets are served from this
  app. Versioned vendor path + `current.json` manifest mirrors the
  existing MapLibre worker precedent.
- **Vendor assets are generated, not committed:** `public/vendor/` is
  gitignored; `tools/prepare-cesium-assets.mjs` re-stages the Cesium
  build from `node_modules` on every `predev`/`prebuild`, so a fresh
  clone regenerates the 14 MB itself. This departs from the MapLibre
  worker precedent (committed upstream) because the GitHub API push
  route is text-only and cannot carry the vendor PNG/JPEG assets; the
  app does not depend on the committed copy.
- **One feed failure never fails the response:** `/api/au-incidents`
  returns 200 with per-feed statuses; a 5-minute server cache is served
  flagged stale if every feed is down.
- **Never guess an AWS level:** text mapping returns `other` when nothing
  matches; CAP severity is never mapped to an AWS level.
- **SA CFS coordinates — corrected 5 Dec 2026:** the CAP feed was
  believed to carry no coordinates, so SA was panel-listed. It does:
  every entry has `<area><circle>lat,lng 0.0</circle></area>`, so SA
  is plotted now (see "Feed expansion"). Place-name geocoding is no
  longer needed for SA.

## Verification — smoke test 5 Dec 2026 (dev server, localhost:3000)

- `npm install` — 550 packages added in 43 s; Cesium **1.148.1**
  installed; `node_modules/cesium/Build/Cesium/Cesium.js` present;
  prepare script staged 14 MB under `public/vendor/cesium/1.148.1/`
  (`current.json` manifest written).
- `npm run build` — passed (exit 0). Warnings only, pre-existing and
  unrelated to milestone 1 (geocoder/vision dynamic-filesystem tracing
  in the OI routes).
- Page `GET /` — HTTP 200. The viewer chunk serves and contains the
  HermesViewer + RainViewer code; no compile errors in the dev log.
  Cesium assets serve from the app: `current.json` 200,
  `Cesium.js` 200 (6.1 MB).
- `GET /api/au-incidents` — HTTP 200 in ~4.4 s, all four feeds `ok`:
  NSW RFS 32, VicEmergency 27, SA CFS 10, QLD 6 = **75 entities**;
  fire danger 2 rows (Darling Downs and Granite Belt Moderate, Sunday;
  Wide Bay and Burnett Moderate, Sunday). AWS levels: Advice 21, Watch
  and Act 2, other 52. 16 entities have no coordinates (10 SA CFS + 6
  QLD/BOM) and are panel-listed by design.
- `GET /api/rain` — HTTP 200 with live RainViewer frames (latest frame
  served); the viewer adds the latest frame as a Cesium imagery
  provider when the rain toggle is on.
- Scene-mode switching is wired in code (`morphTo3D` / `morphTo2D` /
  `morphToColumbusView`, 1.5 s transitions, in-viewer buttons).
- **VicEmergency AWS mapping — CALIBRATED at smoke test.** Live
  warning features carry the level in `sourceTitle` (also `name`):
  "Advice" / "Watch & Act" / "Emergency Warning". The three live
  warnings mapped correctly: Advice ×2, Watch & Act ×1 (the `&` →
  "and" normalisation in `levelFromText` was needed for "Watch & Act").
  `cap.severity` ("Minor"/"Moderate") and `status` are flood severity,
  never an AWS level. Incidents carry no AWS level and stay `other`.
  Raw candidate values are kept in metadata for audit.
- **SA CFS CAP fields — fixed at smoke test.** The feed is Atom with an
  embedded CAP document inside each entry's `<content>`; there are no
  `cap:*` sibling elements, so the original rss-parser custom fields
  returned nulls. CAP fields are now read from the embedded XML:
  live values `capSeverity: "Unknown"` ×10, `capEvent: Fire` ×5,
  `Grass Fire` ×4, `Structure Fire` ×1. CAP severity is metadata only,
  never an AWS level.
- **RFS `category` values — verified live:** categories "Advice",
  "Watch and Act" map through the substring matcher; 17 Advice, 1 Watch
  and Act, 14 other (incidents without an AWS category).
- Not verified in this run (no browser available to this agent): the
  globe actually drawing in a real browser, entities visibly plotting,
  and the rain/scene-mode toggles being clicked. Server-side evidence
  above is green; a visual check in a browser is the remaining
  confirmation.

## Visual check fix — 5 Dec 2026 (headless Chromium)

**Root cause — the Viewer `imageryProvider` option no longer exists.**
CesiumJS **1.107 removed the Viewer's `imageryProvider` option**
(deprecated in 1.104; CHANGES.md: "Use `options.baseLayer` instead").
In the shipped 1.148 source (`Viewer` constructor,
`node_modules/cesium/Build/CesiumUnminified/Cesium.js` ~line 301149),
`options.imageryProvider` is read only to decide `baseLayer: false`
for the CesiumWidget — the imagery layer itself is added only from
`options.baseLayer`. The milestone-1 viewer passed the OSM provider
as `imageryProvider`, so it was constructed and discarded: the scene
had **zero imagery layers**, no tiles were ever requested, and the
globe rendered as a featureless disc (pure black in 3D, flat dark blue
in 2D). `options.terrainProvider` is still honoured, so terrain needed
no change. Proven with a minimal reproduction (standalone page with
the same Viewer options): `imageryProvider` mode → 0 imagery layers,
0 tile requests, solid blue disc; `addImageryProvider` mode → 1 layer,
59 tile requests, textured globe.

**Fix — `src/components/HermesViewer.tsx` (local, uncommitted):**
- Viewer options: `imageryProvider: new C.UrlTemplateImageryProvider(...)`
  replaced with `baseLayer: false` (explicitly suppresses the Cesium
  ion default world-imagery layer — passing nothing would silently
  create it; `C.Ion.defaultAccessToken = undefined` remains). The OSM
  provider is now attached after construction:
  `viewer.imageryLayers.addImageryProvider(new C.UrlTemplateImageryProvider({ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', credit: '© OpenStreetMap contributors', maximumLevel: 19 }))`.
  A comment in the file records the 1.104 deprecation / 1.107 removal.
- **Second bug fixed in the same file:** the scene-mode control
  (3D/2D/2.5D buttons, `top-3`) sat under the page status bar
  (`z-[200]`) — Playwright hit-testing proved the SUPPORT span
  intercepted pointer events there, so the buttons rendered but could
  not be clicked. Moved to `top-16`; verified clickable (button box
  y=69 after the move).
- No ion token in the critical path; OSM imagery + ellipsoid terrain
  unchanged; vendor assets stay generated-not-committed.

**Verification — full-app run, production build, headless Chromium
(5 Dec 2026, `~/workspace/hermes-render-test/verify-app.js`):**
- 3D: textured globe, close-up over South-East Queensland (Toowoomba,
  Brisbane, Gold Coast, Sunshine Coast) with AU incident markers
  plotted and labelled; panel **"67 on globe"**; all four feeds LIVE;
  **40 OSM tile requests, 40 fulfilled, 0 missing**.
- 2D (viewer morph): flat textured world map, panel still **"67 on
  globe"**; after the page bottom-bar 2D click still **"67 on globe"**,
  **54 tile requests total, 54 fulfilled, 0 missing, no page errors**.
- Screenshots: `~/workspace/hermes-render-test/verify-3d.png`,
  `verify-2d.png`.
- **Test-environment caveat (verification only, not the app):** the
  sandbox's headless Chromium cannot complete external fetches, and
  OSM has blocked this egress IP for tile-usage-policy violation
  (tripped by the test barrage — it now returns a 6725-byte block
  image); Carto basemaps return an API-key placeholder and Wikimedia
  tiles 403 for external use. Tile bytes were therefore served from a
  local mirror of real OpenTopoMap tiles (47 Australia-view tiles,
  all verified loadable) with a live OpenTopoMap fallback; the app
  code still requests the real OSM URL — only the transport was stood
  in for. On a machine with real internet (Dan's Surface) the real
  OSM tiles should load directly.
- **"2D drops markers" — explained, not a 2D bug:** the panel reads
  "0 on globe" only when `/api/au-incidents` returns no
  coordinate-bearing entities (feeds failed at that moment). The page
  bottom-bar 2D button only sets `mapProjection` state, which
  HermesViewer never receives — it does not touch Cesium. Markers
  persist through every mode change when the feeds are live.
- **Feeds FAILED on re-poll — still open, environmental, separate
  from this fix:** `/api/au-incidents` intermittently returns
  RFS/VIC/CFS as `failed` (`TimeoutError: The operation was aborted
  due to timeout`, 15 s `AbortSignal.timeout`) while direct curl to the
  same upstreams at the same time returns 200 in 5.7–9.2 s — the
  sandbox egress proxy is slow and 15 concurrent fetches push some
  past 15 s. Follow-ups: stagger client poll vs server TTL,
  serve-stale-while-revalidate, and report QLD `failed` when zero
  councils succeed (`fetchQld` currently returns `ok` with count 0
  even when all nine council fetches fail).
- The temporary `window.__hermesViewer` debug hook and the minimal
  reproduction page (`public/minimal-repro.html`) were removed after
  verification; the final build contains neither.

## Open items

- Visual browser check: **headless verification now done** (see "Visual
  check fix" above — textured globe + markers in 3D and 2D). Remaining:
  final on-Surface confirmation with real OSM tiles.
- **RFS `category` values** — verified live at smoke test (see above).

## Next

1. Vic AWS mapping calibrated at smoke test (done 5 Dec 2026 — see
   Verification above). RFS mapping verified live the same day.
2. BOM warnings + BOM radar (access route: BOM CAP/JSON feeds, not page
   scraping — bom.gov.au blocks scraping).
3. AFDRS source (state fire agencies / BOM).
4. NJCOP access decision (stakeholder-gated COP — see
   `~/workspace/osiris/layers-inventory.md`).
5. Port OSIRIS layers in AU-EM value order (HAZARD first).
6. Full MapLibre removal (SA CFS geocoding is done — the feed carries
   coordinates; see "Feed expansion").
7. Cesium ion terrain decision (self-host vs ion).

## Markers only — labels off (5 Dec 2026, after the first on-Surface render)

Dan's rule, now a viewer-wide design principle (also recorded in
`~/workspace/osiris/layers-inventory.md`, principle 4): each active
layer shows only a colour-coded marker for its incident or interaction
type — no permanent labels, which occlude the map. Detail comes on
hover (tooltip) or click (detail panel).

Change (`src/components/HermesViewer.tsx`, local, uncommitted):
- The permanent `label` on every AU incident entity is removed; the
  colour-coded point (AWS level, white outline) is all that plots.
- Hover: the canvas mousemove handler picks the entity under the cursor
  and shows a tooltip beside it (colour dot + title, level · source ·
  updated, "CLICK FOR DETAIL"); cursor becomes a pointer over a marker,
  tooltip clears on mouseleave or when the data refreshes.
- Click is unchanged: the app's own detail panel (level · source ·
  updated, source link). The built-in Cesium info box is now off
  (`infoBox: false`) — it was redundant with the app panel and its
  sandboxed iframe errored in the console; its `description` HTML and
  the now-unused `escapeHtml` helper are removed.
- Applies to every layer as it is ported, not just the AU Tier 1 layer.

Verification (headless Chromium, production build, 5 Dec 2026):
- 65 on globe, all four feeds LIVE. **0 of 65 plotted entities carry a
  label** (checked programmatically); all 65 carry a point. Markers are
  colour-coded dots only — no permanent label text on the map.
- Hover over a marker shows the tooltip beside the cursor (title, level,
  source, updated, "CLICK FOR DETAIL"); canvas cursor is `pointer` over
  a marker. Click opens the app's detail panel (level · source ·
  updated, "Open source" link). No built-in Cesium info box in the DOM.
- Zero page errors; the sandboxed-InfoBox console errors are gone.
- 40 OSM tile requests, 40 fulfilled, 0 missing (via the local mirror;
  OSM blocks this VM's egress IP — the app still requests the real OSM
  URL). First run aborted with 0 entities: all three live feeds timed
  out in the sandbox and the route caches even a failed payload for
  5 min, so retries kept returning it until the TTL expired — a known
  follow-up (serve-stale-while-revalidate), not a blocker.
- Temporary probe hook removed; final hook-free build rebuilt and
  serving 200. Ready to push.

## Panel on demand — hidden by default (5 Dec 2026, after the on-Surface render)

Dan's report from the Surface: the AU panel was persistent and overlapped
the OSIRIS header. Change (`src/components/HermesViewer.tsx`, local,
uncommitted at time of writing): the panel is hidden by default and only a
compact toggle chip shows ("AU INCIDENTS · N on globe"). The full panel
opens on toggle click or on marker click (the detail panel lives inside
it); the × in the panel header closes it again. Clicking empty space
clears the selection only. The toggle and the panel sit at left-16 top-16:
top-16 puts them below the page status bar (the panel at top-3 overlapped
the OSIRIS header), and left-16 clears the 48 px left icon rail (z-50),
which at left-3 truncated the feed names ("SW RFS", "icEmergency").

Verification (headless Chromium, production build, 5 Dec 2026):
- Default view: toggle only ("AU INCIDENTS 57 on globe" in full, x=64),
  clickable across its full width (hit-test at the left edge and centre
  both return the button); full panel NOT in the DOM; header fully clear
  (header bottom 61, toggle top 64).
- Toggle click: full panel below the header, all four feeds LIVE, feed
  names in full, unplotted list in full, close × present; × closes it.
- Marker click opens the panel with the detail; hover tooltip unchanged.
- Zero page errors. Final check after the left-16 move: same results,
  feed names in full, rail clipping gone.
- Temporary probe hook removed; final hook-free build rebuilt and
  serving 200. Ready to push.

## Feed expansion — WA/TAS/NSW SES + SA coordinates + RFS detail (5 Dec 2026)

Research: `~/workspace/osiris/feed-research-2026-12-05.md` (live checks
5 Dec 2026, ~21:09–21:17 AEST). Dan approved "wire them in, WA first".
Implemented in `src/lib/au-incidents.ts`, `src/app/api/au-incidents/route.ts`,
`src/components/HermesViewer.tsx` (three new FeedRows + a detail line in
the click panel). Seven feeds now; one dead feed still never fails the
response (15 s timeouts, 5-min server cache with stale-serve).

- **WA DFES (new Tier 1, first).** `GET
  https://api.emergency.wa.gov.au/v1/warnings` and
  `GET https://api.emergency.wa.gov.au/v1/incidents` — JSON, no key, no
  auth, CORS `*`. `/v1/events` (2.08 MB historical) is NOT polled.
  Warnings: AWS level from `warning-type`/`name` in plain words via
  `levelFromText` ("Bushfire Advice" / "Bushfire Watch and Act" /
  "Bushfire Emergency Warning"); `action-statement--type` (trend) and
  `cap-severity` (DFES severity wording) are metadata only, never a
  level. Incidents: no AWS level → `other`. Coordinates from the
  `geo-source` Point (warnings) or `location` lat/lng (incidents).
  Id prefix `wa:`, source `DFES WA`, type `wa-dfes`. Poll 5 min.
  Live-shape check (implementation): both endpoints return an envelope
  object (`{"warnings": [...]}` / `{"incidents": [...]}`), NOT a bare
  array — the normalisers unwrap it (a bare-array read would have
  returned zero entities). 14 warnings, 91 incidents live at check.
- **TasALERT (new Tier 1, second).** `GET
  https://alert.tas.gov.au/data/data.geojson` — GeoJSON, no key.
  AWS level direct from `alertLevel` (already lowercase: advice /
  watch_and_act / emergency_warning; null → `other`, with
  `levelFromText(title)` as fallback). Coordinates from the Point in
  the GeometryCollection (`firstPoint` handles it). Fields live under
  `properties` (top-level reads fall back to the feature itself).
  Id prefix `tas:`, source `TasALERT`, type `tas-alert`. 16.6 MB per
  fetch, no gzip observed — polled at 10 min (own module-level TTL),
  not 5, with conditional GET (`If-Modified-Since` from the last
  `Last-Modified`; 304 reuses the entities). A failed refresh serves
  the last good Tasmanian payload as `stale` instead of dropping TAS.
- **NSW SES via HazardWatch (new Tier 1, third).** `GET
  https://hazardwatch.gov.au/app-api/alerts` — JSON, no key. Response:
  `{"alerts": [...], "geojson": {"type": "FeatureCollection",
  "features": [...]}}`; the GeoJSON feature links to its alert by
  `properties.alertIdentifier` and carries a warning-area Polygon +
  Point. AWS level direct from
  `info.parameter["AustralianWarningSystem:WarningLevel"]`, fallback
  `levelFromText(headline)`; CAP severity is flood severity, metadata
  only. Id prefix `ses:`, source `NSW SES`, type `nsw-ses`. Poll 5 min.
- **SA CFS coordinate fix (no new feed).** The CAP feed carries
  `<area><circle>lat,lng 0.0</circle></area>` on every entry — the
  normaliser never read `<area>`, so SA was panel-listed only. The
  circle centroid is now extracted as lat/lng (radius 0.0 everywhere:
  treated as a point, never drawn). The `Status` parameter
  (Going/Controlled/Safe) is also picked up into metadata.
  `WarningLevel` ("Incident") and CAP severity ("Unknown") stay
  non-levels.
- **RFS description parsing (no new feed).** The `description` HTML
  the normaliser dropped is parsed into metadata — STATUS, TYPE, SIZE
  in ha, RESPONSIBLE AGENCY, COUNCIL AREA — and shown as a detail line
  in the click panel (status · fire type · size · agency). The RFS feed
  URL in the code was already the working one
  (`/feeds/majorIncidents.json`); unchanged.
- **No change:** VicEmergency /respond/ is the same osom feed;
  fires-near-me is the same RFS feed. hazarddashboards.com is a
  reference only (proprietary licence, 10-min delay, no coordinates) —
  not polled; its `/v1/feeds` catalogue and `/v1/status` are the
  cross-check for feed coverage and health.

Verification — done 5 Dec 2026, headless Chromium (Playwright +
local tile mirror; OSM blocked this VM's egress IP), production build,
script `~/workspace/hermes-render-test/verify-feeds.js` (temporary
`window.__hermesViewer` probe hook, removed and rebuilt after).

- **Build:** `npm run build` passes. (A first attempt produced a mixed
  `.next` tree — two builds writing concurrently, chunk 404s — resolved
  by `rm -rf .next` + clean rebuild. Note: the clean build's standalone
  output has no `.next/static` under `.next/standalone/`, so the
  documented `node .next/standalone/server.js` serves the page but 404s
  its JS/CSS; verification ran on `npm run start` instead, which serves
  from `.next` directly. Worth fixing or documenting before a Docker
  deploy, which copies `.next/standalone`.)
- **API `/api/au-incidents`:** all seven feeds `ok` on the green rounds
  (e.g. 11:51 UTC: 199 entities — RFS 36, VIC 23, SA 10, QLD 4, WA 108,
  TAS 17, SES 1; 12:02 UTC: 192 entities, 188 plotted). Panel shows all
  seven rows LIVE with counts; "188 on globe" at the Australia view.
- **WA hover/click:** tooltip "Report of Smoke — PARKER RANGE RD |
  Other / unclassified · DFES WA · 05/12/2026, 2:20:06 am | CLICK FOR
  DETAIL", cursor pointer; click opens the panel with the WA detail
  ("… | Monitoring | Open source"), info box stays off.
- **RFS detail line:** click shows "Under control · Grass Fire · 0 ha ·
  Rural Fire Service" (parsed STATUS/TYPE/SIZE/AGENCY).
- **SA coordinates:** 9–10 CFS entities plotted (was 0 before the fix);
  unplotted list shrank to 4 (2 BOM + 2 QFD "Avoid Smoke" — which also
  proves the fireDetailed feed does carry them).
- **Levels spot-check:** WA warnings carry AWS levels from
  `warning-type`/`name` (Advice / Watch and Act / Emergency Warning);
  TAS from `alertLevel`; SES from the
  `AustralianWarningSystem:WarningLevel` parameter.
- **Screenshots** (`~/workspace/hermes-render-test/`):
  `feeds-australia.png` (textured globe, markers across all states),
  `feeds-panel.png` (seven LIVE rows + unplotted section),
  `feeds-hover-wa.png`, `feeds-click-wa.png`, `feeds-click-rfs.png`.
  OSM tiles 81/81 served, 0 missing.
- **Caveats (environment, not code):** the sandbox egress flakes in
  waves (`ERR_TUNNEL_CONNECTION_FAILED` in the browser, feed timeouts
  server-side). Two verification rounds caught degraded payloads and
  the route behaved as designed — honest FAILED per feed, TAS
  stale-served from its last good fetch, full recovery on the next
  poll. The page's `/api/geo` fly-to resolves the sandbox egress IP to
  Seattle and moves the camera off the Australia view; blocked in the
  test harness only, not a product issue. No PAGEERROR; the only
  console errors are the tunnel failures on the page's external calls.
