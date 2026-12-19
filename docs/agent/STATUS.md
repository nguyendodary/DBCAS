# Status snapshot

Date: 2026-12-19. Overwrite this snapshot when state changes; do not treat it as CI evidence.

Both exam runners keep reverted answers dirty while an earlier draft write
is pending. Revisiting a paper question retains its in-flight revision.

Question bank rows flag only missing or outdated translations. The editor
retains the original language and translation controls.

The admin trend includes published practice and tests. It shows a bar for
one graded day and a line for multiple days. Formal reports show earned
and possible points and the graded response count alongside the percentage.

Account administrators cannot reset another user’s password. Recovery uses
the account owner’s email link.

With plans enabled, Free learners receive 10 daily and 100 monthly AI credits.
Pro limits are 100 daily and 3,000 monthly. Usage survives plan changes. The provider reserves before each HTTP attempt, and the server
checks Pro access before starting AI generation. Payments remain simulated.

Public entry points, learner navigation, exam completion and review errors
now use a single control for each action in the same context. The learner
account menu contains Settings. On that page preferences appear in the body.

The admin review screen separates submissions and review requests. Compact
question rows keep the original question numbers, with manual grading
and result publication available from the selected submission.

Essay grading checks for prompt repetition before awarding credit. The rule
fallback no longer gives a minimum score for a nonempty answer. The admin
review queue supports per-criterion changes, including deviation registration.
See [local development](../local-development.md) for setup and test commands.

The review fix reads the currently published score version for history,
evidence, competency, evaluations and reporting. Review detail also exposes
the recorded confirmer so reopening the queue preserves the decision.
Deployment verification is still pending.

Document generation requests one fresh batch when the prompt, reference
answer or explanation copies too much source text. The second request
identifies the field without replaying the rejected output. Only a batch
that passes all original checks can be saved.

Recovery packaging is complete and the ver1.3 document set is committed; see
[PROGRESS](freeze-logs/PROGRESS.md). The
[Phase B baseline](freeze-logs/baseline-v2.md) and
[final gates](freeze-logs/final-gates-v2.md) record green local checks and an
exact-commit CI `success` for `d6df804` (14/14 jobs); the older pytest child
exit-code capture limitation is preserved without being silently turned into a
zero. E2E, practice, local smoke and QA ran sequentially in the isolated
worktree, which was then stopped without removing its volume.
The [Phase 0 review](freeze-logs/phase0-large-sync-review.md) disposes of all
236 remaining historical sync paths with a binary/generated-content limitation.
The [cleanup proposal](freeze-logs/cleanup-proposal.md) remains proposal-only;
no deletion was performed and item 1 awaits the owner's D1 decision.
The [real UI review](freeze-logs/ui-review.md) is complete with two D4-gated
copy findings and no product or image-snapshot change.
[Word verification](freeze-logs/doc-verify.md) records the **five** `ver1.3`
documents under `docs/submission/final` (62/79/75/14/15 pages). The condensed
generated set (20/22/40/12/13) was rejected and archived byte-for-byte to
`Archive/rejected-final-20261126/` (49 files + `MANIFEST.sha256`); the owner set
now consists of in-place revisions of the content-complete
`Documents/Final-ver1.3` baseline for Proposal, Architecture and Database, plus
the best surviving DBCAS Code Standards and Technical Report. The verifier
reports 148 assertions / 0 failures, the 67-table dictionary is traceable, the
SRS is no longer an owner document, and the baseline table is
[baseline-selection.md](freeze-logs/baseline-selection.md).
[Branch gates](freeze-logs/phase7-branch-gates.md) were checked without a merge;
D3 remains owner-gated.

Baseline: `develop2` architecture-freeze work through `974b92b` (T1–T8), after the earlier integration pass at `e541495`; final freeze commit and verified results are recorded in [ARCHITECTURE_FREEZE.md](../ARCHITECTURE_FREEZE.md). **Architecture freeze: no new feature, table, migration, route or flag work after the accepted T1–T9 set** (code freeze [`69e1e2f`](https://github.com/nguyendodary/DBCAS/commit/69e1e2f1273dc1870df71ad4f17936dfacdf5953)); the integration only lands work already prepared on stale branches. Handover docs and the local tag `arch-freeze-v1.2` were added on 2026-11-25; nothing was pushed. `main` [e7e432cefc2e21706ddfec96cfb8fa8b3b32b858](https://github.com/nguyendodary/DBCAS/commit/e7e432cefc2e21706ddfec96cfb8fa8b3b32b858), unchanged.

Production: **HOLD**; release prerequisites are in [BACKLOG](BACKLOG.md).

Public demo: tag `demo-release-20261211` (see Current state above). A short checklist for demo sessions is in [RUNBOOK](RUNBOOK.md#before-a-demo-session). Change it only for a real incident; deploy and rollback steps are in [RUNBOOK](RUNBOOK.md#render-demo-deploy-and-rollback).

## Current state (2026-12-11)

- `main` and `develop2` hold the same code. Latest releases: #150 (Free/Pro in the database and the AI cost report, `main` `c6897c89`) and #153 (the AI fixes of #151 and the README/docs update of #152, `main` `27406f91`).
- Public demo: tag `demo-release-20261211` (`deploy/render-free` `4a125f61` = `main` `27406f91` plus the Render files and `FREE_PRO_ENABLED: 'true'`); Neon carries migrations 090-092, unchanged by this release. Rollback target: `demo-release-20261208` (`64917ee2`; no database step).
- The defence demo runs on the local Docker stack; Render + Neon is the fallback.
- Production: **HOLD**.

## Last done

- Admin costs real AI pricing & charts (2026-12-12): configured Mistral `deepseek-v4-1-flash-1017` token rates (`$0.30/1M` input, `$1.20/1M` output, `$0.007/1M` cache hit), added token-based fallback pricing and daily/task breakdowns to `/api/v1/admin/financial-report`, removed the unknown-plan card/filter, renamed to AI cost with call/token totals, and added two Chart.js cost charts plus a month selector on `/admin/costs`.

- Admin documents select overlap fix (2026-12-12): prevented the CLO, concept, and question-type selects from overflowing and overlapping in the grounded-generation form (`AdminDocumentsPage.jsx`).
- Admin costs UI cleanup (2026-12-12): removed the unused Hosting cost card from `AdminCostsPage.jsx` (the API `/api/v1/admin/financial-report` remains unchanged).
- Repository layout cleanup (2026-12-12): moved `_content/expansion-20261024/` to `content/question-bank/`, added `content/README.md`, and updated `.gitignore` and script path defaults under `content/question-bank/` (historical `docs/qa/**` and `docs/agent/freeze-logs/**` records left untouched).

- Demo release 20261211 (2026-12-11, owner request): `main` `27406f91` (post-merge CI green) merged into `deploy/render-free` as `4a125f61` (differs from `main` only in `render.yaml`), tagged `demo-release-20261211`. No migration between the releases, so Neon was not changed; before the push Neon had no session in progress and no open grading job, and a backup was taken outside git. Both Render deployments reported `success` (static 03:45Z, API 03:47Z UTC). Read-only smoke without sign-in (owner rule: no test data on Neon): `/health` ok, `/readiness` ready (database and sandbox), static pages 200, `/api` rewrite works, `/api/v1/plan` and the admin financial report answer 401 without a token. Not checked live: Mode 2 AI generation after sign-in. Merged branches `fix/llm-concept-scope-reasoning` and `docs/project-status-20261211` and their worktrees were deleted with the owner's approval.
- AI fixes (2026-12-11, #151, found in the 2026-12-10 local rehearsal with a real provider): the Mode 2 generation prompt showed a fixed sample `concept_ids: [16]` that the provider copied, so every AI question for another concept failed the scope check and the learner silently got a bank question; the prompt now names the selected concept id. Reasoning models that return `message.content` as typed chunks (`thinking` + `text`) are read through their `text` chunks only, in the provider and in `npm run llm:check`. Regression tests in `backend/tests/test_ai_adaptive_practice.py` and `backend/tests/test_llm.py`. No migration or configuration change.
- README rewritten (2026-12-11): project overview, features, stack, Free/Pro as stored in the database, AI cost report, public demo and a documentation map; the old Free/Pro text (plan signed into the browser, no table) is gone.
- Free/Pro in the database and AI cost report (2026-12-08, owner request): `feature/truong-free-pro-costs` merged into `develop2` (#149, `8a925a81`) and released to `main` (#150, `c6897c89`). Free allows `FREE_MONTHLY_SESSION_LIMIT` (default 10) new sessions per Vietnam calendar month, Pro (99,000 VND / 30 days, simulated payment) is unlimited and unlocks Mode 2; plans live in `account.plan`, `account.pro_expires_at` and `pro_purchase` (migrations 090-092; 092 adds `kind` and `cancelled_at`); `/api/v1/plan` is database-backed and the browser plan token is gone. Every provider call writes an `operating_cost` row; `/admin/costs` and `GET /api/v1/admin/financial-report?month=YYYY-MM` report revenue, AI/hosting cost and unpriced calls. The E2E release server uses `FREE_MONTHLY_SESSION_LIMIT=1000`. Deployed as `demo-release-20261208` after a Neon backup and the 090-092 migrations; Render has no token prices set, so the report shows unpriced calls. The submitted dossier v1.1 was not edited.
- Interface text (2026-12-07): #147 localized adaptive titles and notices and corrected help and landing copy; released to `main` with #148 (`882f87ad`).
- Demo release 2026-12-05: Pro checkout and question stems (owner request).
  - **Live:** `deploy/render-free` `6419911e` (the merge of `main` `d27b75a8`) is live as tag `demo-release-20261205`. The rollback target is `demo-release-20261204-3` (`102207e5`).
  - **Done PRs:**
    - #140, Pro upgrade: learner screens carry no demo label. The checkout's card fields accept only the test card `4242 4242 4242 4242`; card data is checked in the browser and never sent, stored or logged. The receipt has no order ID.
    - #139: question stems show the requirement, rules, dataset, query and final question separately, with content unchanged.
    - #141: release of develop2 into `main`, carrying #138.
    - #142: RUNBOOK release record.
  - **Scope:** frontend only. Backend, migrations, Render settings and Neon are unchanged.
  - **CI:** green on every PR and on `main` (run 47446689419).
  - **Rehearsal** of the exact tree at 512 MB / 0.1 CPU against a copy of Neon: `/health` after 84 s, API smoke 29/29, checks of #139/#140 green, peak 161 MiB.
  - **Live deploys:** both Render deployments succeeded on 2026-12-04 (web 23:56:25Z, API 23:57:15Z).
  - **Live smoke** (owner-chosen, read-only, no practice session, every write except sign-in blocked):
    - API 15/15;
    - UI 24/24 on dashboard, exam, review and the Pro checkout, in light/desktop and dark/mobile.
  - No fresh Neon backup was taken before this deploy; the latest is the pre-deploy backup of 2026-12-04.
  - No payment gateway is connected.

- Demo release 3, theme contrast (2026-12-04, owner request): `deploy/render-free` `102207e5` (`main` `83e8b3f4`, CI run 47345625889 green) is live as tag `demo-release-20261204-3`; the rollback target is `demo-release-20261204-2` (`105e92ec`). Change: #136, CSS only (BACKLOG item 30): dark control borders 1.77:1 to 3.30:1 and dark hero subtitle 4.92:1 to 7.37:1; light landing header icons 1.23:1 to 10:1, landing title gradient end 1.8:1 to 10:1, and a 2px focus ring on inputs, selects and toggle chips. Backend, migrations and Render settings unchanged. Rehearsal of the exact tree at 512 MB / 0.1 CPU against a copy of Neon: `/health` after 72 s, API smoke 29/29, 157 MiB. Live: both Render deployments succeeded within 2 min, the served CSS (`index-lVKAUK7J.css`) is the rehearsal build, and the owner-chosen smoke without a practice flow passed 15/15 (sign-ins and read-only pages; no practice session created). Not merged into `main` yet: this documentation update (owner chose `develop2` only).
- Demo release 2, light theme (2026-12-04, owner request): `deploy/render-free` `105e92ec` (`main` `8a27fa5a`, CI run 47313502585 green) is live as tag `demo-release-20261204-2`; the rollback target is `demo-release-20261204` (`087b1ef6`). Changes since then: light-theme readability (#132, BACKLOG item 30; the dark theme is pixel-identical) and `MALLOC_ARENA_MAX=2` in the demo image (BACKLOG item 31). No migration and no Render setting changed. Rehearsal of the exact tree at 512 MB / 0.1 CPU against a copy of Neon: `/health` after 75 s, API smoke 29/29. Live: both Render deployments succeeded within 2 min, the API smoke passed 29/29 and the served CSS carries the new tokens. Afterwards, with the owner's approval and while the API was asleep with no database connection, Neon was restored from the pre-deploy backup of 2026-12-04 (4 accounts, 4 sessions, 28 migrations), which removed the two smoke sessions (ids 5 and 6); the state before the restore is kept in a second backup outside git. The API then woke in 64 s and reported ready.
- Demo release (2026-12-04, owner request): `deploy/render-free` `087b1ef6` (`main` `3d7d89c2`, CI run 47278929359 green, merged with the unchanged Render deploy files) is live on the Render free demo; the previous live commit was `86968546`. No migration changed (28/28 on Neon) and no Render setting or environment variable changed. Before the push: a Neon backup (`pg_dump`, kept outside git with the other demo secrets) and a rehearsal of the exact tree at the free limits (512 MB, 0.1 CPU) against a copy of Neon: first boot to `/health` 78 s (one bcrypt scan of the 4 accounts, then the marker), later boots 47 s, API smoke 25/25, peak 196 MiB. After the push both Render deployments reported success within about 2.5 min, and the live API smoke passed 29/29: health and readiness, the static site with its `/api` rewrite and SPA fallback, learner and administrator sign-in, a bank practice with an MCQ, a SQL run and an essay, the AI evaluation through the configured provider (no fallback, 17 s), administrator publication, the learner's result and the administrator pages; afterwards both queues were empty. The smoke left one published practice session (id 5) on a demo learner. Accepted risks: BACKLOG 29 (a), (b) and (d); free-plan sleep and cold starts; the 512 MB limit under heavy concurrent load (not re-measured since #124); the agent cannot read Render logs, so repeated errors there need a look in the Render dashboard.

- Bug fixes from a code review (2026-12-04, owner request): on an AI-official test, pressing Retry during the AI analysis replaced it with the rule-based fallback, which became the official essay score without any review; there a retry now leaves a leased provider analysis alone and the waiting screen offers Retry only after waiting expired or failed (practice keeps Retry as the way out of a hung provider). Also fixed: the question bank showed "no questions" after its last page emptied; the server wake notice appeared for any slow request, stayed up after a failed request and blocked header clicks; four sandbox error codes were untranslated; one learner could hold all four sandbox slots; adaptive and personalised assessments drew DML/DDL questions on a read-only sandbox; a missing table broke later table-state captures; two first publications of the same essay could collide on the rubric profile version; a learner-defined essay showed as "grading" for the whole analysis; the grading queue labelled every learner-defined session "practice". See BACKLOG item 29.
- Dependency audit (2026-12-04): `npm audit --audit-level=high` started failing on `develop2` after advisories GHSA-qm7q-q8h9-jg8q and GHSA-hrxw-jjj6-2g2j for `dompurify` <= 3.4.18, a transitive dependency of the documentation tools (`mermaid`, `@zenuml/core`). The root lockfile now resolves `dompurify` 3.5.1; no `package.json` range changed.
- Admin light-theme contrast (2026-12-04): page titles and descriptions on admin pages were hard to read over the photo backdrop (18 % white veil, worst case about 1.4:1). The light admin veil is now 95 % white and `scripts/check_contrast.mjs` checks text over it; verified on the dashboard, accounts and system pages of a local stack. See BACKLOG item 28.
- Session language (2026-12-04): an English session received Vietnamese AI practice questions and Vietnamese evaluation feedback, because the generation prompt, the evaluator prompt and the rule-based fallback were fixed to Vietnamese. All three now follow the session locale (a cumulative evaluation follows the learner's latest session), and English generated practice items are stored with `original_locale = en` without requiring a Vietnamese bank translation. Tests: `backend/tests/test_session_language_content.py` and `backend/tests/dn/test_practice_recovery.py`. The Vietnamese-only template corpus is BACKLOG item 27.
- AI question drafts (2026-12-03): admin candidate generation answered 502 `llm_invalid_response` on the Mistral demo. Mistral rejects only `seed` (422 `extra_forbidden`), but the provider retried without every optional field, including `response_format`, so the model returned a bare candidate instead of `{"questions": [...]}`. The retry now drops only the fields an error names (all of them once only when none is named), and the prompt states the wrapper. Reproduced 3/3 and fixed 4/4 against the real provider (MCQ/essay, vi/en); unit tests in `backend/tests/test_llm_provider_config.py`.
- Error translations (2026-12-03): 88 backend `AppError` codes had no `errors.*` key, so the UI showed "unknown error" (for example document upload limits, review workflow and AI practice availability). All now have en/vi text, and `frontend/src/test/ErrorCodeCoverage.test.js` fails when a raised code has no translation.
- Stability fixes (2026-12-03): root causes of the Render load-test failures fixed in code (BACKLOG item 25): one-time demo-password scan, SQL sandbox admission gate, cached bank catalog, 503 for pool timeouts with SPA read retries, `MALLOC_ARENA_MAX=2`. Local 512 MB / 0.15 CPU runs: full flow 25 users without errors (was OOM), restart 33 s (was 175 s). Not deployed.
- Code-review fixes (2026-12-03): the maintenance tick runs each housekeeping step in its own transaction, so one failure no longer stops grading and evaluation (`backend/tests/test_worker_isolation.py`); OAuth callbacks close their HTTP client; reading or requesting a review for another learner's session answers 404 like every other session route.
- Render demo load test (2026-12-03): [load-test report](../load-test-report.md) (Vietnamese) for `deploy/render-free` `8696854` on Render Free + Neon Free, measured from one home machine; summaries in `docs/load-test/results/`. Full test flow stable to 5 users, degrading at 10, failing at 25 (OOM); read-only stable to 25, degrading at 50, failing at 100; AI grading is serial (10 concurrent submissions: slowest 142.6 s, no fallback). Neon was restored to the clean snapshot afterwards. No configuration or code was changed.
- Diagram 1:1 restore (2026-11-26): every baseline figure in Proposal,
  Architecture and Database is byte-identical to `Documents/Final-ver1.3`
  (4/20/13 body figures), the Technical Report pipeline is the exact baseline
  media, and Code Standards has one new figure with no baseline source. The
  11-page TRD set already covers all 67 tables, so no figure is listed as
  minimally extended. [Diagram audit](../submission/final/verification/diagram-audit.md)
  reports 0 defects. Final pages 61/79/76/17/18; `docs:check` 48/48,
  `docs:verify-word` 148/148, `inventory:check` PASS, `secrets:scan` 3 417
  files / 0 findings, PDF checks 0 near-empty and 0 overflow, TOC/List 0
  mismatches. CI run
  [`45763819399`](https://github.com/nguyendodary/DBCAS/actions/runs/45763819399)
  passed all 14 jobs at `5583013`.
- Baseline rebuild (2026-11-26): the owner-confirmed baselines - Proposal
  `C1SE.70_ProposalDocument_DBCAS_ver1.4.docx`, Architecture
  `docs/academic/C1SE.70_ArchitectureDesign_DBCAS_ver1.2.docx`, Database
  `C1SE.70_DatabaseDesign_DBCAS_ver1.3.docx`, FITAI Code Standard
  `C1SE.56_CodeStandard_SHFA_ver2.0.docx` and FITAI AI Documentation
  `C1SE.56_FitnessAI_FNAI_ver2.0.docx` - were rebuilt in place on branch
  `docs/baseline-rebuild-20261126`. The previous 81-file set is archived
  byte-for-byte with `MANIFEST.sha256` under
  `Archive/rejected-final-2-20261126/`. Final pages 61/79/76/17/18 after the
  diagram restore;
  `docs:verify-word` 148/148; `docs:check` 48/48 (diagram, schema, docx and
  figure checks PASS); `inventory:check` PASS; `secrets:scan` 3 402 files /
  0 findings; PDF checks 0 near-empty and 0 overflow; TOC/List 360 entries,
  0 mismatches against Word pagination. The 67-table ERD/ledger set,
  owner-decision appendices, measured figures, Mode 1/Mode 2, the
  OpenAI-compatible `.env` provider, the 13/50/25 limits,
  Free/Pro gating and V1/V2 results are explicit; no SRS deliverable remains.
  The final CI run
  [`45744571747`](https://github.com/nguyendodary/DBCAS/actions/runs/45744571747)
  passed all 14 jobs at `889e8bf`; the earlier run for `96f7af6` was canceled
  after the diagram fix. Production remains **HOLD**.
- Handover (2026-11-25): [release notes v1.1](../RELEASE_NOTES_v1.1.md), [submission summary](../submission-pack/SUMMARY.md), [demo checklist](../submission-pack/DEMO_CHECKLIST.md), README Windows Docker GID fallback, and [handover gates](freeze-logs/handover-gates.md); clean-clone `npm start` verified with fake keys; local tag `arch-freeze-v1.2` (not pushed). `main` unchanged.
- [#96](https://github.com/nguyendodary/DBCAS/pull/96): freeze decisions and bloat register — merge `598e409c02a8630778ab3db5dd89430e6d50fee8`.
- [#97](https://github.com/nguyendodary/DBCAS/pull/97): aligned demo runbook and README — merge `187c7e07f17363c02aa57b74c5580cdc796e6b07`.
- [#98](https://github.com/nguyendodary/DBCAS/pull/98): pytest moved to development requirements — merge `e742f245d1468bfe88ed6740c58f212606074812`.
- [#101](https://github.com/nguyendodary/DBCAS/pull/101): mapped `session_start_request.request_hash` in the ORM — merge `ad774362456d55580bd467e12ffd3f06efbacd28`.
- [#102](https://github.com/nguyendodary/DBCAS/pull/102): bulk-loaded locked adaptive questions — merge `c9dbd8f5ef9847748a04d49b9d093e77b6414b54`.
- [#103](https://github.com/nguyendodary/DBCAS/pull/103): deferred background media and shrank the hero assets — merge `94885c9a267bf1b6ec337be09d8e534715368ab4`.
- [#104](https://github.com/nguyendodary/DBCAS/pull/104): shared and validated demo Compose profile selection — merge `29a68ad873377587f41c1c47f6d112c8fb483324`.
- [#105](https://github.com/nguyendodary/DBCAS/pull/105): grading-job latency and status diagnostics — merge `69e1e2f1273dc1870df71ad4f17936dfacdf5953`.
- [#107](https://github.com/nguyendodary/DBCAS/pull/107): finalized the `.docx` toolkit, diagram checks and `docs/qa/**` write guard — merge `3bccbd6ac027fe26d9c05de1424c847766792d0c`; exact-commit CI [run `45165843463`](https://github.com/nguyendodary/DBCAS/actions/runs/45165843463) green.
- [#100](https://github.com/nguyendodary/DBCAS/pull/100): revised the submission documents in place (ERD 2 pages, TRD 11 pages / 67 cards, SRS 7 pages) — merge `aac18c915f50489b8512da8a24b2cf8488e64850`; exact-commit CI [run `45170482066`](https://github.com/nguyendodary/DBCAS/actions/runs/45170482066) green.
- [#108](https://github.com/nguyendodary/DBCAS/pull/108): final STATUS/BACKLOG snapshot — merge `14ffdead4942cfdff7f98eb38c2e173d10961556`; PR CI [run `45173141472`](https://github.com/nguyendodary/DBCAS/actions/runs/45173141472) green (docs-only jobs skipped).
- [#109](https://github.com/nguyendodary/DBCAS/pull/109): test-only capability-forgery fix — merge `333e8c4518c217eae1d1aaf65813bdb84b4e050b`; exact-commit CI [run `45188946962`](https://github.com/nguyendodary/DBCAS/actions/runs/45188946962) green, backend 1914.
- Earlier 3x on `14ffdead`: run [`45173345463`](https://github.com/nguyendodary/DBCAS/actions/runs/45173345463) attempts 1-2 green; attempt 3 failed in `test_capability_peer_identity_and_replay` because the old `xy` forgery changed only base64url padding bits (~1/1024). #109 makes the forgery deterministic; no production change.
- New 3x on `333e8c45`: run [`45192055379`](https://github.com/nguyendodary/DBCAS/actions/runs/45192055379) attempts 1-3 green; backend 1914, frontend 459, all browser shards green.
- Earlier v1.2 package (history, not the submission): `Architecture.docx` (77 pages), `Database.docx` (70), `Proposal.docx` (60); no SRS remains in the owner set. The current ver1.3 set is 61/80/75/17/18 pages under `docs/submission/final`.
- Branch integration (2026-11-24, owner request): `feat/broker-runtime` merged as `23d4d65`; `demo/rehearsal` and `docs/submission-final` recorded as `aceb0d0` and `e541495`; `feat/demo-seed-snapshot` was already an ancestor of `develop2`. All four branches were deleted locally and on `origin`, and the broker worktree was removed.
- Accepted freeze work T1–T8 (one commit each): `efb15e1` upload limit, `59a41df` i18n, `39f1d36` AI adaptive questions, `25ac1b3` AI candidates, `2b0641a` mixed AI types, `ac74ed1` mode UI, `3a16152` DML state grading, `974b92b` Free/Pro demo gating. T9 is documentation/freeze verification.
- Post-freeze owner-approved fixes: `27c3e14` ephemeral exec + writable job, `3aec0b8` grade-visibility test, `ab06d14` final all-green suite. Model trials are recorded in `freeze-logs/model-trials.md` (uncommitted running log).
- Owner-approved configuration change (2026-11-24): one generic `openai_compatible` LLM provider configured only by `LLM_API_KEY`/`LLM_BASE_URL`/`LLM_MODEL`; all `OPENROUTER_*` settings and OpenRouter-only guards/parameters removed, replaced by generic HTTPS + explicit-model release checks. `npm run llm:check` added. Details in `freeze-logs/llm-provider-notes.md`, `freeze-logs/llm-check-results.md` and section 7.2 of [ARCHITECTURE_FREEZE.md](../ARCHITECTURE_FREEZE.md).

## In progress and next

- Local freeze tags `arch-freeze-v1`, `arch-freeze-v1.1` and `arch-freeze-v1.2` exist; none is pushed. The annotated `v1.0-final` tag is still not created.
- Releases `develop2 -> main` go through a release PR; `main` needs one approving review and the `secrets`, `backend` and `frontend-local` checks.
- Branch integration (2026-11-24, explicit owner request): `feat/broker-runtime` (#80) merged with fixes; the constrained runtime stays behind default-OFF `SANDBOX_BROKER`; the API keeps its existing Docker CLI/socket until a separately reviewed cutover, and B3 writable execution plus a standalone broker service remain future work. `demo/rehearsal` (#92), `feat/demo-seed-snapshot` (#89) and `docs/submission-final` (#99) were superseded by later `develop2` work (#90, #100, #111) and merged for history only.

- Branch consolidation (2026-12-02, explicit owner request): selected UI work from `origin/frontend` was cherry-picked or ported onto `develop2`; the backend Free/Pro, OTP, readiness-docs and pre-privacy backup branches were reviewed and not integrated. See BACKLOG item 20.

## Blockers and risks

- [#71](https://github.com/nguyendodary/DBCAS/issues/71): qa-1 `sandbox_busy` remains **UNKNOWN — owner must confirm**; diagnostics only.
- [#94](https://github.com/nguyendodary/DBCAS/issues/94): result-heading timeout remains **UNKNOWN — owner must confirm**; #105 adds job status/latency logging.
- [#55](https://github.com/nguyendodary/DBCAS/issues/55): Docker container-create timeouts; open.
- Broker [#80](https://github.com/nguyendodary/DBCAS/pull/80) is merged but its flag stays OFF; the real-runtime gaps in [validation](../analysis/broker-validation.md) remain, and `docker.sock` [#66](https://github.com/nguyendodary/DBCAS/issues/66) is still a known limitation until the separately reviewed B2 cutover; writable execution through the broker is B3 and is not part of this merge.
- SQL-run rate limiting is **not implemented**; per-execution limits and two-slot admission remain the guard.
- Cold seed remains about three minutes; no safe in-seed parallelism was found without changing validation semantics.
- Free/Pro (since 2026-12-08) is stored in the database; see Last done. Payment stays simulated: no gateway, nothing is charged, the checkout accepts only the test card `4242 4242 4242 4242` and card details never leave the browser. Learner screens say only Free/Pro; README and the demo runbook disclose the simulated payment. Locking Mode 2 for Free is done in the UI; the Free session limit is enforced by the backend.
- No provider-level ZDR/logging approval for real data remains in the app (vendor-only flags removed); provider privacy is an operator decision. **Production stays HOLD**.
- Owner decisions remain: DB release default `IMMEDIATE` vs API `HUMAN_VERIFIED`; duplicate `concept_dependency` DDL; local `dbcas-*` inventory; production substrate and release gates. Password recovery stays on the email reset link (owner, 2026-12-02); an unreachable SMTP relay now returns `503 password_reset_unavailable` instead of a neutral 202.
