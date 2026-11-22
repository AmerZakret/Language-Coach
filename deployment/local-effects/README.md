# Isolated WP2 effects validation

These tools never activate the application PostgreSQL database. MongoDB remains
the normal application authority. All endpoints, credentials and fixtures here
must belong to an explicitly disposable local run.

`run.cjs test RUN_DIRECTORY EVIDENCE_LABEL --all` runs the complete combined
PostgreSQL suite. Evidence labels must be fresh; retries reuse the same verified
Compose project and volumes. Existing resources are not automatically adopted.
The optional `reuse-ownership.json` must preserve the original volume identity
and record the three verified PostgreSQL peers and preserved containers.

Real ASR acceptance additionally requires the cached approved Whisper artifacts,
a private authenticated `http://pronunciation:8001` service, and the opt-in
SQLite job store on retained synthetic storage. `asr-configuration.json` contains
only generated local service credentials and its `wp2-` binding; never commit it.
The exact artifact fingerprint is pinned in `EffectsSpeech` and `durable_jobs.py`.
The synthetic Windows voice fixture is `migration-wp2/asr-speech.wav` beneath the
ignored validation directory. No real media or model download is required.
Missing prerequisites fail acceptance; the tests never substitute transcripts.

`gemini.cjs live-recovery RUN_DIRECTORY EVIDENCE_LABEL` separately allows at most
one real synthetic Gemini generation. The established ConfigModule loader reads
the existing key; it travels over stdin and is not mounted or logged. Ordinary
tests keep vendor transport deterministic. Live validation requires explicit
user authorization and is classified as external Gemini inference.

ASR computation is replayable; publication is durable and fenced. Unknown Gemini
execution is never regenerated. A recovery may durably settle an observed
external outcome before application persistence when another orphan blocks normal
admission; the application remains unfinished until its own commit succeeds.
Complete media exclusion across MongoDB, other stores and credentials, production
IAM, independent trust and fleet adoption remain outside this local proof.
Deletion, unlink, INSTALL, IMPORT, RECONCILE and cutover remain disabled.
