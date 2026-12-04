"""python -m app.worker [--allow-provider-calls] [--once].

The API sweeps expiry and SQL jobs automatically. This optional bounded worker
also grades/retries essays only when its operator explicitly enables provider
calls. Tests inject the real service with mocked HTTP transport instead.
"""
import argparse
import logging
import threading

from .config import get_settings
from .db import get_session_factory
from .services.ai_stage_service import purge_expired_llm_cache, purge_expired_prompt_content
from .services.assessment_lifecycle import sweep_expired
from .services.review_flow import reclaim_and_expire
from .services.grading_jobs import process_one
from .services.llm import build_llm_service
from .services.sandbox_runner import build_sandbox_runner

logger = logging.getLogger("dbcas.worker")


def maintenance_tick(*, allow_provider_calls=None):
    settings = get_settings()
    if allow_provider_calls is None:
        allow_provider_calls = settings.auto_grade_essays
    include_essay = bool(allow_provider_calls and settings.llm_api_key and settings.llm_base_url and settings.llm_model)
    with get_session_factory()() as db:
        # 60-day retention: prompt text and cached responses are purged with
        # their own audits. No prompt text or key is ever logged here.
        # Review cases: expired claims return to the queue; old cases expire,
        # never approving or rejecting on the learner's behalf.
        # Each step commits on its own: one failing housekeeping step must not
        # stop the others or the grading and evaluation queues below.
        for step in (purge_expired_prompt_content, purge_expired_llm_cache, sweep_expired, reclaim_and_expire):
            try:
                step(db)
                db.commit()
            except Exception as exc:
                db.rollback()
                logger.error("Maintenance step %s failed: %s", step.__name__, type(exc).__name__)
        if settings.sandbox_broker:
            # B2 reaper: only the broker owns and removes its own executors.
            from .services.broker.client import get_broker_service
            service = get_broker_service(settings)
            if service is not None:
                service.reap()
        runner = build_sandbox_runner(settings)
        for _ in range(10):
            llm = build_llm_service(settings, db) if include_essay else None
            if not process_one(db, runner, llm, include_essay=include_essay):
                break
        from .services import evaluation_service
        for _ in range(4):
            # Bounded so every provider attempt finishes inside the 180 s lease.
            evaluation_settings = settings.model_copy(update={"llm_timeout_seconds": min(settings.llm_timeout_seconds, settings.evaluation_llm_timeout_seconds), "llm_max_retries": min(settings.llm_max_retries, 1)})
            llm = build_llm_service(evaluation_settings, db)
            if not evaluation_service.process_one(db, llm, evaluation_settings):
                break


def maintenance_loop(stop, *, allow_provider_calls=None):
    while not stop.is_set():
        try:
            maintenance_tick(allow_provider_calls=allow_provider_calls)
        except Exception as exc:
            # No answer, prompt, DSN or provider key is logged.
            logging.getLogger("dbcas.worker").error("Maintenance tick failed: %s", type(exc).__name__)
        stop.wait(get_settings().session_sweep_seconds)


def main():
    parser = argparse.ArgumentParser(description="DBCAS expiry and grading worker")
    parser.add_argument("--allow-provider-calls", action="store_true", help="Explicitly enable configured external essay grading/retry calls")
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    if args.once:
        maintenance_tick(allow_provider_calls=args.allow_provider_calls)
    else:
        maintenance_loop(threading.Event(), allow_provider_calls=args.allow_provider_calls)


if __name__ == "__main__":
    main()
