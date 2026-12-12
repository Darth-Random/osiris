# HERMES — Milestone 3: HAZARD layers (FIRMS / USGS / EONET)

Branch: `hermes/milestone-3-hazard-layers` (off `hermes/milestone-2-bom-afdrs` @ c03c149)
Upstream: `simplifaisoul/osiris` (MIT), fork `Darth-Random/osiris`.

Dan's go-ahead: 9 Dec 2026 — "Let's move to the Hazrd layers" (16:35),
then an explicit confirmation at 17:36 to proceed with the Milestone 3
clone after the fresh clone failed a runtime execution-risk check during
the Stage 1 research pass. That confirmation covered the check; no files
were edited, built, tested or pushed before it.

## Stage 1 — research (9 Dec 2026, all live checks from the VM)

### Active Fires — NASA FIRMS: VERIFIED, no key

The inherited route `src/app/api/fires/route.ts` fetches FIRMS **public
CSV downloads** (not the keyed FIRMS API): Suomi NPP VIIRS C2 and MODIS
C6.1 global 24 h files. Live 9 Dec 2026:

- **MODIS C6.1: HTTP 200, ~300 KB, 3,928 rows**, acq_date 2026-12-08
  (3,745) and 2026-12-09 (183); 428 rows in the AU region
  (lat −45..−10, lng 110..155). Confidence is numeric 0–100 for MODIS.
  **Live, no key.**
- **VIIRS C2: HTTP 200 but header-only (112 bytes, 0 rows) on two
  checks.** Cause unconfirmed — VIIRS data is flowing generally, so
  this reads as a transient NRT gap for the Suomi NPP product file, not
  a dead URL. **The route is unaffected**: it tries VIIRS first, gets
  zero rows, and falls back to MODIS. The route records which source
  served the data and the panel surfaces it.
- The route also appends EONET volcanoes as `[VOLCANO]` entries
  (limit 50, category=volcanoes) and samples to ~2,000 points max.
- **Re-checked at build time (9 Dec, four verification runs): VIIRS
  still header-only; MODIS carried the layer every time** (1,996
  points served, see Verification). Still a NASA-side gap, not a code
  issue. NOAA-20/21 VIIRS products remain a possible later addition.

### Earthquakes — USGS M2.5+: VERIFIED, no key

Inherited route `src/app/api/earthquakes/route.ts`:
`https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson`
— **HTTP 200, 42 features** live 9 Dec 2026 (sample M4.4, 73 km SW of
Acajutla, El Salvador). Native severity = magnitude, depth, place,
time, tsunami flag, felt, alert. **No key.**

### Severe Weather — NASA EONET: VERIFIED, no key — per-category fetches

Inherited route `src/app/api/weather/route.ts` fetches EONET + NOAA/NWS
(US-only) + GDACS with a 3-min server cache. The unfiltered EONET call
(`limit=100`) returns **100 events — 95 wildfires, 3 severeStorms,
2 seaLakeIce** — so consuming `/api/weather` as-is gives a ~5-event
weather layer after the route skips wildfires and earthquakes. The
fix, as planned: **fetch EONET per-category direct from the viewer**
(severeStorms + seaLakeIce, two parallel fetches; EONET sends
`Access-Control-Allow-Origin: *`). Verified live 9 Dec 2026:
severeStorms **3**, seaLakeIce **34**. NWS and GDACS are out of scope
for this milestone and are not surfaced.

**Volcanoes stay fires-only.** They already surface as `[VOLCANO]`
entries in the fires layer; the weather fetcher skips the volcanoes
category (as it skips wildfires and earthquakes) to avoid duplication.
The panel note says so.

## What was implemented

### `src/lib/hazard.ts` (new — the AU Tier 1 module is untouched)

- `HazardEntity` follows the SED unified Entity model (`id, kind, lat,
  lng, source, metadata, lastUpdated`). lat/lng are non-null for these
  three layers — anything without coordinates is dropped, never
  panel-listed.
- **Native severity, never AWS levels:**
  - Fires: confidence — VIIRS words `high`/`nominal`/`low`; MODIS
    numeric 0–100 mapped ≥80 high, 30–79 nominal, <30 low; anything
    else `unknown`, never guessed. Colours: high `#FF6D00`, nominal
    `#FFC107`, low/unknown `#9E9E9E`. Metadata: brightness, FRP,
    satellite, instrument, day/night, acq date/time, FIRMS source
    (VIIRS vs MODIS).
  - Earthquakes: magnitude. Colours M<4 `#2E86FF`, 4–5 `#FFC107`,
    ≥5 `#E53935` (null → grey). Marker size scales with magnitude:
    `min(24, 8 + mag × 2)` px. Metadata: place, depth, time, tsunami
    flag, felt, USGS alert, link.
  - Severe weather (EONET): category severity — severeStorms `high`,
    seaLakeIce `medium`, anything else `low`. Colours high `#E53935`,
    medium `#FFC107`, low `#2E86FF`. Metadata: category, title, date,
    source URL. Geometry: the event's latest point geometry only;
    non-point geometries are dropped.
- Helpers: `hazardColor` / `hazardSize` (per-kind dispatch),
  `hazardSeverityLine` ("M4.4 · 10 km deep · USGS",
  "FRP 82.8 · MODIS · confidence 56"), `hazardDetailLine`
  (brightness / FIRMS source / acq date for fires; place / depth for
  quakes; category / date for weather).

### `src/components/HermesViewer.tsx`

- Three new fetchers on the existing 5-min poll, alongside `fetchAu`:
  `/api/fires` (via `normaliseFires`), `/api/earthquakes` (via
  `normaliseEarthquakes`), and the EONET per-category fetch above (via
  `normaliseEonet`). Per-feed status is kept independently — one dead
  feed never fails the panel; a failed feed is marked FAILED with its
  error and retried on the next poll. Fires with zero entities from
  both FIRMS sources is reported FAILED honestly, not silently empty.
- One `CustomDataSource` per layer (`hazard-fires`,
  `hazard-earthquakes`, `hazard-weather`); `show` is driven by the
  layer toggles. Markers only, no permanent labels (viewer-wide rule,
  5 Dec 2026). Hover tooltip and click detail reuse the existing
  handlers — `lookupEntity` now searches the hazard id map too, and
  the detail panel shows the native-severity line for hazard entities.
- **Panel section "HAZARD — GLOBAL (TIER 2)"** in the AU panel, below
  the AU feed rows: three `FeedRow`s (Active Fires — FIRMS,
  Earthquakes — USGS, Severe Weather — EONET) with LIVE/STALE/FAILED,
  counts and ages, plus a count of hazard points on the globe and the
  note: "Global Tier 2 feeds with native severity — not AWS levels.
  Fires coloured by confidence (NASA-FIRMS (MODIS)); earthquakes by
  magnitude; storms by category. Volcanoes show in the fires layer
  only." The FIRMS source in the note is the live one from the route.
- Props `firesVisible`, `earthquakesVisible`, `weatherVisible`.
  Defaults match the OSIRIS initial layer state: earthquakes on, fires
  and weather off (fires is the heavy layer at ~2,000 points).

### `src/app/page.tsx`

- Passes the three props from `activeLayers.fires` / `.earthquakes` /
  `.weather` into `HermesViewer`. No other page change. The inherited
  `/api/fires`, `/api/earthquakes`, `/api/weather` routes were consumed
  as-is and not touched.

## Verification

Done 9 Dec 2026 on the VM (fresh clone of c03c149, branch
`hermes/milestone-3-hazard-layers`).

- `npm run build` — clean, exit 0 (Compiled successfully in 19.3 s,
  59 pages; only the 3 pre-existing cctv-snapshot
  dynamic-filesystem warnings from milestones 1–2).
- Live route checks from the production server (node fetch, run 5
  pre-flight): **fires HTTP 200, total 1,996, source NASA-FIRMS
  (MODIS)**; **earthquakes HTTP 200, total 42**; **EONET severeStorms
  3, seaLakeIce 34**. VIIRS still header-only at build time — MODIS
  carried the layer.
- **Panel render, headless Chromium** (`verify-m3.js`, tile mirror as
  in milestones 1–2; screenshots in
  `~/workspace/hermes-render-test/`): the HAZARD section renders with
  all three feed rows, the "not AWS levels" note and the FIRMS source
  note. Across four runs (the sandbox egress flakes in waves — see
  caveats), **each layer rendered live in the browser at least once**:
  fires **1,964 entities, 0 labels**, show false (default off);
  earthquakes **42 entities, 0 labels**, show true (default on);
  weather **37 entities, 0 labels**, show false (default off). Panel
  rows went LIVE for fires + quakes (run 2) and weather (runs 4–5);
  the panel's hazard globe count matched the plotted sum each time
  (2,006 = 1,964 + 42; 37 weather-only).
- **Toggles:** LayerPanel HAZARD entries hide/show the datasources —
  fires false→true→false, weather false→true (runs 3–5).
- **Hover + click (run 5):** a weather marker, Tropical Cyclone
  Xavier (`eonet:EONET_26868`), hovered — tooltip "CLICK FOR DETAIL"
  present; clicked — detail panel shows the marker title. The shared
  hover/click handlers work on hazard entities.
- **AU Tier 1 unaffected:** 198–220 AU entities plotted in the same
  runs; no change to the AU module.
- **Caveats (environment, not code):** sandbox egress flakes in waves
  — in each run a different feed's server-side upstream fetch 500'd
  inside the browser while the same endpoint returned 200 via
  node/curl moments apart (run 1: all hazard 0; run 3: quakes 0;
  runs 4–5: fires + quakes 0). The panel reports the feed FAILED
  honestly and the next 5-min poll retries. The browser's direct
  EONET fetch also fails through the sandbox tunnel proxy, so the
  harness mirrors the real EONET payloads (fetched by node in
  pre-flight) through a route handler — on a machine with real
  internet (Dan's Surface) the browser loads EONET directly. One
  verification run was cut short by a runtime restart mid-run; the
  server was restarted and the run repeated to completion.
- Not verified here: on-Surface visual check by Dan (fetch, checkout,
  pull, install, build, start, localhost:3000) — same as milestones
  1–2.

## Open items (after this milestone)

- **M3.1 fix — FIRMS route, prepared 9 Dec evening, NOT yet pushed.**
  Dan's Surface check at ~19:03 showed Active Fires FAILED · 0 while
  quakes (40) and weather (37) were LIVE. Re-checked from the VM:
  FIRMS is up (MODIS 4,337 rows), but the route fetched VIIRS, then
  MODIS, then EONET volcanoes strictly in sequence, each with a 15 s
  timeout. VIIRS has been header-only all day, so every poll burned
  seconds on an empty file first, and the MODIS CSV alone takes 7–13 s
  to download — sequential route time was 11.9–13.6 s on good runs,
  so a slow poll can trip the MODIS timeout and surface as FAILED 0.
  Fix (in `src/app/api/fires/route.ts`, working copy only): all three
  fetches in parallel, 30 s timeout each. Verified on the VM:
  `/api/fires` 200, total 1,478, source NASA-FIRMS (MODIS), in
  8.0 / 3.5 / 1.5 s across three runs (was 13.5 / 11.9 / 13.6 s),
  same payload. Push only on Dan's say-so; then he re-pulls,
  rebuilds and re-checks the fires row on the Surface.
- FIRMS VIIRS still header-only 9 Dec — a NASA-side gap; MODIS
  carries the layer. Consider NOAA-20/21 VIIRS products as additional
  sources in a later pass.
- HAZARD routes have no stale-serve fallback: a failed upstream fetch
  is a 500 and the panel shows FAILED until the next 5-min poll. The
  AU route's stale-serve pattern (M1) could be ported to
  `/api/fires` / `/api/earthquakes` if the FAILED flashes matter.
- SA / WA / TAS / NT AFDRS — no clean public feed (M2).
- BOM via WMO Geneva (foreign-hosted mirror) — switch to a direct BOM
  CAP feed if one ever becomes public (M2).
- Standalone-server quirk (`.next/standalone/.next/static` missing
  after a clean rebuild); AU route caches a failed payload for 5 min;
  QLD can report OK with zero incidents (M1).
- Full MapLibre removal, Cesium ion decision, NJCOP — unchanged.
