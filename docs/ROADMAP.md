# Roadmap

**Status: MVP v1 (declared 2026-12-09). Audit engine development is stopped; no new features until the owner decides otherwise.**

## Current (production behaviour, do not change yet)
- 1 PageSpeed measurement per audit (mobile).
- `review_suggested` / `review_suggestion_reason`: automatic suggestion only (LCP > 20 s, score vs LCP mismatch, large change vs the previous audit).
- `needs_review` / `review_reason`: manual decision only.
- Goal for now: collect a larger number of audits before tuning anything.

## FUTURE (not implemented, do not build yet)
**Optional measurement mode**
- 3 PageSpeed measurements per site,
- median as the measured value,
- variability analysis between the measurements (feeds `review_suggested`).

Notes for when it is built: Google may return cached identical results for repeated calls (seen in a manual test), so measurements need spacing; keep it opt-in so the default stays 1 measurement.

## MVP v1 reference snapshot (2026-12-09)
Current results are the baseline. The database is NOT mass-recalculated and `run` is not started to refresh it: 42 audited firms (13 `linkaro`, 29 `local_verified`), average 70.0, grades A6 B19 C10 D6 E1 F0. Backups: `data/backup-before-measure-fix-*.sqlite` (before the measurement fixes) and `data/backup-before-import-*.sqlite`.

## Known limitations of the baseline
1. **Older audits have no real TTFB.** Before the fix, `server_time_s` was the duration of the whole fetch (DNS, robots.txt, the 2 s per-host limiter delay, body download), so every old value is at least ~2.1 s and is not a server response time. Audits made before the fix have no `server_time_basis: 'ttfb'` marker; scoring and findings ignore their `server_time_s`. It does not change the scores of firms that have a PageSpeed measurement.
2. **TTFB is filled in by later natural audits.** New audits store the real TTFB (request sent → response headers, without DNS, robots.txt, limiter wait or body download) with `server_time_basis: 'ttfb'`. Firms get it at their next scheduled re-audit (default after 30 days). No bulk re-audit is planned.
3. **DLM Hypnotherapy has an incomplete PageSpeed result.** Lighthouse returns no performance score for this site because it cannot determine LCP (4 measurements, FCP about 4.2 s, no API error). The result is marked not comparable (`comparable = false`) and the speed area is an estimate (score 45, grade D after the fix; it was 37 E when a missing score was stored as 0). A missing PageSpeed score is no longer stored as 0.

## LINKARO Growth Engine v2 (outside the frozen audit engine)
Status 2026-12-10: built and tested on an isolated copy, **not active in production** (migrations 018–020 held, flag `GROWTH_V2_ENABLED=false`). See `OVERNIGHT-GROWTH-V2-REPORT.md`.
1. Next: owner approval → apply 018–020 to production after a backup; production dry-run of `reevaluate --fetch` (no Brave).
2. Then: plug the v2 scorer into the candidate runner behind the flag; enable the persistent Brave counter.
3. Later (specs only): Facebook Business Discovery via the official Graph API, Claim your business, Tidyrow Pricing Engine (`docs/TIDYROW-PRICING-ENGINE-SPEC.md`). The Tidyrow audit method and the existing 70 audits stay unchanged.