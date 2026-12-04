"""One failing housekeeping step must not stop the rest of the tick."""
import logging

from app import worker
from app.services import evaluation_service


class FakeSession:
    def __init__(self):
        self.commits = 0
        self.rollbacks = 0

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1


def test_a_failing_step_is_rolled_back_and_the_queues_still_run(monkeypatch, caplog):
    db = FakeSession()
    calls = []

    def ok(name):
        def step(_db):
            calls.append(name)
        step.__name__ = name
        return step

    def broken(_db):
        calls.append("purge_expired_prompt_content")
        raise RuntimeError("synthetic failure with private detail")
    broken.__name__ = "purge_expired_prompt_content"

    monkeypatch.setattr(worker, "get_session_factory", lambda: (lambda: db))
    monkeypatch.setattr(worker, "purge_expired_prompt_content", broken)
    monkeypatch.setattr(worker, "purge_expired_llm_cache", ok("purge_expired_llm_cache"))
    monkeypatch.setattr(worker, "sweep_expired", ok("sweep_expired"))
    monkeypatch.setattr(worker, "reclaim_and_expire", ok("reclaim_and_expire"))
    monkeypatch.setattr(worker, "build_sandbox_runner", lambda settings: None)
    monkeypatch.setattr(worker, "build_llm_service", lambda settings, db: None)
    monkeypatch.setattr(worker, "process_one", lambda *a, **k: calls.append("grading") or False)
    monkeypatch.setattr(evaluation_service, "process_one", lambda *a, **k: calls.append("evaluation") or False)

    with caplog.at_level(logging.ERROR, logger="dbcas.worker"):
        worker.maintenance_tick(allow_provider_calls=False)

    assert calls == ["purge_expired_prompt_content", "purge_expired_llm_cache", "sweep_expired",
                     "reclaim_and_expire", "grading", "evaluation"]
    assert db.rollbacks == 1 and db.commits == 3
    assert "purge_expired_prompt_content failed: RuntimeError" in caplog.text
    assert "private detail" not in caplog.text
