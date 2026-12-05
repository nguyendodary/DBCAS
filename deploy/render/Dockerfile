# Single-container API image for the Render free web service.
#
# The release Compose stack runs the SQL sandbox as its own PostgreSQL 17
# container. A free Render web service is one container without private
# networking, so this image starts a local, stateless PostgreSQL 17 sandbox
# beside the API: learner SQL datasets are created and dropped per execution,
# the cluster lives on the ephemeral filesystem, and its passwords are random
# per boot. The application database stays external (DATABASE_URL), so the
# "distinct PostgreSQL servers" rule of staging/production still holds.
FROM python:3.13-slim
# MALLOC_ARENA_MAX=2 caps glibc malloc arenas like backend/Dockerfile does; at
# the free 512 MB limit it lowered the measured peak by about 20-60 MiB.
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 MALLOC_ARENA_MAX=2
RUN apt-get update \
    && apt-get install -y --no-install-recommends postgresql-17 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/DBCAS/backend
COPY backend/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir --upgrade pip==26.3 \
    && python -m pip install --no-cache-dir -r requirements.txt \
    && useradd --create-home --uid 10001 dbcas
COPY backend/app ./app
COPY db /srv/DBCAS/db
COPY sandbox/init/00-learner-role.sh /srv/DBCAS/sandbox/00-learner-role.sh
COPY deploy/render/start.sh /srv/DBCAS/start.sh
RUN chmod 0755 /srv/DBCAS/start.sh /srv/DBCAS/sandbox/00-learner-role.sh
USER dbcas
ENV PORT=10000
EXPOSE 10000
CMD ["/srv/DBCAS/start.sh"]
