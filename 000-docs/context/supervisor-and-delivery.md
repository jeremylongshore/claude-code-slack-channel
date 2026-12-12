# Session supervisor and crash-safe delivery — context note

**Controlling docs:** [../session-state-machine.md](../session-state-machine.md) (lifecycle, on-disk layout, obligation schema contract, invariants), [../../ACCESS.md](../../ACCESS.md#state-directory-layout) (state directory layout), [../ADR-002-architecture-patterns-from-peer-runtime-audit.md](../ADR-002-architecture-patterns-from-peer-runtime-audit.md) (durable-reply addendum), [../audit-journal-architecture.md](../audit-journal-architecture.md) (outbox and journal never cross).
**Files:** `supervisor.ts`, `slack-delivery.ts`, the session and delivery helpers in `lib.ts`; wiring in `server.ts`.

## Purpose
`SessionSupervisor` is the only code that creates, transitions or releases a session, one per `SessionKey`. Each session is one file under `sessions/<channel>/<thread>.json` (or `sessions/<channel>/<userId>/<thread>.json` for a per-user key). The same file carries the reply-delivery outbox: a reply is recorded as a `pending` `DeliveryObligation` before Slack is called, then delivered inline or by the poller (the supervisor's drainOutbox method). `slack-delivery.ts` binds that logic to a real Slack web client.

## Interfaces
- `createSessionSupervisor()` takes `SupervisorOptions` (state root, log, clock, idle and lease TTLs, journal, concurrency cap) and returns a `SessionSupervisor`.
- Supervisor methods: activate (load, or create when given an owner; single-flight per key; rejects while quarantined or at the cap), quiesce, deactivate (rejects unless the handle is quiescing), reapIdle, clearQuarantine, recoverOnStartup (returns `RecoveryReport`), pendingDeliveries, drainOutbox (takes a send function, returns `OutboxDrainReport`), trackWork, and shutdown. trackWork registers a tool call against a session key and returns a release function. An active live handle takes the work at once, and a handle that activates for the key while the call runs inherits it, but trackWork never activates anything itself. shutdown waits for activations already in progress, aborts in-flight work, quiesces and deactivates every live handle in parallel, leaves quarantined ones alone, and makes later activate calls reject. `runTracked()` wraps a call in trackWork.
- `SessionHandle`: read-only snapshot plus update, heartbeat, recordTurnStart, recordTurnEnd, recordTerminalDelivery and recordTerminalDeliveries. `ConcreteHandle` is the private implementation.
- Lease helpers: `Lease`, `isLeaseStale()`, `heartbeatLease()`, `classifyRecovery()`, `DEFAULT_LEASE_TTL_MS`, `DEFAULT_MAX_DELIVERY_ATTEMPTS`, `DEFAULT_IDLE_MS`. Env parsing: `resolveIdleMs()`, `resolveLeaseTtlMs()`, `resolveMaxConcurrentSessions()`.
- `lib.ts` persistence: `sessionPath()` validates the components, creates the leaf directory at mode 0o700 and checks realpath containment; `saveSession()` writes a tmp file with flag `wx` and mode 0o600, chmods it and renames it; `loadSession()` realpaths, then parses with `SessionSchema`; `listSessions()` returns `SessionSummary` rows without the body.
- `lib.ts` delivery: `deliveryIdempotencyKey()` returns `ccsc-reply:<id>`; `makeIdempotentSend()` wraps an `IdempotentSendDeps` (find-delivered and post functions) into the send that drainOutbox consumes; `classifyDeliveryError()` checks `NON_RETRYABLE_SLACK_ERRORS`; `extractSlackErrorCode()`; `computeBackoffMs()`; `ExfilBlockedError`.
- `slack-delivery.ts`: `createDeliverySendDeps()` (production `IdempotentSendDeps`), `createReplyPoster()`, `deliverReplyDurably()`, `deliverChunkedReplyDurably()`, `beginDurableStream()`, `deliverFileReplyDurably()`, `sendFileObligation()`, `sendSnippetObligation()`, `createFileSendDeps()`, `createSnippetSendDeps()`. Each durable entry point throws `DurableUnavailableError` before recording anything if the session cannot be activated or holds no lease.

## Invariants
- Only the supervisor writes session files. `server.ts` touches sessions through `activateAndTouch()` and the durable-delivery functions, never through `saveSession()`.
- Writes to one handle are serialised through its write queue. A fenced update (one given a lease token) with a superseded token or a lapsed heartbeat quarantines the handle and does not call the update function. A failed save also quarantines it and keeps the previous in-memory snapshot.
- `quarantined` is sticky inside the process: activate rejects with the first error as `cause` until the clearQuarantine method runs. The quarantine map lives only in memory, and nothing in `server.ts` calls clearQuarantine.
- The obligation is recorded before the send. The handle's recordTerminalDeliveries method appends every obligation in one atomic save, in the order the caller passes; `deliverFileReplyDurably()` passes text, then snippets, then files. The ids are `<id>:<i>`, `<id>:snippet:<k>` and `<id>:file:<j>`.
- Idempotency: `createReplyPoster()` is the only place that stamps `DELIVERY_METADATA_EVENT_TYPE` plus the key into Slack message metadata. The find-delivered function scans `conversations.replies` for it, and returns `null` when there is no thread.
- drainOutbox re-checks the lease with heartbeat before every send and again before persisting. On lease loss it skips the obligation without calling a fenced update, so a lost lease in the poller never quarantines the session. A non-retryable code or an `ExfilBlockedError` marks the obligation `dead` straight away; a retryable failure is retried with `computeBackoffMs()` until `DEFAULT_MAX_DELIVERY_ATTEMPTS`, then marked `dead` with its last error recorded.
- `SessionSchema` is strict at the top level and on `key`; obligation records pass unknown fields through (see "Obligation schema contract" in the controlling doc).

## Security boundary
The key's channel, thread and user id come from Slack event payloads. `sessionPath()` rejects `.`, `..` and any character outside the allowed set, and refuses a directory that resolves outside the state root (CWE-22). `loadSession()` repeats the realpath check on the file. File obligations re-run the path guard and the secret-value guard on every upload, including poller redelivery, on bytes read once (`createFileSendDeps()`). `main()` injects the `server.ts` wrapper `assertSendable()`, which calls the `lib.ts` function of the same name with the inbox, the sendable roots and the state directory bound in. Snippets re-run the secret-value guard. The poller does not re-run the outbound gate. That is why `beginDurableStream()` marks a failed stream `dead` instead of leaving it pending.

## Effects
- Disk: `sessionPath()`, `saveSession()`, `loadSession()` and `listSessions()` under the state root. `deactivate` performs one final save.
- Slack: `chat.postMessage` with metadata (`createReplyPoster()`), `conversations.replies` (find-delivered and `findSharedFile()`), and the files upload v2 call (file and snippet deps).
- Logs: supervisor events go to stderr as JSON lines through `defaultLog()`; stdout is the MCP channel. The journal gets `session.activate`, `session.quiesce`, `session.deactivate`, `session.activate_rejected` and `session.recovery.*` when a journal is configured.
- Timers (in `main()`): reapIdle every 60 s; drainOutbox once at boot, then every SLACK_DELIVERY_POLL_MS (default 15000 ms). Both are unref'd and cleared by `shutdown()` in `server.ts`.

## Tests
`server.test.ts` (`describe` blocks named after the bead or function):
- `bun test server.test.ts -t 'ccsc-o7x'`: lease, recovery sweep, outbox, error classification, drainOutbox, idempotency key, Slack adapter, all durable deliveries.
- `bun test server.test.ts -t 'createSessionSupervisor|SessionSupervisor quarantine|SessionHandle.update'`: activate, quiesce, deactivate, reapIdle, quarantine.
- `bun test server.test.ts -t 'sessionPath|saveSession|loadSession|listSessions|migrateFlatSessions|session persistence'`: path guard, atomic writer, loader.
- `bun test server.test.ts -t 'ccsc-2kw'`: snippet delivery.

## Common mistakes
- Assuming crash recovery runs. `recoverOnStartup()`, `recordTurnStart()` and `recordTurnEnd()` have no production caller by design: ADR-002 records that CCSC has no turn loop. They are kept as tested library code with no current consumer.
- Expecting work tracking on a per-user-session channel. `toolSessionKey()` builds the key from the tool call's channel and thread, with no user, so it matches no per-user handle and the call runs untracked.
- Retrying after `deliverReplyDurably()` returns `queued`. The poller already owns the obligation, so a retry double-posts.
- Posting a reply with `chat.postMessage` directly instead of through `createReplyPoster()`. Without the metadata stamp, dedup cannot see the post.
- Adding a top-level field to `Session` without changing `SessionSchema`. The loader rejects the file and the key is quarantined.
- Per-user keys hit exactly this at HEAD. The create branch of activate saves `key.userId`, `SessionSchema` rejects it, so the next fresh activation of a per-user session (after a reap or a restart) is quarantined. `listSessions()` also skips per-user subdirectories, so the recovery sweep and pendingDeliveries never see them. Durable delivery activates the shared `(channel, thread)` key.
- Trusting stale doc comments. `IdempotentSendDeps` says its adapter lives in `server.ts`, but it is `createDeliverySendDeps()`. `migrateFlatSessions()` says `server.ts` calls it at boot, but nothing does.
- Putting Slack SDK imports in `lib.ts`. Keep them in `slack-delivery.ts`.

## Recovery
1. Read stderr. Look for `session.activate_error`, `session.update_error`, `outbox.lease_lost`, `outbox.persist_error`, `outbox.activate_error`, and the server's `[slack] outbox: dead-lettered obligations` line.
2. Inspect the session file. Look at `outbox` entries with `state: 'dead'` and their recorded last error, and at any leftover in-flight-turn marker.
3. A quarantined key stays blocked until the process restarts. Fix or move the file first, or the next load quarantines it again.
4. Check the authoritative journal (`bun server.ts --verify-audit-log <path>`) for `session.*` events. Obligations are never journaled.
