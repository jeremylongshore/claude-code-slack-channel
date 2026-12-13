# AGENTS.md — CCSC (claude-code-slack-channel)

This file is the cross-tool agent-instruction surface for this repo, following the
open [agents.md](https://agents.md) spec. It is read natively by Claude Code,
OpenAI Codex CLI, Cursor, Cline, Aider, Devin, Sourcegraph Amp, Gemini CLI,
Continue, Roo Code, Factory Droids, GitHub Copilot, Windsurf, and Amazon Q.

If you are an AI assistant helping a user with this repo, read this file FIRST.

## What this repo is

CCSC is a two-way Slack ↔ Claude Code bridge via Slack Socket Mode and MCP stdio.
A local TypeScript MCP server (Bun for source development, bundled Node.js >= 20
for copied-plugin execution) speaks Socket Mode to Slack and the
Model Context Protocol over stdio to a Claude Code session. The whole codebase
is a security substrate: every inbound message passes a five-layer prompt-injection
defense, every tool call is gated by a declarative policy engine, and every
decision is written to a hash-chained tamper-evident audit journal.

## If you're helping a new user install this

Run them through `/slack-channel:install` (the install skill at `skills/install/SKILL.md`).
That skill handles prerequisite checks, Slack app creation, the silent-killer
add-bot-to-channel step, token configuration (delegates to `/slack-channel:configure`),
pairing (delegates to `/slack-channel:access pair`), and a verification round-trip.

Do NOT make a new user read `CLAUDE.md` or the design docs in `000-docs/` first —
those are maintainer reference, not onboarding. Point them at `README.md` for
the human-readable quick start, and use the install skill for hand-holding.

## If you are not Claude Code (Codex, Grok, Gemini CLI, MiniMax)

The bridge is a standard MCP server over stdio, and it works under other agents.
Read the README section "Other agents: Codex, Grok, Gemini CLI and MiniMax"
before helping a user. In short:

- The `/slack-channel:*` skills only run in Claude Code. Write
  `~/.claude/channels/slack/.env` (two tokens, mode `0600`) and `access.json`
  by hand, as that README section shows. Every opted-in channel needs both
  `requireMention` and `allowFrom`; the parser does not fill in missing fields.
- Register `node <clone>/scripts/slack-channel-runtime.mjs` as an MCP server
  with your own agent's command (`codex mcp add`, `grok mcp add`,
  `gemini mcp add`, or `claude mcp add` on MiniMax's endpoint).
- You get the eight tools and the bridge's guards (outbound gate, file guard,
  secret guard, and the audit journal once `SLACK_AUDIT_LOG` is set). You do not get Slack messages pushed into your
  session, or Slack approvals for your tool calls; those use Claude Code's
  Channels extension. Read the channel with `fetch_messages`.
- Tested on 2026-12-13 with Codex CLI, Grok CLI and Claude Code on MiniMax-M3
  (tools and gate), and Gemini CLI (connection only). No live Slack round trip
  yet. Record: `000-docs/006-AA-REPT-other-agent-runtimes-probe-2026-12-13.md`.

## Critical setup gotchas (the silent killers)

These are the three failure modes that look like "the bot just doesn't work"
but are actually unstated prerequisites:

1. **Slack bot must be ADDED to the channel after app install.** Slack installs
   an app to a workspace WITHOUT joining any channels. The pairing DM works
   because DMs auto-route, but a channel test message will hit silence because
   the bot literally isn't in the channel to see the event. Fix: in Slack,
   open the channel → channel name → Integrations → Add an App → select the bot.
2. **Node.js >= 20 must be installed.** The copied plugin launches its committed
   `scripts/slack-channel-runtime.mjs`; no dependency installation or config edit
   is needed. Bun is required for source development and the existing test suite.
3. **Claude Code must support Channels and use a supported Anthropic login.**
   The current Channels contract accepts either a `claude.ai` account or an
   Anthropic Console API key. Team and Enterprise organizations must also have
   Channels enabled by an Owner or through managed settings. Channels are not
   available through Bedrock, Google Cloud's Agent Platform, or Microsoft
   Foundry; do not misdiagnose those platform limits as a Slack token failure.

## Build / test / dev commands

```bash
bun install                                              # Install deps (no lifecycle hook mutation)
bun run hooks:install                                    # Explicitly install maintainer Git hooks
node scripts/build-runtime.mjs                           # Rebuild committed distribution
node scripts/build-runtime.mjs --check                   # Fail on generated artifact drift
bun run typecheck                                        # tsc --noEmit
bun test --timeout 15000                                 # Full suite (~1,400 tests)
bun test server.test.ts                                  # Unit + integration suite
bun test features/runner.test.ts                         # Gherkin scenario runner
bunx @biomejs/biome check .                              # Lint
bash scripts/coverage-floor.sh 95                        # 95% line + function gate
bun scripts/crap-score.ts --threshold 30                 # Per-function complexity ≤ 30
bunx depcruise --config .dependency-cruiser.js .         # Import-graph invariants
bash scripts/gherkin-lint.sh --path features/ --strict   # Wall 1 acceptance lint
bun scripts/check-context-docs.ts                        # Context notes cite real symbols
bash scripts/audit-harness verify                        # Tamper check on pinned files
```

Run a single test by name filter: `bun test server.test.ts -t "should reject"`.

`bun server.ts` runs the MCP server directly. `claude --dangerously-load-development-channels server:slack`
runs it inside Claude Code in dev mode (bypasses the plugin allowlist).

## Code style boundaries

- **TypeScript strict.** No `any` without explicit justification in a comment.
- **95% line + function coverage floor.** Enforced by `scripts/coverage-floor.sh`.
- **CRAP score per-function max 30.** Enforced by `scripts/crap-score.ts`.
- **Architecture invariants** (enforced by `.dependency-cruiser.js`):
  - `policy.ts` MUST NOT import `manifest.ts` (31-A.4 invariant, no-policy-imports-manifest).
    `server.ts` does import it, to wire the `publish_manifest` tool; that is allowed.
  - `journal.ts` MUST NOT import `policy.ts` (no-journal-imports-policy).
  - `admin.ts` MUST NOT import `manifest.ts` (no-admin-imports-manifest).
- Four runtime deps only: `@modelcontextprotocol/sdk`, `@slack/web-api`,
  `@slack/socket-mode`, and `zod`. `.mcp.json` and the npm `bin` entries run
  the committed Node bundle `scripts/slack-channel-runtime.mjs`, built by
  `scripts/build-runtime.mjs` with the dev-only, exactly pinned `esbuild`.
  The bundle's trust rests on CI's rebuild after a fresh
  `bun install --frozen-lockfile`; a local rebuild checks versions against
  `bun.lock`, not installed bytes.
  Adding another needs explicit justification.

## Where things live

**Production source** (18 modules, all at repo root):

| File | Role |
|---|---|
| `server.ts` | Stateful runtime — Slack client bootstrap, MCP server, event handlers |
| `lib.ts` | Pure functions — `gate()`, `assertSendable()`, `assertOutboundAllowed()` |
| `journal.ts` | Hash-chained audit log + redactor |
| `supervisor.ts` | Session lifecycle (`SessionSupervisor`) |
| `policy.ts` | Policy engine (`evaluate`, shadow linter, monotonicity check) |
| `manifest.ts` | Bot-manifest protocol |
| `crypto.ts` | Ed25519 signing primitives |
| `acp-adapter.ts` | Agent Client Protocol (ACP) stdio boundary adapter |
| `policy-dispatch.ts` | Policy decision routing |
| `nonce-hitl.ts` | Nonce-bound human-in-the-loop approval |
| `admin.ts` | Admin command routing (gate → policy → journal → tmux) |
| `slack-delivery.ts` | Outbound Slack delivery (chat.postMessage / chat.update) |
| `stream-reply.ts` | Streaming `chat.update` reply with single-finalize |
| `audit-key-loader.ts` | SOPS-decryption + boot-time audit-key load |
| `audit-key-cli.ts` | Operator CLI for audit-key init/rotate |
| `mute-store.ts` | `!mute` / `!unmute` peer-bot state |
| `peer-bot-rate-limit.ts` | Cross-bot message rate limit |
| `scripts/audit-key.ts` | Runner for the audit-key CLI (wraps `audit-key-cli.ts`) |

**Tests**:
- `server.test.ts` — primary unit + integration suite (uses `bun:test`).
- `validation-migration.test.ts` — parity checks for the Zod major upgrade (ADR-005).
- `slack-runtime-build.test.ts` — the bundle build reproduces and refuses tampering.
- `slack-runtime.test.ts` — launches the committed bundle from a plugin copy
  inside Docker (required; no unconfined fallback).
- `features/*.feature` + `features/steps/*.ts` — hand-rolled Gherkin runner.
- `features/runner.test.ts` — exercises the runner itself.
- `features/jcs-interop.test.ts`, `features/gate-properties.test.ts` — cross-cutting
  contract tests (JCS canonicalization, gate property-based fuzz).

Gherkin features, `features/jcs-vectors.json`, `.dependency-cruiser.js`,
`stryker.conf.mjs`, `package.json`, `scripts/build-runtime.mjs` and every
file in `.github/workflows/` are pinned by `.harness-hash`; any byte edit requires
`scripts/audit-harness init` to re-pin, committed with the edit, before
CI passes.

**Design docs** (`000-docs/`):
- `THREAT-MODEL.md` — trust boundaries, T1–T12 threats, invariants.
- `audit-journal-architecture.md` — hash chain, redaction, verify command.
- `policy-evaluation-flow.md` — `evaluate()` decision procedure.
- `session-state-machine.md` — supervisor contract + lifecycle.
- `bot-manifest-protocol.md` — manifest schema + "advertisements are not grants".
- `key-management.md` — Ed25519 audit-key lifecycle (SOPS, init, rotate).
- `multi-agent-channels.md` — cross-bot recipe (`allowBotIds`, `!mute`).
- `ADR-001-capability-token-format.md` — capability-token format evaluation.

## Context layer

Design and limits: [`000-docs/005-AT-ARCH-agent-context-layer.md`](000-docs/005-AT-ARCH-agent-context-layer.md). Module notes: [`000-docs/context/`](000-docs/context/). Read the note for a module before changing it. The note links to its controlling design doc, and the design doc wins any disagreement.

**Before implementing**

- Search for an existing helper before writing one. Read the module note's *Interfaces* section, and grep `lib.ts` and the sibling modules.
- Find who calls what you are changing with grep, and search for the aliases too (below). Do not trust the LSP's find-references for this. In a fresh session it searches only files already open, and it has returned a declaration alone for a function with several callers.
- Remember the wrappers. `server.ts` defines `gate()`, `assertSendable()`, `assertOutboundAllowed()` and `assertNoSecretValues()` as wrappers around the `lib.ts` functions of the same names, which it imports under aliases. Know which one you are reading and which one you are calling.

**Before changing a guard or an effectful function**

- Grep every guard call site before you change one. The guards are `gate`, `assertSendable`, `assertOutboundAllowed`, `assertPublishAllowed`, `assertNoSecretValues`, `evaluate` (imported as `policyEvaluate`), `dispatchAdminCommand`, `verifyNonce` and `PERMISSION_REPLY_RE`.
- Run the tests of every module that imports what you changed. Run the full suite (`bun test`) after any change to `package.json`, `bun.lock`, `tsconfig.json`, `scripts/build-runtime.mjs`, `features/`, `.github/workflows/`, `stryker.conf.mjs` or `.dependency-cruiser.js`: these are runtime-bundle inputs or files pinned by `.harness-hash`, so rebuild the bundle and re-pin where that applies.

**Before closing**

- Record what you verified in the bead's close reason.
- If a module note is now wrong, fix it in the same change. `bun scripts/check-context-docs.ts` (a CI step) fails when a note cites a symbol that no longer exists. Notes cite symbols, never line numbers.
- Record a lesson only if it would help in another task. Give the problem, cause, fix, the test that proves it, and the files and commits. Never include secrets, tokens or maintainer infrastructure details. Lessons go to the maintainer's knowledge base, never into this repo. Cite only curated results from it.

## What NOT to do

- **Don't propose new code without checking if a sibling-module primitive
  already exists.** 18 modules cover most concerns. `bd search <keyword>`
  finds historical decisions.
- **Don't write into `server.ts`.** Pure logic goes in `lib.ts` or a new
  sibling module. `server.ts` is for stateful wiring (Slack client, MCP
  server, event listeners, file I/O).
- **Don't bypass the inbound gate / outbound gate / file exfiltration guard.**
  These are the five-layer security architecture — `gate()`,
  `assertOutboundAllowed()`, `assertSendable()` in `lib.ts`. Changes to
  any of these are security-critical.
- **Don't propose new design docs without a paired bd.** All non-trivial
  work is bead-tracked.
- **Don't modify `CLAUDE.md`.** That's the maintainer's private reference,
  not user-facing guidance.
- **Don't add another runtime dependency without explicit justification.**

## How to verify work

```bash
bun run typecheck                                    # No errors
bun test --timeout 15000                             # All ~1,400 tests pass
bunx @biomejs/biome check .                          # Lint clean
bash scripts/coverage-floor.sh 95                    # Coverage ≥ 95%
bun scripts/crap-score.ts --threshold 30             # No function over 30
bunx depcruise --config .dependency-cruiser.js .     # No architecture violations
```

The CI workflow `ci.yml` first checks the committed runtime bundle
(`node scripts/build-runtime.mjs --check`), then runs ten gates in this
order: typecheck → Biome lint → test → coverage floor → depcruise →
gherkin-lint → context-notes check → harness-hash verify → `bun audit` → crap-score. It ends by
repeating the bundle check and the two runtime test files on Node 20.0.0.
All must pass to merge.

Any edit to a runtime module that `server.ts` imports, to `package.json` or
to `bun.lock` needs `node scripts/build-runtime.mjs` and a commit of the
three regenerated `scripts/slack-channel-runtime.*` files, or the bundle
check fails. If `package.json` changed, run `scripts/audit-harness init`
after the rebuild.

## Repo conventions

- **Feature branches always.** Never push to main directly. Branch naming:
  `feat/<description>-bz-<bead-id>` for features, `fix/<...>-bz-<bead>` for
  bugs, `docs/<...>-bz-<bead>` for docs-only.
- **One PR per logical unit.** Don't bundle unrelated changes.
- **Address AI review feedback with fix-up commits.** Never force-push to
  "clean up" a PR — round-trip diffs are part of the audit trail.
- **Required CI**: branch protection on `main` requires three checks,
  `Typecheck`, `gitleaks` and
  `Analyze (javascript-typescript) (javascript-typescript)` (CodeQL), with
  `strict: true`. OpenSSF Scorecard and Stryker mutation testing run on a
  schedule and are not merge requirements. Don't merge with anything red.
- **`bd close <id> -r "<evidence>"`** when work ships. Evidence = PR number,
  commit SHA, and what was verified (tests, lint, CI).

## Kernel-boundary decisions (do not re-litigate)

These are committed design calls that future agents will be tempted to
re-open. Each has a paired bead and/or ADR — read those before pushing
back.

- **Journal field set is additive-tolerant.** New anchor kinds ship silently
  to older readers (precedent: pinned-genesis / v2-floor from #278).
  Same posture applies to **session obligation schema** (decision on
  `ccsc-ngn`, recorded in `000-docs/session-state-machine.md` § "Obligation
  schema contract"): new keys are ignored by older readers, required keys
  are never removed, rollback loses rendering not data. If a future
  feature needs to *remove* a key, that requires a major version bump and
  a separate contract — do not treat this as a routine refactor.
- **Three supervisor entry points exist.** Inbound messages (original),
  admin verbs (`admin.ts`), and **interactive clicks** (`server.ts`
  interactive handler — design recorded in `000-docs/session-state-machine.md`
  § "Interactive inbound: button clicks"). Clicks engage the supervisor
  via `activateAndTouch`; they do NOT bypass it. `requireMention` applies
  to clicks via the engaged-threads set (same gate as messages — no
  parallel lenient rule). Shipped in PR #287 / `ccsc-n7j`.
- **Outbound replies may be Block Kit.** `slack-delivery.ts` + the
  durable-delivery outbox support blocks-replies with text fallback
  (shipped PR #287, epic `ccsc-n7j`, issue #270). All further interactive
  Block Kit extensions require an ADR-004 Decision 2a scope check before
  shipping — see ADR-004 amendment (PR #281).
- **Security primitives are frozen contracts.** `gate()`, `assertSendable()`,
  `assertOutboundAllowed()`, `evaluate()` (PolicyDecision is one of
  `allow | deny | require` — DO NOT add a 4th kind like `warn`).
  See `.dependency-cruiser.js` for the import-graph invariants. Changes
  to any of these need an ADR.

## Open work

Live task state is in beads (`bd ready`, `bd list --status open`), not in this
file. The larger open efforts:

- **Channel isolation** (#352, epic `ccsc-sece`): owner-only state modes,
  design docs and ADR-006, an opt-in strict single-channel mode, and failing
  closed when a permission prompt cannot be tied to one channel. Read
  `000-docs/channel-isolation.md` once it lands before touching the gate or
  the permission relay.
- **Other agent runtimes** (epic `ccsc-im0v`): live Slack round trips under
  Codex, Grok, Gemini CLI and MiniMax.
- **Slack Canvas output** (#247, `ccsc-ogq.1`): additive and fail-soft, no
  kernel change.

Settled, do not reopen without an ADR: the Block Kit replies and button relay
shape (#270, residuals R8 to R10 in `THREAT-MODEL.md`), and the Microsoft Teams
no-go (`000-docs/003`).

## See also

- [`README.md`](README.md) — human-facing quick start.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — full contributor guide (branching,
  commits, PR workflow, quality gates, security-sensitive code).
- [`skills/install/SKILL.md`](skills/install/SKILL.md) — fresh-clone install
  walkthrough (delegate new users here).
- [`skills/configure/SKILL.md`](skills/configure/SKILL.md) — token configuration.
- [`skills/access/SKILL.md`](skills/access/SKILL.md) — pairing + allowlist.
- [`skills/policy/SKILL.md`](skills/policy/SKILL.md) — policy-rule authoring.
- [`ACCESS.md`](ACCESS.md) — full access-control schema.
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — component diagram, four-principal model.
- [`SECURITY.md`](SECURITY.md) — security policy + vulnerability reporting.
- `000-docs/` — design docs (read BEFORE touching any subsystem they cover).
