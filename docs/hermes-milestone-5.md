# HERMES Milestone 5 — corridor depth (Option B)

14 Dec 2026. Branch `hermes/milestone-5-corridor-depth` from master
(M4 merged, c743c3e). Dan's decision 14 Dec: "Wire QLD now, I'll
register NSW+VIC keys." Scoping and feed verification:
`~/workspace/proactivity/hermes-milestone-5-scoping-2026-12-14.md` and
`hermes-m5-corridor-feed-verification-2026-12-14.md` (Dan's workspace,
not in repo).

## Batch 1 — QLDTraffic closures (this branch)

Verified live 14 Dec 2026 (one fetch): `GET
api.qldtraffic.qld.gov.au/v2/events` — GeoJSON, HTTP 200, 2.82 MB, 561
features, geometry on every feature. `impact.impact_type`: Closures
82, Lanes blocked 13, Lanes affected 334, Road restricted 43, No
blockage 24, N/A 65. CC BY 4.0 (TMR); attribution shown in panel.

- **Normaliser** `normaliseQldTraffic` (`src/lib/au-incidents.ts`):
  closures + lanes blocked only; drops records whose duration has
  ended or whose `last_updated` is >90 days old (stale long-term
  records persist for years — oldest start 2017). Live payload →
  85 entities, all plotted. Traffic is never mapped to an AWS level
  (`awsLevel: 'other'`); marker colour/subtitle come from impact
  (orange closures, amber lanes blocked) in the viewer.
- **Route** (`src/app/api/au-incidents/route.ts`): `qld_traffic` feed
  status; 10-min server cache (2.8 MB payload, TasALERT pattern),
  stale-on-failure. Key: `QLD_TRAFFIC_API_KEY` env override, falling
  back to TMR's official public key from API spec v1.10 (globally
  limited 100 req/min). Errors never echo the key-bearing URL.
- **Viewer**: "QLDTraffic closures" feed row + CC BY attribution line;
  detail line shows event type + advice + council.
- **Tests**: 3 new normaliser tests (fixtures shaped from the live
  payload); suite 1,986 passed, 27 skipped, 2 pre-existing failures
  in `src/app/api/cctv/proxy/route.test.ts` (also failing on master).
  Typecheck clean; eslint 9 problems, all pre-existing on master.

## Pending

- **NSW Live Traffic Hazards** — highest corridor value; needs Dan's
  free TfNSW Open Data Hub registration + app (`Authorization: apikey`,
  60k calls/day, CC BY). Wire incident/fire/flood + regional-LGA
  endpoints once keyed.
- **VIC Unplanned Disruptions v3** — needs Dan's Transport Victoria
  portal account (2FA authenticator; `KeyId` header, CC BY 4.0).
  Parent–child JSON; filter tow-truck records.
- **SA Traffic** — keyless ArcGIS, metro-Adelaide-weighted (7+7
  records live); Dan's decision pending on including it labelled
  metro-weighted or skipping until a regional feed is verified.
- Dan emailing TMR for a registered QLDTraffic key (own key preferable
  to the shared public key long-term) — not a blocker.

## Not verified

- On-device rendering (Dan pulls the branch on the tablet, runs,
  confirms closure markers + attribution). Production build not run
  in batch 1 (typecheck + tests + live-payload normaliser run only).
- QLDTraffic refresh cadence upstream (per-record `last_updated` only);
  10-min poll assumed sufficient.
