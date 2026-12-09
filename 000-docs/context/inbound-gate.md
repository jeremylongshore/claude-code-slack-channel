# Inbound gate — context note

**Controlling docs:** [THREAT-MODEL.md](../THREAT-MODEL.md) (T1, T3, T7, T10 and "Invariants later epics must preserve"), [multi-agent-channels.md](../multi-agent-channels.md), [ARCHITECTURE.md](../../ARCHITECTURE.md), [ACCESS.md](../../ACCESS.md) (`channels`, interaction modes, allowBotIds).
**Files:** `lib.ts` (pure gate), `server.ts` (wiring), `peer-bot-rate-limit.ts`, `mute-store.ts`.

## Purpose

Decide, for every Slack message event, whether it reaches Claude (`deliver`), gets a pairing code (`pair`), or is dropped (`drop`). Slack text becomes model input, so this is the first prompt-injection wall. Nothing here authorizes a tool call; it only decides what Claude sees.

## Interfaces

- `gate()` in `lib.ts` — `(event, GateOptions) → Promise<GateResult>`. Pure decision; every dependency (access, stores, clock, engaged threads) arrives in `GateOptions`.
- `gate()` in `server.ts` — `(event) → Promise<GateResult>`. Same name, different function: a wrapper that calls the lib `gate()` (imported under an alias) with live state: `getAccess()`, `saveAccess()`, `STATIC_MODE`, the bot's own user/bot/app ids, `adminMuteStore`, `peerBotRateLimitStore` and `engagedThreads`.
- `GateResult`, `GateAction`, `GateDropReason` — result shape and the closed set of drop reasons.
- `PERMISSION_REPLY_RE` — matches `y abcde` / `no abcde`-style permission replies.
- `createPeerBotRateLimitStore()` → `PeerBotRateLimitStore` (per-(channel, bot) window, channel-wide window, active-bot listing, prune). Defaults: `DEFAULT_PEER_BOT_RATE_LIMIT` (10 in 60 s) and `DEFAULT_CHANNEL_CIRCUIT_BREAKER` (40 in 60 s), both `RateLimitConfig`.
- `createMuteStore()` → `MuteStore`; `DEFAULT_MUTE_TTL_MS` (5 min); `parseSlackMention()` turns `<@U…>` into the id the store keys on.
- `isDuplicateEvent()` — (channel, ts) dedup run before the gate.
- `stripBotMention()` — removes a leading bot mention before `parseAdminCommand()` sees the text.

## Invariants

- **Order is fixed.** `gate()` runs `handleBotEvent()` (only when `ev.bot_id` is set), then drops non-`file_share` subtypes, then events with no user, then branches to `handleDmEvent()` for `channel_type === 'im'` or `handleChannelEvent()` otherwise.
- **Self-echo triple check** (`handleBotEvent()`): drop as `self.echo` if `ev.bot_id` equals our bot id, OR `bot_profile.app_id` equals our app id, OR `ev.user` equals our bot user id. Any one is enough; this also drops our own audit-receipt projections.
- **Bots are default-deny.** A bot event is dropped as `bot.not_allowlisted` unless the channel's ChannelPolicy lists the sender's `ev.user` (not `ev.bot_id`) in allowBotIds. Absent or empty list means every bot is dropped.
- **Then, in this order:** mute check (`admin.muted`), per-(channel, bot) rate limit (`rate.cross_bot_loop`), channel-wide circuit breaker (`rate.channel_cycle`), and `PERMISSION_REPLY_RE` on the trimmed text (`bot.permission_relay`). Mute before rate limit is deliberate: operator intent wins and is distinguishable in the journal.
- An allowlisted bot that passes all of that still goes through the channel's allowFrom and requireMention checks.
- **Rate limits apply to peer bots only;** humans never touch the store. A config with count or windowMs ≤ 0 disables that limit (checked both in `handleBotEvent()` and in the store). A dropped message is not recorded in the window.
- **Every drop carries a reason.** All drop returns in `lib.ts` set a `GateDropReason`; `handleMessage()` journals each as `gate.inbound.drop` with that reason.
- **Mention-to-engage** (`handleChannelEvent()`): on a requireMention channel, `isMentioned()` must be true, unless the message is from a human and its session thread (`deliveredThreadKey()` of channel and `thread_ts ?? ts`) is in `engagedThreads`. Peer bots are never sticky. `isMentioned()` trusts `rich_text` blocks when present and ignores mentions inside code blocks and quotes (`richTextMentionsBot()`); it falls back to a `<@id>` substring only when no `rich_text` block exists.
- Only two paths add to `engagedThreads`, both through `recordEngagedThread()` (capped at `MAX_ENGAGED_THREADS`): `deliverEvent()` for human message deliveries, and `deliverButtonClick()` for button clicks.
- Channel policy lookups go through `getChannelPolicy()` (own-property check), never a bare `access.channels[id]`.

## Security boundary

All of the raw Slack event is untrusted: text, blocks, `bot_profile`, `thread_ts`. The gate stops: our own messages re-entering (self-echo), unlisted bots, A→B→A loops (per-bot window), A→B→C→A rings (channel breaker), operator-muted bots, peer bots forging permission replies, unpaired DM senders, unopted channels, and channel senders outside allowFrom. A human permission reply is a separate path: `deliverEvent()` matches `PERMISSION_REPLY_RE` and accepts it only from top-level allowFrom. Admin verbs are recognised after `deliver` by `tryDispatchAdminVerb()` and never reach Claude as chat.

## Effects

- lib `gate()`: in pairing mode, `handleDmEvent()` mutates `access.pending` and calls the injected `saveAccess()` unless static mode. No other I/O.
- server `gate()`: `getAccess()` re-reads `access.json` on every call (except static mode) and may journal `pairing.expired` / `pairing.accepted`. `saveAccess()` writes `access.json` atomically, mode 0600.
- `handleMessage()`: journals `gate.inbound.drop` and `pairing.issued`; posts the pairing code with chat.postMessage.
- `deliverEvent()`: adds to `deliveredThreads` (which the outbound gate reads), journals `gate.inbound.deliver`, activates the session through the supervisor.
- Mute and rate-limit stores are in memory only; a restart clears them. The reaper in `main()` prunes both and posts a notice when a mute expires.

## Tests

- `server.test.ts`, describe `gate` (self-echo, allowBotIds, requireMention, engaged threads, rich-text mentions, drop reasons): `bun test server.test.ts -t '^gate '`
- Rate limit, mutes, circuit breaker and mention-to-engage: `bun test server.test.ts -t 'ccsc-gyt|ccsc-gjm|ccsc-0k7x2|ccsc-apj'`
- Property tests: `bun test features/gate-properties.test.ts`
- Gherkin `features/inbound_gate.feature` (engineer-owned, hash-pinned): `bun test features/runner.test.ts -t 'Inbound message gate'`
- The server wrapper, `handleMessage()` and `deliverEvent()` have no unit tests: importing `server.ts` runs its boot code. Keep logic in `lib.ts` so it can be tested.

## Common mistakes

- Adding a branch to `handleBotEvent()`: it sits at cyclomatic 28 against the crap-score ceiling of 30, and `deliverEvent()` in `server.ts` is at 29. Extract a helper instead.
- Calling the lib `gate()` directly from new server code. That skips the stores and the engaged-thread set, which silently turns off mutes, rate limits and stickiness (they are optional in `GateOptions`).
- Keying allowBotIds, mutes or rate limits on `ev.bot_id`. They all key on `ev.user`, the bot's user id, which is also what `parseSlackMention()` returns.
- Making peer bots sticky, or recording engagement in the gate. Engagement is written only by `deliverEvent()` and `deliverButtonClick()`.
- Returning a drop without a `GateDropReason`, or adding a reason without extending that type.
- Editing a scenario in `features/inbound_gate.feature`. It is engineer-owned and pinned in `.harness-hash`; add step glue only.
- Changing `lib.ts` or `server.ts` without running `node scripts/build-runtime.mjs` and committing the regenerated runtime bundle. CI's bundle check fails otherwise.

## Recovery

- Claude went silent on a message: find its `gate.inbound.drop` entry in `~/.claude/channels/slack/audit.log` and read the reason. Check the chain first with `bun server.ts --verify-audit-log <path>`.
- Peer-bot loop: `!mute <@bot>` in a channel with adminCommands enabled; `!rate-limit`, `!mute-status` and `!agents` are the read-only views. A restart also clears every mute and counter.
- Bot never delivered: check its user id (not bot id) is in allowBotIds, and that it mentions the bot on requireMention channels. stderr logs `[slack] bot message delivered` for each one that passes.
