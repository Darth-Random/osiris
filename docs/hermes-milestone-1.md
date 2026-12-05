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
  `GET /api/au-incidents` aggregates NSW RFS majorIncidents.json,
  VicEmergency osom-geojson.json, SA CFS CAP-AU Atom and the QLD QIT
  Plus dashboards (Toowoomba + 8 councils: imsBulletin, BOM warnings,
  QFD bushfire warnings, fire danger ratings), reusing the OSIRIS watch
  hook's URLs. Entities follow the SED unified Entity model
  (`id, type, lat, lng, altitude?, source, metadata, lastUpdated`),
  styled on the globe by AWS severity (Advice blue `#2E86FF`, Watch and
  Act amber `#FFC107`, Emergency Warning red `#E53935`, unclassified
  grey). The layer has a panel toggle (HAZARD group in the layer panel,
  key `au_incidents`, on by default) and shows per-feed freshness
  (LIVE / STALE / FAILED + age + count). SA CFS entries carry no
  coordinates in the feed, so they are listed in the panel rather than
  plotted. QLD fire danger ratings are returned alongside, not as
  entities.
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
- **SA CFS is panel-listed, not geocoded:** the CAP feed has no
  coordinates. Place-name geocoding (via the built-in place list) is a
  follow-up.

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

## Open items

- Visual browser check: globe renders, entities plot in AWS colours,
  rain toggle and scene-mode buttons work in a real browser.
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
6. SA CFS place-name geocoding; then full MapLibre removal.
7. Cesium ion terrain decision (self-host vs ion).
