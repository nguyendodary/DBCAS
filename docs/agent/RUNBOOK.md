# Agent runbook

Commands are from the repository root unless noted. They are documented by the linked
repository files; a documented command is not evidence that it passed on your commit.
Use synthetic data only.

## Build, test, E2E and demo seed

Prepare Python 3.13 and the backend virtual environment as in [local development](../local-development.md).

```bash
python backend/manage.py lint
python backend/manage.py build
python backend/manage.py test
npm --prefix frontend ci
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix frontend run test:e2e
npm run docs:check
npm run secrets:scan
```

Sources: [backend commands](../../backend/manage.py), [frontend scripts](../../frontend/package.json),
[root scripts](../../package.json), and [README](../../README.md). Backend and E2E tests need
their documented Docker/test environment. Run Docker-dependent gates sequentially ([README](../../README.md)).

`npm start` starts the local stack; its init service runs the demo seed
([local Compose](../../docker-compose.local.yml), [launcher](../../scripts/local.mjs)).
`npm run stop` stops it. Do not run `npm run reset` without explicit approval: it removes local volumes
([README](../../README.md)).

## Worktrees

```bash
git worktree list --porcelain
git -C "<worktree>" status --short --untracked-files=all --ignored
```

Inspect tracked, untracked **and ignored** files, save any unique work, and confirm the
branch/remote state before `git worktree remove "<worktree>"`. Never force-remove an
unsaved worktree. On Windows, a locked directory may refuse removal; close the owning
process and report the refusal rather than deleting around it. Worktree command syntax:
**UNVERIFIED — owner must confirm** for the local Git version.

## Failed smoke seed

The [workflow](../../.github/workflows/dn-backend.yml) collects `seed-init-smoke-N`
before teardown, including init state/log and database health/log
([collector](../../scripts/collect_seed_diagnostics.sh), [#63](https://github.com/nguyendodary/DBCAS/pull/63)).

```bash
gh run download <run-id> --name seed-init-smoke-1 --dir <evidence-directory>
gh run view <run-id> --log-failed
```

Choose the actual smoke shard number. Preserve the run ID, head SHA, artifact and
failed log; inspect init exit/state and timestamps alongside database health and log.
Do not infer a root cause from duration alone. Review diagnostics before sharing.

## Render demo: deploy and rollback

The public demo runs from `deploy/render-free` (`main` plus `render.yaml` and `deploy/render/*`); Render deploys both services on every push to it (`autoDeployTrigger: commit`) and reports each deployment on the commit (`gh api "repos/nguyendodary/DBCAS/deployments?sha=<sha>"`, then `/deployments/<id>/statuses`). Deploy only a `main` commit whose CI passed, with the owner's confirmation:

1. Check whether a migration changed between the live commit and `main` (`git diff --stat <live> origin/main -- db`); a new migration is a Neon write and needs the owner's fresh approval. Neon must have no session in progress and empty grading and evaluation queues.
2. Back up Neon: `pg_dump --format=custom --no-owner --no-privileges` to a file outside git, next to the other demo secrets.
3. Merge `origin/main` into `deploy/render-free` (a normal merge commit, never a force push); `git diff --stat origin/main HEAD` must list only the Render deploy files.
4. Push, wait for both deployments to report `success`, then run the API smoke (health, readiness, static `/api` rewrite, sign-in, one bank practice with MCQ, SQL and essay, administrator publication, result).

Rollback, first the code: on `deploy/render-free` revert the deploy merge (`git revert -m 1 <deploy merge commit>`) and any deploy-only commit made after it, then push, so Render rebuilds the previous code; or use Rollback on each service in the Render dashboard (re-enable auto-deploy afterwards if Render turned it off). Without a migration the database needs nothing; the demo-password marker in `system_setting` is ignored by older code. Restore the Neon backup only if data is damaged, with the owner's approval, and only while the API is asleep with no application connection (a running worker deadlocks `pg_restore`).

Current release: tag `demo-release-20261211` (`4a125f61`: `main` `27406f91` plus the Render files, with `FREE_PRO_ENABLED: 'true'`; the AI generation fixes of #151 and the README/docs update; no migration, Neon unchanged). A code rollback needs no database step: on `deploy/render-free` commit a revert to the content of `demo-release-20261208` (`64917ee2`) and push, or use Rollback in the Render dashboard. Earlier releases: `demo-release-20261208` (`64917ee2`, Free/Pro in the database and the AI cost report; Neon migrated to 090-092 after a backup), `demo-release-20261205` (`6419911e`), `demo-release-20261204-3` (`102207e5`), `demo-release-20261204-2` (`105e92ec`), `demo-release-20261204` (`087b1ef6`).

### Before a demo session

1. 10-15 minutes before, open https://dbcas-demo-api.onrender.com/health until it answers `{"status":"ok"}` (a sleeping free service needs 1-2 minutes to wake plus about 75 s of startup), then open https://dbcas-demo.onrender.com and sign in once with each demo account you will use. The API sleeps again after 15 minutes without traffic.
2. Known limits: Render free gives 512 MB RAM and 0.1 CPU; with 25 simultaneous users pages take 24-31 s at p95 (no out-of-memory in the 2026-12-04 measurements). Concurrent SQL runs are capped; extra ones answer "sandbox busy" and can be retried. AI essay evaluations run one at a time in the background (rule-based feedback after a 45 s timeout), so simultaneous essay submissions wait in a queue. No mail server is configured (`SMTP_HOST` empty), so password reset answers 503.
3. Free allows 10 new sessions per month per learner (Pro is unlimited). The Pro upgrade asks for a card: use the test card `4242 4242 4242 4242`, any future expiry (MM/YY) and any 3-digit CVC. No payment gateway is connected, nothing is charged, every other number is declined and no card data is sent or stored.
4. Avoid during the demo: many people submitting essays in the same minute (stagger them), pushing to `deploy/render-free` or changing Render settings.
5. If the demo misbehaves, check the Render dashboard, service, Events (`Instance failed`, "Ran out of memory", repeated restarts) and roll back as above, then tell the owner.

## Docker readiness and flaky signals

For the 15-second `docker info` failure, preserve the exact-head job log and classify
the failure using [#67](https://github.com/nguyendodary/DBCAS/issues/67); the probe is in
[conftest.py](../../backend/tests/conftest.py). For container-create timeouts see
[#55](https://github.com/nguyendodary/DBCAS/issues/55). Do not assume they share a cause.
If demo-seed or readiness fails again, save diagnostics and stop. Follow the rerun
restriction in [AGENTS.md](../../AGENTS.md).

On Windows, verify the exact bytes, line endings and syntax of generated scripts before
executing them; a newline-in-script incident was reported but its log is
**UNKNOWN — owner must confirm**. See the Windows wrapper note in
[ephemeral_sandbox.py](../../backend/app/services/ephemeral_sandbox.py).
