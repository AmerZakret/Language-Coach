"""Real SQLite/process recovery tests; native inference is tested separately."""
from dataclasses import replace
import hashlib
import io
import json
import multiprocessing
import secrets
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import uuid
from types import SimpleNamespace

from audio import ServiceError
from config import Settings, ConfigurationError
from durable_jobs import DurableJobs, MODEL_ID


def store(directory, binding="wp2-unit-receipts"):
    settings = Settings(environment="test", token=secrets.token_urlsafe(32), job_directory=directory, job_binding=binding, model_identity=MODEL_ID)
    with patch("durable_jobs.artifact_identity", return_value=MODEL_ID):
        return DurableJobs(settings)


def operation():
    return {"id": str(uuid.uuid4()), "tenant": "a" * 64, "owner": "b" * 64,
            "request": "c" * 64, "audio": hashlib.sha256(b"synthetic").hexdigest(),
            "timeline": str(uuid.uuid4()), "generation": "1"}


def upload():
    return SimpleNamespace(file=io.BytesIO(b"synthetic"))


def worker(directory, spec, connection, crash):
    jobs = store(directory)
    def native():
        connection.send("EXECUTING")
        if crash:
            connection.recv()
        return {"recognizedText": "synthetic"}
    try:
        value = jobs.execute(spec, upload(), "en", 1024, native)
        connection.send(("RESULT", value))
    except ServiceError as e:
        connection.send(("ERROR", e.code))
    finally:
        connection.close()


class DurableJobTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="lc-wp2-jobs-")
        self.addCleanup(self.temp.cleanup)
        self.jobs = store(self.temp.name)
        self.spec = operation()

    def execute(self, run=lambda: {"recognizedText": "synthetic"}):
        return self.jobs.execute(self.spec, upload(), "en", 1024, run)

    def test_result_survives_reconstruction_without_native_execution(self):
        first = self.execute()
        self.jobs = store(self.temp.name)
        self.assertEqual(first, self.execute(lambda: self.fail("duplicate execution")))
        self.assertEqual(first["receiptSha256"], hashlib.sha256(first["resultJson"].encode()).hexdigest())

    def test_configuration_is_explicit_offline_and_disabled_in_production(self):
        import secrets
        env = {"NODE_ENV": "test", "LC_LOCAL_ASR": "disposable-wp2-only", "PRONUNCIATION_SERVICE_TOKEN": secrets.token_urlsafe(32),
               "WHISPER_JOB_DIRECTORY": self.temp.name, "WHISPER_JOB_BINDING": "wp2-unit-receipts", "WHISPER_MODEL_ID": MODEL_ID, "WHISPER_MODEL": self.temp.name}
        self.assertEqual(Settings.from_env(env).model_identity, MODEL_ID)
        for changes in ({"NODE_ENV": "production"}, {"LC_LOCAL_ASR": ""}, {"WHISPER_ALLOW_DOWNLOAD": "true"}, {"WHISPER_JOB_BINDING": "ambiguous"}, {"WHISPER_MODEL": "base"}, {"PRONUNCIATION_SERVICE_TOKEN": ""}):
            with self.assertRaises(ConfigurationError):
                Settings.from_env({**env, **changes})

    def test_binding_conflict_and_missing_store_fail_closed(self):
        self.execute()
        with self.assertRaises(ConfigurationError):
            store(self.temp.name, "wp2-other-store")
        self.jobs.file.unlink()
        self.assertFalse(self.jobs.available())
        with self.assertRaises(ServiceError) as e:
            self.jobs.observe(self.spec)
        self.assertEqual(e.exception.code, "JOB_STORAGE_UNAVAILABLE")
        self.assertFalse(self.jobs.file.exists())

    def test_conflicting_owner_tenant_request_audio_generation_and_language(self):
        self.execute()
        for key in ("owner", "tenant", "request", "timeline", "generation"):
            other = {**self.spec, key: "different"}
            with self.assertRaises(ServiceError):
                self.jobs.execute(other, upload(), "en", 1024, lambda: self.fail("conflict executed"))
        with self.assertRaises(ServiceError):
            self.jobs.execute(self.spec, upload(), "de", 1024, lambda: None)
        with self.assertRaises(ServiceError):
            self.jobs.execute({**self.spec, "audio": "d" * 64}, upload(), "en", 1024, lambda: None)

    def test_native_rejection_is_durable_but_transient_failure_is_not_completed(self):
        def reject():
            raise ServiceError("INVALID_AUDIO", 400)
        self.assertEqual(json.loads(self.execute(reject)["resultJson"])["outcome"], "REJECTED")
        self.spec = operation()
        def unavailable():
            raise ServiceError("INFERENCE_TIMEOUT", 504)
        with self.assertRaises(ServiceError):
            self.execute(unavailable)
        self.assertEqual(self.jobs.observe(self.spec)["state"], "PREPARED")
        self.assertEqual(self.execute()["state"], "RESULT")

    def test_no_audio_is_retained_in_receipt_database(self):
        self.execute()
        from contextlib import closing
        with closing(self.jobs.connection()) as db:
            names = [r[1] for r in db.execute("PRAGMA table_info(jobs)")]
        self.assertNotIn("audio_bytes", names)
        self.assertEqual(self.jobs.observe(self.spec)["audio"], self.spec["audio"])

    def test_process_death_during_execution_rolls_back_and_replay_is_durable(self):
        context = multiprocessing.get_context("spawn")
        parent, child = context.Pipe()
        process = context.Process(target=worker, args=(self.temp.name, self.spec, child, True))
        process.start()
        try:
            self.assertTrue(parent.poll(15))
            self.assertEqual(parent.recv(), "EXECUTING")
            self.assertEqual(self.jobs.observe(self.spec)["state"], "PREPARED")
            with self.assertRaises(ServiceError) as e:
                self.execute(lambda: self.fail("live owner duplicated"))
            self.assertEqual(e.exception.code, "SERVICE_BUSY")
        finally:
            process.terminate()
            process.join(10)
            parent.close()
            child.close()
        self.assertFalse(process.is_alive())
        self.assertEqual(store(self.temp.name).execute(self.spec, upload(), "en", 1024, lambda: {"recognizedText": "recovered"})["state"], "RESULT")
        self.jobs = store(self.temp.name)
        self.execute(lambda: self.fail("recovered result executed twice"))

    def test_independent_process_replays_exact_result_without_execution(self):
        first = self.execute()
        context = multiprocessing.get_context("spawn")
        parent, child = context.Pipe()
        process = context.Process(target=worker, args=(self.temp.name, self.spec, child, False))
        process.start()
        try:
            self.assertTrue(parent.poll(15))
            event, value = parent.recv()
            self.assertEqual(event, "RESULT")
            self.assertEqual(value, first)
            process.join(10)
            self.assertEqual(process.exitcode, 0)
        finally:
            if process.is_alive():
                process.terminate()
                process.join(10)
            parent.close()
            child.close()


if __name__ == "__main__":
    unittest.main()
