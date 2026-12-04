"""Process-wide admission gate of the shared SQL sandbox; no Docker is used."""
import threading

import pytest

from app.config import Settings
from app.services import sandbox_runner
from app.services.sandbox_runner import SandboxError, SandboxRunner


@pytest.fixture()
def one_slot(monkeypatch):
    monkeypatch.setattr(sandbox_runner, "_SLOTS", threading.BoundedSemaphore(1))
    monkeypatch.setattr(sandbox_runner, "_SLOT_WAIT_SECONDS", 0.05)
    monkeypatch.setattr(sandbox_runner, "_DROP_WAIT_SECONDS", 0.05)


@pytest.fixture()
def runner(monkeypatch):
    runner = SandboxRunner(Settings(_env_file=None))
    connections = []

    def connect(*args, **kwargs):
        connections.append(args)
        raise AssertionError("the gate must refuse before connecting")

    monkeypatch.setattr(runner, "_connect", connect)
    runner.connections = connections
    return runner


def hold_slot():
    """Occupy the only slot from another thread until released."""
    taken, release = threading.Event(), threading.Event()

    def holder():
        with sandbox_runner._sandbox_slot():
            taken.set()
            release.wait(5)

    thread = threading.Thread(target=holder)
    thread.start()
    assert taken.wait(5)
    return release, thread


@pytest.mark.parametrize("call", [
    lambda r: r.provision_dataset("CREATE TABLE t (id integer);"),
    lambda r: r.execute("SELECT 1", schema="ds_abc"),
    lambda r: r.execute_script("SELECT 1", schema="ds_abc"),
])
def test_busy_sandbox_refuses_without_opening_a_connection(one_slot, runner, call):
    release, thread = hold_slot()
    try:
        with pytest.raises(SandboxError) as error:
            call(runner)
        assert error.value.code == "sandbox_busy"
        assert runner.connections == []
    finally:
        release.set()
        thread.join()


def test_cleanup_never_raises_while_busy(one_slot, runner):
    release, thread = hold_slot()
    try:
        runner.drop_dataset("ds_abc")
        assert runner.cleanup_datasets() == 0
        assert runner.connections == []
    finally:
        release.set()
        thread.join()


def test_one_operation_slot_covers_nested_calls(one_slot, monkeypatch):
    runner = SandboxRunner(Settings(_env_file=None))
    calls = []
    monkeypatch.setattr(SandboxRunner, "provision_dataset",
                        sandbox_runner._gated(lambda self, setup: calls.append("provision") or "ds_abc"))
    monkeypatch.setattr(SandboxRunner, "execute",
                        sandbox_runner._gated(lambda self, sql, schema=None: calls.append("execute")))
    with runner.operation_slot():
        runner.provision_dataset("setup")
        runner.execute("SELECT 1", schema="ds_abc")
    assert calls == ["provision", "execute"]
    # The slot was returned: the next caller is admitted at once.
    with runner.operation_slot():
        pass


def test_grading_admission_waits_for_a_free_slot(one_slot):
    runner = SandboxRunner(Settings(_env_file=None))
    release, thread = hold_slot()
    try:
        with runner.grading_capacity() as admitted:
            assert admitted is False
    finally:
        release.set()
        thread.join()
    with runner.grading_capacity() as admitted:
        assert admitted is True
        # Grading inside the admitted job reuses its slot.
        with runner.operation_slot():
            pass
    with runner.operation_slot():
        pass


def test_slot_is_released_when_the_operation_fails(one_slot):
    with pytest.raises(RuntimeError):
        with sandbox_runner._sandbox_slot():
            raise RuntimeError("boom")
    with sandbox_runner._sandbox_slot():
        pass


def test_one_learner_cannot_hold_several_sql_runs():
    """The session lock no longer serialises one learner's runs; this does."""
    from app.errors import AppError
    from app.services.sql_service import _one_run_per_learner

    with _one_run_per_learner(1):
        with pytest.raises(AppError) as busy:
            with _one_run_per_learner(1):
                pass
        assert busy.value.status_code == 503 and busy.value.code == "sandbox_busy"
        assert busy.value.headers == {"Retry-After": "5"}
        with _one_run_per_learner(2):
            pass  # other learners are not affected
    with _one_run_per_learner(1):
        pass  # released after the run, also when it failed
    with pytest.raises(RuntimeError):
        with _one_run_per_learner(1):
            raise RuntimeError("run failed")
    with _one_run_per_learner(1):
        pass


def test_a_missing_table_does_not_break_later_table_captures():
    """Each capture has its own savepoint inside the script's transaction."""
    import psycopg

    class Cursor:
        description = []

        def fetchall(self):
            return []

    class Connection:
        def __init__(self):
            self.statements, self.aborted = [], False

        def execute(self, statement):
            text = statement if isinstance(statement, str) else repr(statement)
            self.statements.append(text)
            if text.startswith("ROLLBACK TO SAVEPOINT"):
                self.aborted = False
                return Cursor()
            if self.aborted:
                raise psycopg.errors.InFailedSqlTransaction("transaction aborted")
            if "gone" in text:
                self.aborted = True
                raise psycopg.errors.UndefinedTable("relation does not exist")
            return Cursor()

    conn = Connection()
    states = SandboxRunner._capture_table_states(conn, ["gone", "kept"])
    assert states == [{"table": "gone", "missing": True},
                      {"table": "kept", "columns": [], "rows": []}]
    assert conn.statements.count("SAVEPOINT dbcas_capture") == 2
    assert "ROLLBACK TO SAVEPOINT dbcas_capture" in conn.statements
