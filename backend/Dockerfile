FROM docker:29-cli AS docker_cli
FROM python:3.13-slim
COPY --from=docker_cli /usr/local/bin/docker /usr/local/bin/docker
# glibc gives each request thread its own malloc arena; with FastAPI's thread
# pool that left ~100 MB of fragmented, never-returned memory after a load
# test. Two arenas keep the resident size close to what is actually in use.
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 MALLOC_ARENA_MAX=2
WORKDIR /srv/DBCAS/backend
COPY backend/requirements.txt ./requirements.txt
RUN python -m pip install --no-cache-dir --upgrade pip==26.3 \
    && python -m pip install --no-cache-dir -r requirements.txt \
    && useradd --create-home --uid 10001 dbcas
COPY backend/app ./app
COPY db /srv/DBCAS/db
USER dbcas
EXPOSE 8000
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2", "--no-access-log"]
