# server.ts wiring layer — context note

**Controlling docs:** [../../ARCHITECTURE.md](../../ARCHITECTURE.md) (components, four-principal model), [../../CLAUDE.md](../../CLAUDE.md) (gates, runtime bundle, module placement rules), [../bot-manifest-protocol.md](../bot-manifest-protocol.md) (manifests are advertisements, not grants), [../THREAT-MODEL.md](../THREAT-MODEL.md).
**Files:** `server.ts`, plus the sibling modules it wires: `admin.ts`, `manifest.ts`, `acp-adapter.ts`, `slack-delivery.ts`; bundle tooling `scripts/build-runtime.mjs` and the generated `scripts/slack-channel-runtime.mjs`.

## Purpose
`server.ts` is the stateful runtime. It loads tokens, creates the Slack clients and the MCP server, registers the eight tools, routes Socket Mode events, and starts the supervisor timers. Its logic belongs elsewhere: pure decisions live in `lib.ts`, `policy.ts`, `manifest.ts` or another side-effect-free sibling, and `server.ts` binds them to process state.

## Interfaces
- Module load, top to bottom: the `bun server.ts --verify-audit-log <path>` short-circuit, a `SENDABLE_ROOTS` check (exit 1 if invalid), `ensurePrivateDir()` on `STATE_DIR` and `INBOX_DIR`, `loadEnv()`, then the clients and `mcp`. `main()` opens the journal, applies the admin boot guard, creates the supervisor, starts the reaper and delivery timers, connects MCP stdio, and only then resolves bot identity and starts Socket Mode.
- Tools: each one exists in four places in `server.ts`: a Zod input const, an entry in `toolSchemas`, an entry in the tools/list array, and an entry in `toolHandlers`. The handlers are `executeReply()`, `executeReact()`, `executeEditMessage()`, `executeFetchMessages()`, `executeDownloadAttachment()`, `executeListSessions()`, `executeReadPeerManifests()` and `executePublishManifest()`. The tools/call handler validates the arguments against `toolSchemas`, returns a tool error on mismatch, and builds a `ToolContext`. The handler runs inside `runTracked()`, keyed by `toolSessionKey()`, so a call on a live session counts as in-flight work for the reaper, quiesce and shutdown. Every result passes through `scrubToolResult()`.
- Socket events: `message` and `app_mention` go to `handleMessage()`. That runs `isDuplicateEvent()`, then the server `gate()`, then one of drop, pair or deliver. Deliver calls `tryDispatchAdminVerb()` and then `deliverEvent()`. The `interactive` event handles `perm:allow|deny|more` buttons; any other button goes to `handleButtonClick()`.
- MCP notification: `permission_request` runs the policy evaluator, then either auto-allows, denies with the context stripped (`recordPolicyDenyToJournal()`, `buildDenyNotificationParams()`), or posts Block Kit buttons.
- Exported for tests: `toolSchemas`, `activateAndTouch()`, and re-exports of `mapAcpSessionCancel()` and the policy-dispatch builders.

## Invariants
- Server wrappers, not lib functions. `gate()`, `assertSendable()`, `assertOutboundAllowed()` and `assertNoSecretValues()` are declared in both files. The `server.ts` versions bind process state (access, roots, `STATE_DIR`, delivered threads, live secret values) and call the `lib.ts` versions, which `server.ts` imports under aliases with a `lib` prefix. Tool code receives the wrappers through `ToolContext`.
- Tokens: `loadEnv()` exits if `.env` is missing, chmods it to 0o600 on every boot, and requires the `xoxb-` and `xapp-` prefixes. It derives the outbound secret-value set and the inbound placeholder map from `SECRET_DECLARATIONS` (`buildSecretValueSet()`, `buildSecretPlaceholderMap()`). It never writes `.env`; the configure skill does.
- State files: `saveAccess()` writes `access.json` through a pid-suffixed tmp file with mode 0o600, then renames it. `loadAccess()` moves a corrupt file aside as `access.json.corrupt.<ms>` and returns the defaults. `server.ts` creates `STATE_DIR` and `INBOX_DIR` through `ensurePrivateDir()` (lib), which creates them 0o700 and tightens an existing directory to 0o700 on every boot; the 0o700 session directories come from `sessionPath()`.
- Advertisements are not grants. `manifest.ts` is imported by `server.ts` only. depcruise enforces `no-policy-imports-manifest` and `no-admin-imports-manifest`, and `no-journal-imports-policy` keeps the journal independent of policy. `server.ts` computes the policy digest and passes it to the journal as a string.
- Admin verbs are not MCP tools. A test scans `server.ts` for any tool name starting `admin.`.
- Stdout is the MCP protocol channel. Log only with `console.error` or `defaultLog()`.
- Complexity: `scripts/crap-score.ts` fails a function over 30. The highest in `server.ts` at HEAD is `deliverEvent()` at 29, so it has one branch of headroom. Extract a helper rather than add a branch. `PRODUCTION_FILES` covers only six modules; the siblings are not scanned.

## Security boundary
Everything inbound is untrusted: Slack events, button payloads and tool arguments from the model. The guards are the inbound `gate()`; `assertOutboundAllowed()` on every tool that names a channel (`list_sessions` names none and reads only the local state directory); `assertSendable()` on attachment paths; `assertNoSecretValues()` through `guardOutboundSecretValues()` on reply and edit text, blocks, snippets and file bodies; the strict Zod tool schemas; `scrubToolResult()` on the way back; and `assertPublishAllowed()` plus the rate and size gates on `publish_manifest`. `executePublishManifest()` waits up to 5 s for bot identity, then calls `assertManifestIdentityResolved()` rather than publish with an empty id.

## Effects
- Env: SLACK_STATE_DIR, SLACK_SENDABLE_ROOTS, SLACK_ACCESS_MODE, SLACK_TMUX_SESSION, SLACK_AUDIT_LOG, SLACK_SESSION_IDLE_MS, SLACK_MAX_CONCURRENT_SESSIONS, SLACK_DELIVERY_POLL_MS.
- Slack Web API from the tool handlers, the pairing reply, the permission relay, mute-expiry notices and the manifest pins. Socket Mode starts with bounded retries (`classifySocketStartError()`, `nextSocketStartBackoffMs()`).
- Child processes: only the tmux key sender from `createTmuxSendKeys()`, which passes an argv array with no shell.
- Process exit: `shutdown()` on SIGINT, SIGTERM, stdin end or close, or the transport closing. A 3 s force-exit backstops it.

## The committed runtime bundle
`.mcp.json` runs `node scripts/slack-channel-runtime.mjs`. That file, `scripts/slack-channel-runtime.LICENSES.txt` and `scripts/slack-channel-runtime.provenance.json` are generated by `node scripts/build-runtime.mjs` from `server.ts` and everything it imports. Rebuild and commit all three after any change to a module `server.ts` imports, to `package.json`, to `bun.lock`, to `tsconfig.json` or to the builder. Build from a clean `bun install --frozen-lockfile`. `node scripts/build-runtime.mjs --check` is CI's first gate. The builder and `package.json` are pinned in `.harness-hash`, so after editing either, rebuild first and run `scripts/audit-harness init` last.

## Tests
- `bun test server.test.ts -t 'MCP tool input schemas|Supervisor wiring|mapAcpSessionCancel'`. The schema tests use copies of the Zod consts, so update both.
- `bun test server.test.ts -t 'ccsc-3w0|ccsc-gjm|ccsc-yl6k9'` for admin parsing, dispatch and the virtual-tool scan; `bun test features/runner.test.ts` for the admin and gate scenarios.
- `bun test server.test.ts -t '31-A|31-B'` for manifests; `bun test server.test.ts -t 'inbound secret-value scrub|assertSendable'`.
- `bun test slack-runtime-build.test.ts` checks the bundle is reproducible. `bun test slack-runtime.test.ts` needs Docker and the pinned image; it asserts the exact eight-tool list.
- `bun scripts/crap-score.ts --threshold 30`.

## Common mistakes
- Importing `server.ts` from a test or a module. It calls `main()` and exits without a `.env`. Put new logic in a sibling module and test that.
- Calling the `lib.ts` `gate()` or `assertSendable()` from tool code instead of using the `ToolContext` wrappers.
- Adding a tool in one place only. All four registrations, the test schema copy, the runtime test's tool list and a bundle rebuild must change together.
- Importing `manifest.ts` from `policy.ts` or `admin.ts`, or letting manifest content reach the policy evaluator.
- Trusting stale docs. CLAUDE.md says the top function sits at exactly 30; it is 29. `mapAcpSessionCancel()` is only re-exported; no transport calls it at HEAD.
- Writing to stdout. Also, do not let a journal failure break delivery: for ordinary events use the `server.ts` `journalWrite()`, which is fire-and-forget and never throws. The policy-deny path awaits the journal deliberately, so the record exists before Claude is told. The supervisor has its own nested function of the same name.

## Recovery
- Boot exits: read stderr for `[slack] No .env found`, a token prefix error, a sendable-roots error, a policy parse failure, or the admin-commands guard (a channel enables admin commands while SLACK_TMUX_SESSION is unset).
- Tool failures: `Invalid arguments for tool` means a schema mismatch. Look for `gate.outbound.deny` and `exfil.block` events in the journal (`bun server.ts --verify-audit-log <path>`).
- CI bundle failure: rerun `node scripts/build-runtime.mjs` after a frozen install, then commit the three files.
