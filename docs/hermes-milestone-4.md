# HERMES Milestone 4 — state-feed depth (Option B)

13 Dec 2026. Branch `hermes/milestone-4-state-depth` from master
(M1–M3 consolidated, merge 304bda6).

## Decisions carried in

- **NT PFES — wait for the official endpoint.** Verification 13 Dec
  found the PFES incident map's public JSON files technically clean
  (GeoJSON, coordinates, `Alert Level`), but both carry "Please do not
  use, scrape or re-publish this file" and no licence; an official
  GeoJSON/CAP-AU endpoint is reportedly being built. Dan's call: do not
  wire it. NT remains the one jurisdiction with no Tier 1 coverage until
  the official endpoint lands.
- **QLD warnings gap — closed by evidence.** The QIT Plus
  `fireDetailed` payload HERMES already polls carries QFD state-level
  "Avoid Smoke" warnings (WARN-14471 Camooweal, WARN-14478 Helenvale,
  live 12 Dec) with AWS level direct. Geometry is null, so they
  panel-list rather than plot. No wire-in required.

## Option B scope — verification outcome

All three items were verified live on 13 Dec 2026 and found already
implemented in M1/M2; this milestone closes the remaining gaps
(tests, one unsurfaced field) rather than rebuilding working code.

1. **NSW fire danger ratings + total fire bans** — `fdrToban.xml`
   fetched live: HTTP 200, 7,849 bytes, 21 districts. Already wired:
   `parseNswFdrXml` → `FireDangerRow[]` (rating, tomorrow, fire-ban
   flag) → panel, alongside VIC and QLD rows.
2. **NSW RFS description parsing** — `majorIncidents.json` fetched
   live: HTTP 200, 73,601 bytes, 35 features. `parseRfsDescription`
   already extracts STATUS/TYPE/SIZE/RESPONSIBLE AGENCY/COUNCIL AREA
   into metadata; status/type/size/agency already shown in the click
   detail line. **Gap closed here:** council area was parsed but never
   displayed — now appended to the detail line.
3. **SA CFS Status parameter** — CAP-AU feed fetched live: HTTP 200,
   91,031 bytes, 28 entries, `Status` on all 28 (Controlled 14, Going
   8, Contained 3, Safe 3), `<circle>` point on entries. Already
   wired: route extracts the parameter, `normaliseCfs` keeps it in
   metadata, detail line shows it. CAP severity and `WarningLevel`
   ("Incident") are never mapped to an AWS level.

## Changes in this milestone

- `src/lib/au-incidents.test.ts` (new) — first tests for the Tier 1
  normalisers: RFS description extraction + null-on-missing, CFS
  Status/circle/AWS-from-title, NSW FDR XML parsing. Fixtures shaped
  from the live payloads above.
- `src/components/HermesViewer.tsx` — council area in detail line.
- This doc.

## Not verified

- On-Surface rendering of the council-area detail line (Dan pulls and
  verifies, as M3).
- Watch and Act / Emergency Warning values in NT `Alert Level`
  (no such event live; moot while NT is parked).
