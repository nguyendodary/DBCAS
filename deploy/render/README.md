# Public Capstone demo on Render + Neon (free plans)

This is a **staging** deployment of DBCAS for evaluators. It keeps every
staging/production guard of `backend/app/config.py` (HTTPS origin, random JWT
secret, non-default database passwords, distinct app and sandbox PostgreSQL
servers, no public demo passwords, no Mailpit). Production remains on HOLD
(see `docs/agent/STATUS.md`).

## Architecture

| Part | Where | Notes |
| --- | --- | --- |
| Frontend | Render static site `dbcas-demo` | Vite build, SPA fallback, security headers; `/api/*` is rewritten to the API, so the browser stays same-origin |
| API | Render free web service `dbcas-demo-api` (Docker, Singapore) | `deploy/render/Dockerfile`: FastAPI with one worker plus a **local, stateless PostgreSQL 17 SQL sandbox** (fresh cluster and random passwords on every boot; learner datasets are created and dropped per execution) |
| App database | Neon Free, PostgreSQL 17, AWS Singapore | Persistent; `DATABASE_URL` is entered in the Render dashboard only |
| Password-reset mail | Optional HTTPS webhook or SMTP relay on port 2525 | Render free blocks outbound 25/465/587. Set `MAIL_WEBHOOK_URL`/`MAIL_WEBHOOK_SECRET` (e.g. Google Apps Script) or `SMTP_*` with a verified custom-domain sender; otherwise the reset endpoint answers 503 (`password_reset_unavailable`) |
| AI provider | OpenAI-compatible endpoint from `render.yaml` (`LLM_BASE_URL`, `LLM_MODEL`) | `LLM_API_KEY` is set only in the Render dashboard; without it the API uses the deterministic template/rules fallbacks, as in the local demo |
| Social sign-in | Google + GitHub OAuth 2.0 | `GOOGLE_CLIENT_ID`/`SECRET` and `GITHUB_CLIENT_ID`/`SECRET` are set in the Render dashboard; callbacks in `render.yaml` target `https://dbcas-demo.onrender.com/api/v1/auth/oauth/{provider}/callback` |
| Free/Pro | `FREE_PRO_ENABLED: 'true'` on `deploy/render-free` | Plans and the AI cost report need migrations 090-092 on Neon; payment is simulated |

Verified locally at the Render free limits (`--memory 512m --cpus 0.1`):
startup to `/health` ~76 s, peak memory ~261 MB, readiness reports database
and sandbox ready, learner and administrator API flows pass.

## Demo data

`seed_demo` only runs in development mode. The demo database is therefore
built locally once, then its public demo passwords are rotated and it is
restored into Neon:

1. Seed a disposable local PostgreSQL 17 with
   `deploy/render/start.sh python -m app.seed_demo` (development mode).
2. Run `deploy/render/rotate_demo_passwords.py --output <file outside git>`;
   it writes the new private credentials to that file only.
3. `pg_dump --format=custom --no-owner --no-privileges` the database and
   `pg_restore --no-owner --no-privileges` it into the empty Neon database.

All content is synthetic. Share the credentials file only with evaluators.

## Create the services

1. Neon: create a project (PostgreSQL 17, region AWS Asia Pacific Singapore)
   and restore the demo database into it (above).
2. Render: **New > Blueprint**, select this repository and the deployment
   branch. Render reads `render.yaml`; paste the Neon connection string into
   `DATABASE_URL` and leave the `SMTP_*` prompts empty unless a relay exists.
   For AI analysis, open `dbcas-demo-api` > Environment and add `LLM_API_KEY`
   (the provider key; never commit it). The other `LLM_*` values come from
   `render.yaml`. Without a key the evaluator uses rule-based feedback.
3. If Render assigns different hostnames than `dbcas-demo.onrender.com` and
   `dbcas-demo-api.onrender.com`, update `FRONTEND_URL`, `CORS_ORIGINS` and the
   `/api/*` rewrite destination accordingly.

## Free-plan limits

- Render free web service: 512 MB RAM, 0.1 CPU, sleeps after 15 minutes
  without traffic; the first request then waits for a cold start (about one
  minute plus ~76 s of application startup). 750 free instance hours per
  month per workspace.
- Render Hobby workspace: 5 GB outbound bandwidth and 500 build minutes per
  month. Without a payment method Render suspends free services instead of
  billing overages.
- Neon Free: 1 GB storage and 100 CU-hours per project per month; compute
  scales to zero after 5 minutes idle and resumes on the next query.
