# Outbound path and file guard — context note

**Controlling docs:** [THREAT-MODEL.md](../THREAT-MODEL.md) (outbound primitives, "Outbound code snippets", T4 token exfiltration, T6 outbound-gate bypass, invariants 2 and 3), [ARCHITECTURE.md](../../ARCHITECTURE.md). Sendable roots: [ACCESS.md](../../ACCESS.md).
**Files:** `lib.ts` (guards), `server.ts` (wrappers and tool handlers), `stream-reply.ts`, `slack-delivery.ts` (durable file and snippet uploads).

## Purpose

Everything Claude sends to Slack passes here. The guards stop four things: posting to a channel or thread the session never heard from, uploading a file from outside the allowlist, sending a live token in text, blocks, file bodies or filenames, and publishing a manifest on behalf of a user who is not allowlisted.

## Interfaces

Lib functions are pure and take their state as parameters. Several `server.ts` functions share their names and bind that state:

- `assertOutboundAllowed()` — lib: `(chatId, threadTs, access, deliveredThreads)`, throws unless the channel is opted in or `deliveredThreadKey()` of (chatId, threadTs) is in the set. Server wrapper: `(chatId, threadTs)`, passes `getAccess()` and the module-level `deliveredThreads`.
- `assertSendable()` — lib: `(filePath, inboxDir, allowlistRoots, stateRoot)`, throws on a blocked path. Server wrapper: `(filePath)`, passes `INBOX_DIR`, `SENDABLE_ROOTS` and `STATE_DIR`.
- `assertNoSecretValues()` — lib: `(payload, secretValues)`, throws if any live secret value is a substring. Server wrapper: `(payload)`, binds the set `loadEnv()` built with `buildSecretValueSet()`.
- `assertPublishAllowed()` — lib only, `(ownerId, access)`, throws unless ownerId is in top-level allowFrom. Called directly by `executePublishManifestGate1()`.
- `redactSecretValues()` — `(text, placeholders)` → `{ text, redactedCount }`; swaps live values for `secretPlaceholder()` strings. Used by `scrubToolResult()` on every tool result.
- `SECRET_DECLARATIONS` / `SecretDeclaration` — the one table of secrets. The value set and the placeholder map (`buildSecretPlaceholderMap()`) are both derived from it.
- `parseSendableRoots()` and `validateSendableRoots()` — parse SLACK_SENDABLE_ROOTS and fail boot if any root does not resolve.
- `streamReply()` (`stream-reply.ts`) — `(StreamReplyOptions, StreamReplyDeps)` → `StreamReplyResult`; the gate, Slack calls and journal are all injected.
- `createFileSendDeps()` / `createSnippetSendDeps()` (`slack-delivery.ts`) — upload adapters that take the guards as injected functions and throw `ExfilBlockedError` on a block.

## Invariants

- **One context, one set of guards.** The MCP dispatcher builds a `ToolContext` holding the server wrappers. Tool handlers call `ctx.assertOutboundAllowed` etc., never the lib functions. The durable path and the outbox poller in `main()` pass the same server wrappers into `createFileSendDeps()` and `createSnippetSendDeps()`.
- **Reply order** (`executeReply()` → `gateReplyOutbound()`): outbound gate first (on a miss, journal `gate.outbound.deny` and throw), then `guardOutboundSecretValues()` over the full text, then over `JSON.stringify` of any blocks, then `findReservedActionId()` rejects a `perm:` action_id. Only after that does `splitReplyCodeSnippets()` run and `gate.outbound.allow` get journaled.
- **Then one of four send paths:** streaming (`executeReplyStreamingPath()`, only when `stream` is set, there are no blocks, and the text is longer than the chunk limit), durable file, single or chunked (`executeReplyFileDurablePath()`, `executeReplyDurablePath()`, `executeReplyChunkedDurablePath()`, which need a thread, a running supervisor and no stream flag), or the direct chat.postMessage loop as the fallback after `DurableUnavailableError`.
- **Files** (`executeReplyFileUploads()`): `assertSendable()` runs on the path, then the secret guard runs on the file body (read as latin1) and on the basename, before filesUploadV2. A block journals `exfil.block` and throws.
- **Snippets** are in-memory text, so they get the secret guard on content and filename but no `assertSendable()`.
- **Streaming** re-runs `assertOutboundAllowed()` before every chat.update, so removing a channel mid-stream stops it. It journals one `gate.outbound.allow` and one `system.stream_finalize`.
- **`assertSendable()` checks in this order:** empty path, any `..` in the raw path, realpath must exist, under the state dir but not under the inbox → blocked, must sit under the inbox or an allowlisted root, basename against `SENDABLE_BASENAME_DENY`, then path components against `SENDABLE_PARENT_DENY_SINGLE` / `SENDABLE_PARENT_DENY_PAIRS`. Error messages never echo the path; `assertNoSecretValues()` never echoes the value.
- The thread key uses raw `thread_ts`: a top-level inbound message opens only the top-level slot of an un-opted channel (a DM, for example). An opted-in channel allows every thread.
- Text and blocks are checked once, when the obligation is recorded. Files are re-checked on every upload and re-upload. The poller does not re-run the outbound gate.

## Security boundary

Tool arguments come from Claude, so they are untrusted: `chat_id`, `thread_ts`, `files`, `text`, `blocks`, and `caller_user_id` for publish_manifest. Zod schemas (`ReplyInput`, `PublishManifestInput`, …) reject malformed calls first. Note that `assertPublishAllowed()` checks the `caller_user_id` that Claude supplies; it limits whose id can be named, it does not prove who asked. `executeReact()`, `executeEditMessage()`, fetch_messages, download_attachment and read_peer_manifests also call the outbound gate; edit_message runs the secret guard as well. Attachment downloads attach the bot token only to URLs that pass `isSlackFileUrl()`. Downloaded files are written with `writePrivateFile()` (lib), mode 0o600 even when overwriting an older file.

## Effects

- Slack: chat.postMessage, chat.update (streaming) and filesUploadV2, all in the `executeReply*` helpers or the `slack-delivery.ts` adapters.
- File reads: `assertSendable()` (realpath), `executeReplyFileUploads()` and the file adapter (read the body).
- Journal: `gate.outbound.allow`, `gate.outbound.deny` and `exfil.block` via `journalWrite()`; `scrubToolResult()` journals `exfil.block` when it redacts.
- Env: SLACK_SENDABLE_ROOTS is read at module load; the secret values come from `.env` in `loadEnv()`.
- Durable paths write obligation records through the supervisor (`beginDurableStream()`, `deliverFileReplyDurably()`).

## Tests

- Lib guards: `bun test server.test.ts -t 'assertSendable|assertOutboundAllowed|assertNoSecretValues|assertPublishAllowed|outbound gate|redactSecretValues|validateSendableRoots|SENDABLE_'`
- Streaming, snippets, upload adapters and the reserved-namespace check: `bun test server.test.ts -t 'streamReply|Snippet|createFileSendDeps|findReservedActionId'`
- Gherkin `features/outbound_reply_filter.feature` and `features/file_exfiltration_guard.feature`: `bun test features/runner.test.ts -t 'Outbound'`
- `gateReplyOutbound()`, `executeReply()` and the other server handlers have no unit tests, because importing `server.ts` runs its boot code. `slack-runtime.test.ts` only checks the bundle's handshake and tool list.

## Common mistakes

- Counting `scrubToolResult()` as an outbound guard. It runs on each tool handler's return value, after the Slack call has already happened, and it redacts secret values from the text going back to Claude. It never stops a post. The checks a reply passes before it is posted are the ones under Invariants.
- Calling the lib `assertSendable()` with only a path. Without the stateRoot argument, the state-dir block is skipped, so state files under an allowlisted root become sendable. Use `ctx.assertSendable` or the server wrapper.
- Sending to Slack from a new tool or path without the outbound gate, the secret guard and journaling. Copy the `gateReplyOutbound()` pattern.
- Splitting or rewriting text before the secret guard has run on the full text and blocks.
- Changing the signature of the lib `assertSendable()`. Its comment says `lib.ts` is vendored by AGP, which is why the secret guard is a separate function rather than a new parameter.
- Echoing the path or the matched value in an error or journal reason.
- Adding a branch to `executeReply()` (cyclomatic 21) or the lib `assertSendable()` (21). Extract a helper the way the `executeReply*` functions were extracted.
- Forgetting to rebuild with `node scripts/build-runtime.mjs` after a change.

## Recovery

- In `audit.log`, look for `gate.outbound.deny` (gate miss or reserved `perm:` id) and `exfil.block` (path or value guard, or a result scrub). The reason names which check fired.
- A legitimate file refused: check SLACK_SENDABLE_ROOTS (absolute, colon-separated, must exist at boot) and the denylists. Files in the inbox are always sendable.
- Reply refused in a DM or thread: no inbound delivery was recorded for that (channel, raw `thread_ts`) in this process. A restart clears `deliveredThreads`.
- Stuck or duplicate durable replies: see the supervisor outbox. Stream obligations are marked dead on in-process failure and redelivered only after a crash.
