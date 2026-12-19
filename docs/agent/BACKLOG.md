# Ordered backlog

Priorities and owners live here; the current snapshot is in [STATUS](STATUS.md).

## Account access (2026-12-19)

Keep password recovery separate from role and status management when
extending the account screen.

## Interface follow-up (2026-12-19)

Keep delayed draft saves in regression coverage for autosave, question
navigation and finishing an exam.

When changing question translations, check that editing the source without
updating its translation restores the bank warning in both languages.

When changing analytics filters, compare the daily trend with the formal
report using a mix of practice and tests. Keep zero scores distinct from
days without graded results.

Include settings, the last adaptive question and error recovery in the
desktop and mobile walkthrough when changing shared navigation.

## Learner AI allowance (2026-12-19)

Compare configured rates and usage against the provider invoice before
commercial use. Compare aggregate spending with both daily and calendar-month caps.
A 30-day purchase can span two calendar months.

## Essay grading and review (2026-12-19)

Check mobile navigation with long queues and mixed question types.
Validate short legitimate answers and near-copies in both languages with
the deployed provider. Reopen a large score change with a second admin
and compare the published result with the original rubric scores.

## Published scores after review (2026-12-17)

After rollout, compare a zeroed V2 answer across history, detail, overall
evaluation and the administrator report. Check the same set of sessions
when comparing percentages. Reopen a confirmed review before publication
and verify the second administrator cannot confirm twice in the UI.

## Document generation follow-up (2026-12-17)

After rollout, compare English and Vietnamese drafts from the same approved
demo source. Check the additional latency and provider cost when a copy-limit
violation triggers a second request.

## Packaging recovery (2026-11-25) — complete

- The sequential [Phase B baseline](freeze-logs/baseline-v2.md) and
  [final gates](freeze-logs/final-gates-v2.md) are recorded with saved logs and
  exit codes; exact-commit CI run `45597486074` was `success` (14/14 jobs). The
  historical pytest child exit-code capture limitation remains documented.
- The workspace/branch survey and the
  [detailed sync review](freeze-logs/phase0-large-sync-review.md) are complete;
  all 236 remaining paths were dispositioned with the stated binary/generated
  limitation and no import candidate.
- The [real UI review](freeze-logs/ui-review.md) is complete. Two stale-copy
  items await the D4 decision; no product copy, image snapshot or behavior was
  changed.
- The `ver1.3` set is **five** documents (Proposal, Architecture, Database,
  Code Standards, Technical Report) under `docs/submission/final`.
  [Verification](freeze-logs/doc-verify.md) records 61/79/76/17/18 pages, 148 XML
  assertions / 0 failures, 67-table traceability, the measured
  [FITAI specification](freeze-logs/doc-style-spec.md), 0 near-empty and 0
  overflow PDF pages, and 360 TOC/list entries with 0 mismatches against Word
  pagination. `npm run docs:verify-word` is the gate.
- 2026-11-26 baseline rebuild: the owner-confirmed baselines (Proposal v1.4,
  academic Architecture v1.2, Database v1.3, FITAI Code Standard v2.0 and FITAI
  AI Documentation v2.0) replaced the earlier attempt; the previous 81-file set
  is archived under `Archive/rejected-final-2-20261126/` with `MANIFEST.sha256`.
  The installed diagrams are the 11-page baseline TRD set, which already covers
  67 tables, 561 columns, 122 foreign keys and 28 migrations; the Proposal,
  Architecture and Database figures are byte-identical to the baseline, the
  Technical Report pipeline is the exact baseline media, and Code Standards has
  one new figure with no baseline source. The 13-page rebuilt ERD set is
  superseded. Evidence:
  [diagram audit](../submission/final/verification/diagram-audit.md),
  [focused inventory](freeze-logs/baseline-inventory-focused-20261126.md),
  [duplicate audit](freeze-logs/baseline-duplicates-20261126.md),
  [baseline selection](freeze-logs/baseline-selection-proposal-20261126.md),
  [doc verification](freeze-logs/doc-verify.md), `verification/diffs/` and
  `verification/figure-manifest.md`.
  Ten owner facts remain O1–O10 in Appendix A of every document. The final CI
  run
  [`45744571747`](https://github.com/nguyendodary/DBCAS/actions/runs/45744571747)
  passed all 14 jobs at `889e8bf`; the earlier run for `96f7af6` was canceled
  after the diagram fix. The diagram-restore head `5583013` passed all 14 jobs
  in run
  [`45763819399`](https://github.com/nguyendodary/DBCAS/actions/runs/45763819399).
- The stale practice count in `scripts/doc_facts.py` was corrected from
  `public_config()` and verified against the current public configuration
  without changing validators or application validation.
- Await the owner gates: D1 deletion of item 1 in the
  [cleanup proposal](freeze-logs/cleanup-proposal.md), D3 `develop2 → main`
  promotion, and D4 approval of external documents and the two copy fixes.
  No deletion, merge, remote ref change or product snapshot change was made.

## Accepted freeze work (2026-11-24)

T1–T8 are accepted architecture-freeze changes, one commit each (`efb15e1`,
`59a41df`, `39f1d36`, `25ac1b3`, `2b0641a`, `ac74ed1`, `3a16152`, `974b92b`):
upload-limit alignment, full i18n, AI adaptive mode 2, AI candidate queue,
mixed AI question types, mode UI + AI badge, DML state grading, and default
Free/Pro UI gating. T9 records the freeze and verification in
[ARCHITECTURE_FREEZE.md](../ARCHITECTURE_FREEZE.md). No further feature is
accepted after the freeze commit.

## Owner-approved configuration change (2026-11-24)

After the freeze, the owner approved a configuration-only change so any
OpenAI-compatible LLM provider can be selected by editing `.env` alone. It
removes `OPENROUTER_*` and vendor-only guards/parameters, keeps one `LLM_*`
block, adds `npm run llm:check`, and retries optional request fields once
without them on 400/422. No generation logic, validator, grading, migration or
UI changed; see section 7.2 of [ARCHITECTURE_FREEZE.md](../ARCHITECTURE_FREEZE.md).

## Code freeze (2026-11-23)

`develop2` `333e8c4518c217eae1d1aaf65813bdb84b4e050b` is frozen: no further feature, table, migration, route or flag work for the synthetic demo submission. Phase B fixes #96, #97, #98 and #101-#105 are merged; [#107](https://github.com/nguyendodary/DBCAS/pull/107) tooling, [#100](https://github.com/nguyendodary/DBCAS/pull/100) submission documents, [#108](https://github.com/nguyendodary/DBCAS/pull/108) status snapshot and [#109](https://github.com/nguyendodary/DBCAS/pull/109) test-only flake fix are merged. The earlier 3x on `14ffdead` failed attempt 3 in `test_capability_peer_identity_and_replay` (base64url padding-only forgery); #109 makes the forgery deterministic with no production change. New 3x on `333e8c45`: [run `45192055379`](https://github.com/nguyendodary/DBCAS/actions/runs/45192055379) attempts 1-3 green, backend 1914. This docs-only snapshot is the last change before the 2026-11-24, owner-requested branch-integration pass: `feat/broker-runtime` (#80) was merged with fixes behind default-OFF `SANDBOX_BROKER`; three superseded branches were merged for history only. No new feature, table, migration, route or flag work was added. Production remains **HOLD**.

## Waiting for owner

1. **(a) Broker UNKNOWNs:** answer the remaining open questions in the [broker design](../sql-sandbox/broker/README.md) and [SQL sandbox UNKNOWNs](../sql-sandbox/07-unknowns.md) before PR-B writable execution. [#66](https://github.com/nguyendodary/DBCAS/issues/66) tracks the decision; [#69](https://github.com/nguyendodary/DBCAS/pull/69) is merged documentation only. The five B1 defaults are **approved by owner** ([owner decisions](../analysis/owner-decisions.md#owner-decisions--approved-2026-11-21-verbatim)); everything else stays **UNKNOWN — owner must confirm**.
2. **(b) Readiness edits — decided 2026-12-02:** `docs/pending-readiness-edits` (head `8bc95fb7ab423cba8583f092d64362cd6001838c`) was reviewed line by line and nothing was integrated: the PRs it lists as pending (#60-#62) are merged, and the OpenRouter flags it documents were removed by decision F05 in [DECISIONS-FINAL](../architecture/DECISIONS-FINAL.md). The branch is kept until the owner deletes it.
3. **(c) Local Docker inventory:** identify the local `dbcas-*` containers and volumes before any local Docker test; never delete or prune them blindly. Local inventory logs: `_review/merge-20261121/docker-containers-before.log` and `_review/merge-20261121/docker-volumes-before.log`.
4. **(d) Production gates (unchanged):** account-level provider ZDR and logging settings, now an operator decision outside the app ([deployment guide](../deployment-and-readiness.md)); Vietnamese rubric quality evaluation ([activation readiness](../activation-readiness-20261025.md)); gateway, rollback and monitoring rehearsal ([deployment guide](../deployment-and-readiness.md)). Phase 6 planning documents are not done. **UNKNOWN — owner must confirm**.

## Needs owner

5. [#67](https://github.com/nguyendodary/DBCAS/issues/67): Docker readiness timeout — fix merged in [#70](https://github.com/nguyendodary/DBCAS/pull/70); issue open for the owner to close after observing CI.
6. [#71](https://github.com/nguyendodary/DBCAS/issues/71): qa-1 `sandbox_busy` 503 on concurrent SQL load — flaky under load, cause **UNKNOWN — owner must confirm**; CI was red on attempt 1 and green on attempt 2 of [run 44792968574](https://github.com/nguyendodary/DBCAS/actions/runs/44792968574). Phase B analysis: `docs/analysis/qa1-sandbox-busy.md`.
7. [#55](https://github.com/nguyendodary/DBCAS/issues/55): Docker container-create timeouts.
8. Prioritize [bloat follow-ups](../sql-sandbox/05-bloat-candidates.md).
9. Inventory and approve cleanup of stale local images ([bloat candidates](../sql-sandbox/05-bloat-candidates.md)); do not prune blindly.
10. [#75](https://github.com/nguyendodary/DBCAS/pull/75): diagnostics-only PR is green after regenerating the route inventory. Collect the `sandbox_busy rejection` fields on the next #71 occurrence; see [STATUS](STATUS.md). May merge after owner review.
11. [#76](https://github.com/nguyendodary/DBCAS/pull/76): merged as `50f5724`; five defaults approved by owner; flag stays OFF by default.
12. [#80](https://github.com/nguyendodary/DBCAS/pull/80): closed for the demo scope, then merged on explicit owner request as part of the branch-integration pass; constrained runtime stays behind default-OFF `SANDBOX_BROKER`. #66 `docker.sock` remains a known limitation until the separately reviewed B2 cutover; writable execution through the broker is B3 and is not part of this merge.
13. [#89](https://github.com/nguyendodary/DBCAS/pull/89): seed snapshot — **skipped by owner**; its versioned snapshot path was replaced by [#111](https://github.com/nguyendodary/DBCAS/pull/111), so the stale branch was merged for history only. `docs/submission-final` (#99) was likewise superseded by [#100](https://github.com/nguyendodary/DBCAS/pull/100) and merged for history only. [#90](https://github.com/nguyendodary/DBCAS/pull/90): opt-in writable SQL — **merged as `986f992`**; flags OFF. [#91](https://github.com/nguyendodary/DBCAS/pull/91): runbook merged as `b54e0b6`.
14. [#93](https://github.com/nguyendodary/DBCAS/pull/93): Free/Pro **UI-only** simulation — **merged as `a9a3e25`**; `VITE_DEMO_FREE_PRO=false` by default, no backend route/migration/payment. 2026-12-02 (owner request): the simulation became interactive (checkout dialog with receipt, `/upgrade` plans page, `/admin/costs` sample cost report) and stays UI-only; the backend Free/Pro branches `feature/han` and `feature/truong-free-pro-costs` (migrations 090/091) were **not** integrated. 2026-12-05 (owner request): replaced by the plan API (`FREE_PRO_ENABLED`, default off) with a backend-signed plan kept in the browser; `/admin/costs` and the sample data were removed; still no migration or payment gateway. 2026-12-08 (owner request): superseded by item 33 (plans in the database, Free 10 sessions per month, `/admin/costs` back as a real report).
15. **Demo flake/tag:** [#94](https://github.com/nguyendodary/DBCAS/issues/94) `practice-flows` heading timeout — **UNKNOWN — owner must confirm**. Rehearsal: 3 full CI runs green on `78c340b` (PR #92 closed; `demo/rehearsal` merged for history only on 2026-11-24). Owner steps: enable `DBCAS_DEMO_PROFILE=writable,free-pro`, rehearse once, offline QA AI fallback, then `demo-v1` ([runbook](../demo/README.md)).
16. Remaining work in order: **B2 cutover** split the broker into its own service and remove the Docker CLI/socket from the API image/Compose (this is what closes [#66](https://github.com/nguyendodary/DBCAS/issues/66), which stays **open**); then **B3** writable execution after owner security approval; then warm pool, state grading, frontend.
17. Owner actions still pending: U6/U7/U8/U10 substrate, issuer/rotation, image digest, limits, U18 required checks, local `dbcas-*` inventory. Decided 2026-12-02: password recovery stays on the email reset link through Mailpit, not OTP (`nguyen/forget-password` not integrated; [#25](https://github.com/nguyendodary/DBCAS/pull/25) left untouched). Remaining [owner decisions](../analysis/owner-decisions.md) items are **UNKNOWN — owner must confirm**.
18. **Final release (owner-gated):** handover docs and the local tag `arch-freeze-v1.2` are ready; the annotated `v1.0-final` tag is still not created; on 2026-12-02 the owner authorized the `develop2 -> main` PR and its merge once CI and the acceptance checks pass. After owner approval, push the branch and tag, open the PR, update the Word TOC fields in the four `.docx` files, and rehearse the demo once with `DBCAS_DEMO_PROFILE=writable,free-pro`. Production stays **HOLD**.
19. **Branch cleanup (2026-11-24):** `feat/broker-runtime` merged with fixes as `23d4d65`; `demo/rehearsal` and `docs/submission-final` recorded as `aceb0d0` and `e541495`; `feat/demo-seed-snapshot` was already an ancestor of `develop2`. All four branches were deleted locally and on `origin`, and the broker worktree was removed. No new feature, table, migration, route or flag work was introduced by the integration.
20. **Branch consolidation (2026-12-02, owner request):** every local and remote branch was compared with `develop2`. Integrated: eight clean UI commits from `origin/frontend` (cherry-picked with authorship), plus ported parts of `c425d97`, `03b98c1` and `4b21b3b` (shared learner hero, assessment concept/difficulty pickers, light-theme landing title). Not integrated: `aba34de` and `8d98175` (remove existing features), `560911d` (unlocks out-of-order official tests), the backend Free/Pro and OTP branches (see items 14 and 17). The SMTP relay is probed before a reset request is accepted. No migration, table or API route was added. Branch deletion is left to the owner.
21. **Demo improvements (2026-12-02, owner request):** [#116](https://github.com/nguyendodary/DBCAS/pull/116) one review entry and one approval action; [#115](https://github.com/nguyendodary/DBCAS/pull/115) AI-official tests publish one score only after grading and the AI analysis, with a real-progress waiting screen, and the result view takes the session lock before the evaluation lock (a deadlock reproduced with the practice load gate); [#117](https://github.com/nguyendodary/DBCAS/pull/117) server-side question-bank paging (`X-Total-Count`) and a cold-start notice; this PR names learner-defined sessions by kind (test / practice / adaptive) and renders result-table MCQ options as tables. The Render demo branch `deploy/render-free` carries the evaluator `LLM_*` settings; `LLM_API_KEY` is a dashboard-only secret. Owner follow-ups: an external keep-alive pinger for the free host, an SMTP relay for password reset, and deleting merged branches.
22. **Render demo load test (2026-12-03, owner request, measurement only):** [report](../load-test-report.md) against `deploy/render-free` commit `8696854`; numbers in `docs/load-test/results/`. Full test flow is stable to 5 concurrent users, degrades at 10 and fails at 25; read-only dashboards 25/50/100. Both hard failures (full flow, concurrent SQL sandbox) were the instance exceeding 512 MB. Open for owner decision, not changed here: the startup check `validate_deployment_accounts` runs bcrypt for every account against three demo passwords (about 6 s of start-up per account on the free CPU; 204 accounts kept the API down for about 1 h 51 min after an OOM); the cause of the read-path 500s at 50–100 users is unconfirmed. Root causes are addressed by item 25.
23. **AI provider compatibility (2026-12-03):** optional request fields are now dropped one named field at a time, so structured output survives providers that reject `seed` (Mistral). SQL drafts still need the sandbox to verify fixtures and were not re-run against the real provider in this check.
24. **Error messages (2026-12-03):** every backend error code now has a vi/en message, guarded by a test; remaining code-review items that need owner decisions are listed in the session report.
25. **Stability fixes from the load test (2026-12-03, owner request):** (a) the start-up bcrypt scan runs once per database and is remembered in `system_setting`; outside development every password write (register, provisioning, reset, admin reset) refuses the published demo passwords (`password_publicly_known`), and a development start or seed clears the marker; (b) the shared SQL sandbox has a process-wide admission gate of 4 operations, so a busy sandbox answers 503 `sandbox_busy` with Retry-After instead of exhausting its 25 connections; (c) the practice bank catalog is cached and rebuilt only when a bank question or its tags change (0.9 s and 26 MB per start before); (d) a database pool timeout answers 503 `database_unavailable` instead of 500, and the SPA retries GET requests on 502/503/504; (e) the API image sets `MALLOC_ARENA_MAX=2`. (f) practice selection and the AI fallback no longer draw the four DML/DDL questions (graded on table state) unless the sandbox is writable with multi-statement scripts; before, the smoke test failed intermittently with `multiple_statements` when one was drawn. Measured locally at the Render limits (512 MB, 0.15 CPU): the full test flow that was OOM-killed at 25 users now runs 5/10/25 users without errors (peak 238 MiB); concurrent SQL peaks at 178 MiB instead of 365 MiB; a restart with 34 accounts takes 33 s instead of 175 s. `deploy/render-free` is unchanged; redeploying it (and its `start.sh` switching to `python -m app.init_db`) is an owner decision.
26. **Code review (2026-12-03):** worker step isolation, OAuth client closing and review 404 fixed; items needing owner decisions (real client IP behind proxies, admin social sign-in, admin password reset, session duration, refresh absolute lifetime, provisional practice scores) remain open.
27. **Session language (2026-12-04, owner request):** AI practice generation and the evaluator feedback (AI prompt and rule-based fallback) now follow the session locale, so an English session no longer receives Vietnamese generated questions or feedback; Vietnamese prompts and their hashes are unchanged. Still open, needs owner approval because it changes the `case-v2` template data: the deterministic template corpus used when no provider is configured or the bank cannot fill a request (`practice_corpus.py`, `practice_recipes.py`) exists only in Vietnamese and has no English translation.
28. **Admin light-theme contrast (2026-12-04, owner request):** admin page titles and descriptions sit directly on the `.page-photo` backdrop, and the light veil was 18 % white, so over the darkest photo pixels text fell to about 1.4:1. The light admin veil is now 95 % white (`--page-photo-veil`); `npm run ui:contrast` checks every text token over a black pixel under that veil (lowest now `text-faint` 5.82:1). Sign-in pages keep their 18 % veil because their text sits on opaque cards. `ui:contrast` is not part of CI.
29. **Code-review fixes (2026-12-04, owner request):** fixed with regression tests (`test_learner_practice.py`, `test_sandbox_gate.py`, `test_bank_catalog_cache.py`, `test_pr3b2_v1_official.py`, `BankControls`, `ReadRetry`, `ServerWakeNotice`, `PracticeEvaluation`, `ErrorCodeCoverage`): evaluation retry against a live lease on AI-official tests, bank paging past the end, the wake notice, untranslated sandbox errors, one SQL run per learner, DML/DDL questions in assessments on a read-only sandbox, table-state capture after a missing table, the first rubric-profile race, the essay progress stage and the grading-queue session label. Open, need owner decisions: (a) the maintenance thread runs up to four AI evaluations (about 90 s each with the 45 s provider timeout and one retry) before the next SQL grading and expiry sweep, so under load queued rows pass the 150 s stale limit and fall back to the rules; (b) an AI-official SQL answer that still cannot be graded after three attempts (about 90 s of sandbox outage) scores 0, also for infrastructure errors; (c) when the sandbox refuses the worker a slot, the grading loop stops for that tick; (d) admin and generation flows (`verify_sql`, fixture and generated-question validation) take separate gate slots for provision, execute and drop, so a busy sandbox can mark a valid question invalid, and nothing calls `cleanup_datasets()`, so a dataset whose drop failed stays in the sandbox database. Disposition for the 2026-12-04 demo release (owner delegated the decision; revisit before production): (a) accepted: it needs several concurrent submissions while the provider is slow, and the outcome is the labelled rule-based fallback, open to a learner review request; (b) accepted: a busy sandbox never spends a grading attempt (`grading_capacity` admits a job only when a slot is free), so only a real sandbox outage of about 90 s scores an AI-official SQL answer 0, marked `terminal_failure` and open to a review request; (c) not a defect: a refused job keeps its retry count and runs on the next 5 s tick; (d) accepted: administrator-only, reported as a validation problem the administrator can rerun, and the Render demo recreates its sandbox cluster on every boot, so a leaked dataset lasts at most until the next restart.
30. **Light theme readability (2026-12-04, owner request):** measured in the browser with pixel sampling behind each text box (light and dark, 1440 and 390 px). Root causes: the 2026-11-16 light-theme change made the page canvas white like the cards (cards and page merged, card borders 1.46:1) and turned the learner hero and landing into dark photo bands under only a 26-42 % overlay, so their light text fell to 2.5-3.4:1 over bright parts of the photo; form-control borders (`--border-strong`) were 2.05:1. Fixed at the light token layer (owner chose: keep the photo with a stronger overlay, darker secondary text and a grey canvas): overlay 58-66 %, `--bg` #f2f4f1 with the admin photo veil tinted to match, `--border-strong` 3.57:1 on white, `--text-muted`/`--text-subtle`/`--text-faint` 12.4/9.9/7.9:1 on white; the hero DEMO badge gets the card surface and the landing tagline a light colour (both were about 1:1 on the photo). Dark theme unchanged. `npm run ui:contrast` now also checks card-vs-page separation, control borders and light hero text over a measured bright photo pixel, and runs in CI (`frontend-static`). Follow-up (#136, owner decision 2026-12-04, released as `demo-release-20261204-3`): dark `--border-strong` #62666d (controls 1.77:1 to 3.30:1) and the dark hero subtitle on `--text-muted` (4.92:1 to 7.37:1). A second light-theme review (colours including oklch, opacity, placeholders, badges, hover, keyboard focus, admin tables, Chart.js tokens) found three spots, fixed in the light theme only: landing header icon buttons 1.23:1 to 10:1, landing title gradient end 1.8:1 to 10:1, and a 2px primary focus ring on inputs, selects and toggle chips (change against the unfocused state 1.35-2.56:1 to 5.5-5.9:1). Left as is by the owner: disabled buttons at 1.52:1 (exempt under WCAG 1.4.3). `npm run ui:contrast` checks all of these (211 pairs) and fails on the previous CSS.
31. **Render demo memory (2026-12-04, owner request):** the two OOMs on 2026-12-03 (06:28 and 08:26 local) came from the deliberate load test on `86968546`; none since `087b1ef`. Re-measured on the deployed image `087b1ef6` at 512 MB / 0.1 CPU against a copy of Neon, 5/10/25 users, a fresh database per run: full test flow 207-245 MiB, concurrent SQL 180-193 MiB (API 160-186 MiB, sandbox PostgreSQL 85-94 MiB in the same container), no OOM; at 25 users p95 is 24-31 s (CPU bound) and concurrent SQL answers 503 `sandbox_busy` by design. `MALLOC_ARENA_MAX=2` lowered the peaks to 187 and 177 MiB; owner decision: set it in the demo image (`deploy/render/Dockerfile` on `deploy/render-free`, released as `demo-release-20261204-2`). Not measured: concurrent calls to the real AI provider. Render logs (owner extract): `reason=no_model` from the prompt builder is by design (template prompts), and the provider's 422 for `seed` costs one quick retry per AI call (item 23); left as is: accepted risk (owner, 2026-12-04).
32. **Optional, later if needed (owner, 2026-12-04; not planned):** (a) Deploy the demo from `main` and delete `deploy/render-free`. Render findings: the Blueprint's branch cannot be changed in the dashboard (only an early-access API field); a service's branch can (Settings, Source; this starts a deploy); a Blueprint sync overwrites dashboard changes; deleting a service's tracked branch turns its auto-deploys off; free web services roll back only to the two most recent deploys; "Deploy a specific commit" turns auto-deploy off. A safe plan would turn Blueprint Auto Sync and auto-deploy off and deploy a CI-green `main` commit by hand. The release tags keep every deployed commit reachable. (b) Measure concurrent calls to the real AI provider on a local copy. AI evaluations run one at a time in the API's background thread (at most 4 per 5 s tick); parallel calls come from adaptive-test prefetch threads and administrator drafts. A draft plan of about 80 evaluations and up to 60 prefetches was estimated at about 0.5 USD (at most 1.4 USD) at the DeepSeek V4.1 Flash price on Mistral; Mistral publishes no rate-limit figures (see its admin rate-limit page). (c) The local folder holding the demo secrets (outside git, not in a cloud-synced folder) also grants Modify to a sandbox user group and two unknown accounts; tightening it is optional. (d) Disabled buttons at 1.52:1 in the light theme.
33. **Free/Pro in the database and AI cost report (2026-12-08, owner request, done):** `feature/truong-free-pro-costs` merged into `develop2` (#149) and `main` (#150, `c6897c89`); deployed as `demo-release-20261208` with Neon migrated to 090-092. Free: `FREE_MONTHLY_SESSION_LIMIT` (default 10) new sessions per Vietnam calendar month, enforced by the backend (403 `free_limit_reached`); Pro: 99,000 VND / 30 days, unlimited, unlocks Mode 2 (UI lock). Plans: `account.plan`, `account.pro_expires_at`, `pro_purchase` (092 adds `kind`, `cancelled_at`). Each provider call writes `operating_cost`; `/admin/costs` and `/api/v1/admin/financial-report` report revenue and costs. Open: Render has no `LLM_*_USD_PER_MILLION` prices, so AI calls are reported as unpriced; the submitted dossier v1.1 describes the earlier design and was intentionally not edited.
34. **AI generation fixes (2026-12-11, #151):** Mode 2 prompts named a fixed sample concept id, so generated questions for other concepts were rejected and replaced by bank questions; reasoning-model chunked answers were not read. Both fixed with regression tests; released to `main` in #153 (`27406f91`) and deployed as `demo-release-20261211` (`4a125f61`). The live smoke was read-only without sign-in, so Mode 2 AI generation has not been exercised on Render.
