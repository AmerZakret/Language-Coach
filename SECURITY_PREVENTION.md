# Credential prevention controls

The scanner uses Gitleaks 8.30.1's maintained provider rules plus independent
repository generic rules. The release archives are SHA-256 pinned in
`.security/gitleaks-lock.json`; each run verifies the executable against its
verified archive. Scans are offline. Only explicit tool installation downloads
the official release into ignored `.secret-tools/`; no global install is used.

## Local setup (opt-in)

From the repository root with Node 22.14+ and Git available:

```sh
node scripts/secret-tool.cjs install
node scripts/install-secret-hooks.cjs
```

The second command is explicit authorization to install **local** pre-commit and
pre-push hooks. It never changes local/global Git configuration. Existing hooks
and `core.hooksPath` configurations are preserved: conflicting setups stop for
manual integration. The setup is idempotent; linked worktrees use Git's actual
hooks directory. Keep the scanner sources, policy and tool cache available.
The current corrective task prepares this setup but does not run it here.

The pre-commit hook reads the actual index, so unstaged edits cannot conceal a
staged secret. Pre-push reads Git's negotiated tip/base IDs on stdin and checks
every pushed branch, its full tip tree and intermediate commits. It never
forwards the remote URL or contacts a service. Unavailable objects/tooling,
malformed input, unresolved index conflicts and size bounds fail closed. Fetch
missing history explicitly before retrying; scanners never auto-fetch.

## Manual and CI use

```sh
node scripts/secret-scan.cjs staged
node scripts/secret-scan.cjs current
node scripts/secret-scan.cjs current --include-untracked
node scripts/secret-scan.cjs publication --base origin/migration/postgresql-primary --tip HEAD
node scripts/quality-check.cjs security
```

The publication command scans every commit not reachable from the supplied base,
including introduced-then-removed material and merge changes. Select the actual
publication target, not an arbitrary recent commit. The default base is the
configured upstream; without one, supply `--base`. Local quality checks also
scan all current source and commits after the immutable reviewed checkpoint.
Staged/current scans never exempt historical exposed blobs.

The `secret-security` Actions job runs on **every push, pull_request and
workflow_dispatch**, without branch/path filters or continue-on-error. It checks
the current tree and the event's commit range; a new branch/manual dispatch uses
the reviewed checkpoint as its base, while still scanning the full current tree.
All five existing quality jobs require this job. Checkout fetches full history
without persisting credentials. The job has only `contents: read`, no injected
application secrets, no deployment step and no OIDC/write grant. A repository
administrator must separately require `secret-security` in branch/ruleset
protection; adding the job does not change remote settings. CI runs after a push,
so local hooks and GitHub push protection remain necessary before publication.

## Reviewed exceptions and safe diagnostics

`.security/secret-policy.json` contains **no secret values or secret hashes**.
Historical records are exact original commit/path/Git-blob identities reviewed in
SEC-01. They do not certify revocation and cannot excuse a new commit, staged
copy, current copy, or copied filename. Historical contents are not reloaded for
these original identities. Mongo revocation and remote JWT remediation remain
separate incident requirements.

Existing fixture/prose exceptions name exact path, full canonical Git blob,
rule and line. Every blob must already exist at reviewed commit
`70d330b9039c615432a21646258f123bd57580e7`. There are no directory exclusions or
inline allow comments; a changed file or copied secret loses its exception.
That checkpoint is also pinned in scanner code, so changing the policy alone
cannot approve a newly introduced blob or a newer historical exception.
New tests should generate unissued canaries in memory. Never baseline a real
credential or add blanket test-directory exclusions. Exception maintenance
requires independent review, scanning the proposed policy and explicit approval
of any future reviewed checkpoint; there is no automatic baseline-update command.

Only rule IDs, line numbers, safe paths, commit IDs and counts are reported.
Scanner input and provider reports stay in memory; stderr/parser errors, matches,
tokens and credential fingerprints are never emitted. Provider allow comments,
arbitrary ignore files and inherited scanner configuration cannot bypass the
wrapper. NUL/UTF-16 content is inspected; files over 16 MiB block rather than
silently skip. This is pattern detection, not proof of credential validity or
coverage of every encrypted/archive format.

Generic rules also inspect multiline/triple-quoted literals and losslessly
valid inline Base64/base64url tokens, up to three decoding layers and a 16 MiB
decoded-byte budget per file. Decoded findings point to the original encoded
line; decoded content never enters diagnostics. Split/dynamic constructions and
arbitrary encodings are not claimed as universally detectable.

Git reads disable replacement objects, external diff/text conversion, filesystem
monitor commands and signature display. A local replacement ref cannot substitute
safe bytes for the actual index/history object. Provider execution must produce
a valid JSON report consistent with its exit code; missing/malformed reports,
signals, timeouts and execution errors block the gate.

Interpolation-looking strings in literal JSON/ordinary quoted code are not
treated as runtime injection. Existing Compose substitutions have exact reviewed
blob exceptions. Tests generate unissued canaries and construct Git objects,
indexes and installed hooks only in ignored synthetic repositories; they verify
that the real project's index and refs never change.
Quoted constants inside template markers and JavaScript's non-interpolated
dollar text are blocked; named runtime references remain supported.

## Updates and GitHub generic coverage

Review upstream security/rule updates regularly. Update the pinned release and
official archive digests, rerun positive/negative and full applicable quality
gates, and independently review any changed exceptions. Never use a floating
binary/action version or download rules during an offline scan.

The last read-only settings review found GitHub secret scanning and push
protection enabled, generic/non-provider patterns disabled. The API does not
record the disabling actor/reason. This is a personal repository; current GitHub
documentation lists generic-pattern availability for organization-owned Team
repositories with Secret Protection. Owner UI/entitlement confirmation is needed;
do not infer that the setting was disabled because of false positives. No remote
setting was changed. Native GitHub patterns differ from this local engine, so a
local noise count is not a prediction of GitHub's exact alert count.

The reviewed local generic scan produced fixture/prose noise; exact exceptions
keep it actionable while still blocking new generic signing keys, passwords,
credential-bearing Mongo/PostgreSQL URLs, provider tokens, JWTs and private keys.
If native generic patterns are available, an owner should review/enable suitable
coverage and require the CI check separately. Never bypass a real push-protection
finding just to publish.

References: [Gitleaks](https://github.com/gitleaks/gitleaks),
[GitHub generic patterns](https://docs.github.com/en/code-security/how-tos/secure-your-secrets/detect-secret-leaks/enabling-secret-scanning-for-generic-patterns).
