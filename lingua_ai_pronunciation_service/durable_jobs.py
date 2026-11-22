"""Opt-in isolated ASR receipts. SQLite is local durable state, not an app DB fallback.

One write transaction owns native execution. Process death rolls it back; a
retry may recompute this pure, read-only model, but publishes one durable result.
The audio is never retained here. HTTP timeout does not release the worker lock.
"""
import hashlib
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import uuid

from audio import ServiceError
from config import ConfigurationError

MODEL_ID = "faster-whisper-base@0c3dc4cad26687518c6d67003935c3839375afaf49351bb941d99d9de8236cc3"
FIELDS = ("tenant", "owner", "request", "audio", "timeline", "generation")


def artifact_identity(model):
    fingerprints = []
    for name in ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt"):
        file = Path(model) / name
        if not file.is_file() or file.is_symlink():
            raise ConfigurationError("Required immutable ASR artifact unavailable")
        with file.open("rb") as stream:
            fingerprints.append(name + "=" + hashlib.file_digest(stream, "sha256").hexdigest() + "\n")
    return "faster-whisper-base@" + hashlib.sha256("".join(fingerprints).encode()).hexdigest()


class DurableJobs:
    def __init__(self, settings):
        directory = Path(settings.job_directory)
        if any(p.is_symlink() for p in (directory, *directory.parents)):
            raise ConfigurationError("ASR job directory must not be a symlink")
        identity = artifact_identity(settings.model)
        if settings.model_identity != MODEL_ID or identity != MODEL_ID:
            raise ConfigurationError("ASR artifact identity mismatch")
        directory.mkdir(parents=True, exist_ok=True)
        self.file = directory / "jobs.sqlite3"
        if self.file.is_symlink():
            raise ConfigurationError("ASR job database must not be a symlink")
        self.binding = settings.job_binding
        self.model = identity
        with closing(self.connection(create=True)) as db:
            db.execute("CREATE TABLE IF NOT EXISTS identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), binding TEXT NOT NULL, model TEXT NOT NULL)")
            db.execute("INSERT OR IGNORE INTO identity VALUES(1,?,?)", (self.binding, self.model))
            if db.execute("SELECT binding,model FROM identity").fetchall() != [(self.binding, self.model)]:
                raise ConfigurationError("ASR durable store binding mismatch")
            db.execute("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, tenant TEXT NOT NULL, owner TEXT NOT NULL, request TEXT NOT NULL, audio TEXT NOT NULL, timeline TEXT NOT NULL, generation TEXT NOT NULL, language TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('PREPARED','RESULT')), result_json TEXT, CHECK((state='PREPARED' AND result_json IS NULL) OR (state='RESULT' AND result_json IS NOT NULL)))")
            db.commit()

    def connection(self, create=False):
        if self.file.is_symlink():
            raise ServiceError("JOB_STORAGE_UNAVAILABLE", 503)
        # A missing store after startup is data loss, never a new empty receipt
        # namespace. Initialization alone may create it.
        db = sqlite3.connect(self.file.as_uri() + ("?mode=rwc" if create else "?mode=rw"), uri=True, timeout=0.1)
        try:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA synchronous=FULL")
            if not create and db.execute("SELECT binding,model FROM identity").fetchall() != [(self.binding, self.model)]:
                raise ServiceError("JOB_STORAGE_UNAVAILABLE", 503)
            return db
        except BaseException:
            db.close()
            raise

    def available(self):
        try:
            with closing(self.connection()) as db:
                return db.execute("PRAGMA quick_check").fetchall() == [("ok",)]
        except (sqlite3.Error, ServiceError):
            return False

    def observe(self, spec):
        try:
            with closing(self.connection()) as db:
                row = db.execute("SELECT tenant,owner,request,audio,timeline,generation,language,state,result_json FROM jobs WHERE id=?", (spec["id"],)).fetchone()
        except sqlite3.Error:
            raise ServiceError("JOB_STORAGE_UNAVAILABLE", 503) from None
        if row is None:
            raise ServiceError("JOB_NOT_FOUND", 404)
        if tuple(spec[k] for k in FIELDS) != row[:6]:
            raise ServiceError("JOB_IDENTITY_CONFLICT", 409)
        result = {"id": spec["id"], **{k: row[i] for i, k in enumerate(FIELDS)}, "language": row[6], "state": row[7], "model": self.model, "binding": self.binding}
        if row[8] is not None:
            result["resultJson"] = row[8]
            result["receiptSha256"] = hashlib.sha256(row[8].encode()).hexdigest()
        return result

    def execute(self, spec, upload, language, maximum, run):
        db = None
        try:
            digest = hashlib.sha256()
            upload.file.seek(0)
            size = 0
            while chunk := upload.file.read(65536):
                size += len(chunk)
                if size > maximum:
                    raise ServiceError("AUDIO_TOO_LARGE", 413)
                digest.update(chunk)
            upload.file.seek(0)
            if not size or digest.hexdigest() != spec["audio"]:
                raise ServiceError("JOB_IDENTITY_CONFLICT", 409)
            db = self.connection()
            values = (spec["id"], *(spec[k] for k in FIELDS), language)
            db.execute("INSERT OR IGNORE INTO jobs(id,tenant,owner,request,audio,timeline,generation,language,state) VALUES(?,?,?,?,?,?,?,?,'PREPARED')", values)
            db.commit()  # Durable identity before any native execution.
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT tenant,owner,request,audio,timeline,generation,language,state,result_json FROM jobs WHERE id=?", (spec["id"],)).fetchone()
            if row[:7] != tuple(spec[k] for k in FIELDS) + (language,):
                raise ServiceError("JOB_IDENTITY_CONFLICT", 409)
            if row[7] != "RESULT":
                try:
                    value = {"outcome": "SUCCESS", "transcription": run()}
                except ServiceError as error:
                    # A decoder/validation rejection is a durable terminal
                    # outcome. Interrupted native work is safely recomputable.
                    if error.status not in (400, 413, 415, 422):
                        raise
                    value = {"outcome": "REJECTED", "code": error.code, "status": error.status}
                payload = json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False)
                if len(payload.encode()) > 65536:
                    raise ServiceError("INTERNAL_ERROR", 500)
                db.execute("UPDATE jobs SET state='RESULT',result_json=? WHERE id=? AND state='PREPARED'", (payload, spec["id"]))
            db.commit()  # Fsync precedes HTTP success and backend completion.
            return self.observe(spec)
        except sqlite3.OperationalError as error:
            if "locked" in str(error).lower():
                raise ServiceError("SERVICE_BUSY", 429) from None
            raise ServiceError("JOB_STORAGE_UNAVAILABLE", 503) from None
        finally:
            if db is not None:
                db.close()  # Rolls back an interrupted execution transaction.
            upload.file.close()


def job_spec(request, job_id=None):
    import re
    value = job_id or request.headers.get("x-asr-job-id", "")
    if not re.fullmatch(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}", value):
        raise ServiceError("INVALID_JOB_IDENTITY", 400)
    spec = {"id": str(uuid.UUID(value))}
    for key in FIELDS:
        val = request.headers.get("x-asr-" + key, "")
        pattern = r"[1-9][0-9]{0,15}" if key == "generation" else r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}" if key == "timeline" else r"[a-f0-9]{64}"
        if not re.fullmatch(pattern, val):
            raise ServiceError("INVALID_JOB_IDENTITY", 400)
        spec[key] = val
    return spec
