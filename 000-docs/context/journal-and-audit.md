# Audit journal and signing — context note

**Controlling docs:** [../audit-journal-architecture.md](../audit-journal-architecture.md), [../key-management.md](../key-management.md); threat T8 in [../THREAT-MODEL.md](../THREAT-MODEL.md).
**Files:** `journal.ts`, `crypto.ts`, `audit-key-loader.ts`, `audit-key-cli.ts`, `scripts/audit-key.ts`. Wiring: `main()`, `journalWrite()` and `postAuditReceiptIfEnabled()` in `server.ts`. Helpers: `resolveJournalPath()`, `parseVerifyArg()`, `formatVerifyResult()` and the audit-receipt builders in `lib.ts`.

## Purpose
`journal.ts` keeps the authoritative, append-only, hash-chained record of security decisions, optionally signed with Ed25519 (journal v2). The Slack-thread "projection" is a separate, best-effort mirror; it is not the record.

## Interfaces
- `JournalWriter`: its static open method takes `WriterOptions` (path, initialPrevHash, signingKey, policyDigest) and returns a writer. Its writeEvent method takes a `WriteInput` and returns the framed `JournalEvent`. setPolicyDigest updates the attestation; close releases the file.
- `JournalEvent`: strict Zod schema (v 1 or 2, seq, prevHash, hash, optional signature, optional `policy_attestation`). `EventKind` has 37 kinds; `Outcome` and `Actor` are its enums.
- `canonicalJson()`: JCS subset. Only integer numbers; it throws on undefined, non-integers, functions and bigints. `sha256Hex()` and `createBootAnchor()` support it.
- `redact()` / `redactEventFields()`: replace matches of `TOKEN_PATTERNS` (exposed by `tokenPatterns()`) with [REDACTED:kind]. Only `input` and `reason` are redacted. `truncate()` / `truncateEventFields()` cap each string at `TRUNCATION_LIMIT_DEFAULT` (2048).
- `verifyJournal()`: takes a path and `VerifyOptions` (initialPublicKey, pinnedGenesisHash, v2FloorSeq). It returns the `VerifyResult` from `journal.ts`, which differs from the one in `nonce-hitl.ts`: ok with a count, or the first `VerifyBreak`. It never throws on bad data.
- `crypto.ts`: `Ed25519KeyPair` type plus `generateKeyPair()`, `parseKeyPairYaml()`, `serializeKeyPairYaml()`, `signBytes()`, `verifySignatureBytes()` and `derivePublicKey()`.
- `loadSigningKey()` returns an `AuditSigningResolution` (`loaded`, `disabled` or `error`). It runs `sops -d` on `DEFAULT_AUDIT_KEY_PATH` by default and never throws. `parseNoAuditSigningFlag()` reads `--no-audit-signing`.
- `runAuditKeyCli()` dispatches to `auditKeyInit()` / `auditKeyRotate()` through `AuditKeyCliDeps`, using `parseAuditKeyArgv()`. Run it as `bun scripts/audit-key.ts init` or `bun scripts/audit-key.ts rotate --reason=scheduled-90day --confirm-bridge-stopped`.
- `bun server.ts --verify-audit-log <path>`, with optional `--min-events n`, `--expected-genesis-hash hex` and `--v2-floor-seq n`. Exit codes: 0 means intact, 1 a break or too few events, 2 a verifier error.
- Projection: `shouldPostAuditReceipt()`, `buildAuditReceiptMessage()`, `buildAndPostAuditReceipt()` and `enforceAuditReceiptCap()` in `lib.ts`, selected by the audit field on `ChannelPolicy` (`AuditMode`).

## Invariants
- `hash = sha256(prevHash + canonicalJson(event without hash or signature))`; the signature covers those same bytes. The writer's _doWrite method runs the fixed order: validate, `dropUndefined()`, redact, truncate, hash, sign, parse, then write and fsync. Chain state advances only after a successful write. A write failure marks the writer broken, and every later write rejects.
- One writer per path per process (`ACTIVE_PATHS`). Across processes nobody checks: `auditKeyRotate()` refuses to run unless you pass `--confirm-bridge-stopped`.
- A signing key gives v2 events; no key gives v1. `validateVersionFieldExclusivity()` rejects v1 events that carry v2 fields. The verifier rejects a v1 event after a v2 one, and `checkVerifyAnchors()` adds the genesis and v2-floor anchors.
- Hot paths must not fail on a broken journal. `journalWrite()` returns without waiting and logs errors to stderr, and it does nothing when the journal is not configured. The journal is opt-in, through `--audit-log-file` or the SLACK_AUDIT_LOG env var (`resolveJournalPath()`).
- Import ban: `journal.ts` must never import `policy.ts`. `.dependency-cruiser.js` enforces this with `no-journal-imports-policy`. The policy digest arrives as a hex string, computed in `main()` by `policyDigest()`. The reverse import (`policy.ts` using `canonicalJson()`) is allowed.
- The projection has four invariants (audit-journal-architecture.md and CLAUDE.md):
  1. It never blocks a tool call: `buildAndPostAuditReceipt()` catches errors and reports them through its onError callback.
  2. It never writes to the journal: `postAuditReceiptIfEnabled()` has no journal call.
  3. Our own receipts are dropped as `self.echo` by `handleBotEvent()` inside `gate()` in `lib.ts`. The `gate()` in `server.ts` is a wrapper that supplies the production options.
  4. In full mode only redacted input may appear. Today nothing does: at HEAD, `'compact'` and `'full'` post the same pre-execution receipt (tool name plus correlation id), and nothing reads `auditReceipts` after it is written (it is capped at `AUDIT_RECEIPTS_MAX`).

## Security boundary
Event payloads carry text that Claude and Slack users wrote (tool input echoes, reasons). Redaction catches only six token shapes. Anything else stays in plaintext, which is why the file is created with mode 0600. The signing key is decrypted in memory from SOPS and never written in plaintext by the loader. An unsigned v1 chain detects edits but not a rewrite by someone who can write the file (head shear plus rechain); only signatures and the verify anchors close that gap. Admin events never record the nonce.

## Effects
- `JournalWriter`: opens the file with append mode at 0600 and calls fsync after every line.
- `verifyJournal()`: reads the file.
- `loadSigningKey()`: spawns sops through execFile, in argv mode.
- `audit-key-cli.ts`, through `scripts/audit-key.ts`: writes a plaintext temp file at 0600, runs `sops --encrypt --in-place`, renames files, archives the old key and appends `system.key_rotation`.
- `postAuditReceiptIfEnabled()`: calls Slack `chat.postMessage`.
- `main()`: writes `system.boot` (with the anchor in its input on a fresh chain); shutdown writes `system.shutdown`.

## Tests
- `bun test server.test.ts -t 'JournalEvent|canonicalJson|JournalWriter|redact|resolveJournalPath|parseVerifyArg|formatVerifyResult|verifyJournal|Journal v2|crypto\.ts primitives|ccsc-uge|ccsc-l1f|AuditReceipt|audit-receipt self-echo|shouldPostAuditReceipt|Journal event wiring'` (240 tests).
- `bun test features/runner.test.ts -t 'Audit chain'` runs the pinned `features/audit_chain_verifier.feature`. `bun test features/jcs-interop.test.ts` checks `canonicalJson()` against `features/jcs-vectors.json`, which is pinned by `.harness-hash`.

## Common mistakes
- Adding a branch to `verifyJournal()`. Its CRAP score is 29 against a ceiling of 30, so put new checks in a helper the way `checkSeqContinuity()` and `checkVerifyAnchors()` do.
- Adding an event field or kind without bumping the schema and updating the design doc first; the schema is strict, so a stray field throws.
- Passing a non-integer number (a float, NaN) anywhere in an event's input: `canonicalJson()` throws, and the event is lost. The writer stays usable.
- Putting secrets in the toolName, ruleId or correlationId fields: they are not redacted.
- Editing `TOKEN_PATTERNS` without the design-doc change.
- Calling writeEvent directly on a hot path instead of `journalWrite()`, or awaiting it. Only the places where ordering matters await: the deny path, boot and shutdown.
- Assuming `--no-audit-signing` disables signing. It matters only when the key file is missing; an existing key is still loaded.
- Assuming setPolicyDigest is wired. Nothing in `server.ts` calls it.
- Verifying a signed chain with `--verify-audit-log`. The CLI passes no public key, so it fails at the first signed event ("no public key was provided"). Call `verifyJournal()` with initialPublicKey instead.

## Recovery
Start with the journal itself (`~/.claude/channels/slack/audit.log` or the configured path), never the Slack receipts. Run `bun server.ts --verify-audit-log <path> --min-events n`; the FAIL: block gives the line, seq and reason. A `JournalWriter is broken` error or a `[slack] journal.writeEvent failed` line on stderr means writes stopped: fix the disk or permissions and restart, because the writer does not recover. If the boot exits with `audit journal open failed`, the file's last line is not a valid `JournalEvent`, or the file cannot be opened. If it exits with `audit-signing key load failed`, see `../key-management.md`.
