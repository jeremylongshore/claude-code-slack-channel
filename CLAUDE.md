# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

A Slack channel for Claude Code: a two-way chat bridge that speaks Socket Mode to Slack and MCP over stdio to a Claude Code session.

```
Slack workspace → Socket Mode WebSocket → server.ts → MCP stdio → Claude Code
```

Slack messages become model input, so the whole codebase is a prompt-injection boundary. The security sections below are the point of the project, not an appendix.

> **`AGENTS.md` is the cross-tool sibling of this file.** Top-level `AGENTS.md` follows the open [agents.md](https://agents.md) spec and is the instruction surface read by non-Claude assistants (Codex CLI, Cursor, Cline, Gemini CLI, Copilot, etc.). This `CLAUDE.md` is the Claude-Code-specific layer. When a fact in one (architecture, security model, gates) changes, update both — they must not drift.

## Commands

### Everyday

```bash
bun install                              # Install deps. This package defines no lifecycle scripts.
bun run hooks:install                    # One-time: install the husky git hooks (see below)
bun run typecheck                        # tsc --noEmit, strict
bun test                                 # Full suite: ~1,400 tests across eight files; needs Docker (see Tests), about two minutes
bun test --timeout 15000                 # The timeout the coverage gate and Stryker use
bun test --watch                         # Watch mode
bun test server.test.ts                  # One file
bun test -t "gate"                       # Only tests whose name matches the regex
bun test features/runner.test.ts         # Just the 61 Gherkin scenarios
bun server.ts                            # Run the server directly
node scripts/slack-channel-runtime.mjs   # Run the committed Node bundle, as the installed plugin does
node scripts/build-runtime.mjs           # Rebuild that bundle after changing a runtime source or a dependency
bun server.ts --verify-audit-log <path>  # Verify a journal's hash chain and signatures
```

### Quality gates (same order as `ci.yml`)

```bash
node scripts/build-runtime.mjs --check                    # Committed runtime bundle matches the sources
bun run typecheck
bunx @biomejs/biome check .                               # Lint + format
bun test
bash scripts/coverage-floor.sh 95                         # 95% line + function floor
bunx depcruise --config .dependency-cruiser.js .          # Architecture rules
bash scripts/gherkin-lint.sh --path features/ --strict
bun scripts/check-context-docs.ts                         # Context notes cite real symbols
bash scripts/audit-harness verify                         # Tamper check for pinned artifacts
bun audit --audit-level=high                              # No ignores; fix an advisory with a bump or an override
bun scripts/crap-score.ts --threshold 30                  # Per-function complexity ceiling
```

What the gates do that their names don't tell you:

- **Runtime bundle check** runs before the ten gates. `scripts/build-runtime.mjs --check` rebuilds the bundle in memory and fails if `scripts/slack-channel-runtime.mjs`, its `.LICENSES.txt` or its `.provenance.json` differ by a byte. The provenance file hashes every input, so any edit to a runtime module that `server.ts` imports, to `package.json`, `bun.lock` or `tsconfig.json` makes the check fail until you run `node scripts/build-runtime.mjs` and commit the three regenerated files. Build from a clean `bun install --frozen-lockfile`: the builder refuses a `node_modules` that disagrees with the lockfile. Never edit the three files by hand. **CI's rebuild is what the bundle's trust rests on.** `ci.yml` rebuilds after a fresh frozen install, which checks every package against `bun.lock`'s integrity hashes. A local rebuild checks only that installed names and versions match the lock, not the installed bytes, so a tampered `node_modules` with the right versions would build cleanly on a laptop. The builder also rejects any module load left in the output that does not name a Node builtin.
- **Biome** runs a curated rule set (`recommended: false`) with the formatter on, so a formatting diff fails the gate. It covers every root `*.ts` module plus `features/` and `scripts/`.
- **Typecheck** covers the same set: every root `*.ts`, `features/` and `scripts/`.
- **Coverage floor** averages per-file percentages across production files; `features/` rows are excluded as test glue.
- **Harness hash** pins eighteen files by SHA-256 in `.harness-hash`: the seven `features/*.feature` files, `features/jcs-vectors.json`, `.dependency-cruiser.js`, `stryker.conf.mjs`, `package.json`, the six workflows and the bundle builder `scripts/build-runtime.mjs`. The last three are pinned so a CI step, a script or the bundle check cannot be weakened quietly. After a reviewed edit to any pinned file, run `scripts/audit-harness init` and commit the new `.harness-hash` in the same commit; otherwise the gate fails with `HARNESS_TAMPERED`. That includes dependency bumps and Dependabot PRs, which need a re-pin commit pushed to them. When `package.json` or `scripts/build-runtime.mjs` changes, rebuild the runtime bundle first and re-pin last. `scripts/audit-harness list` shows the pinned set; `.harness-hash-extra-patterns` adds to the harness defaults.
- **crap-score** has no headroom: the most complex function in `server.ts` sits at exactly 30. Adding a branch there fails CI, so extract a helper instead.

`bash scripts/bias-count.sh <dir>` is a manual test-bias scan. It takes a directory and the tests live at the repo root, so copy them into a scratch directory first.

### Mutation testing

Stryker mutates `lib.ts`, `policy.ts`, `manifest.ts` and `journal.ts`. Its test command names `server.test.ts`, `validation-migration.test.ts` and `features/`, and leaves out the two `slack-runtime*.test.ts` files on purpose: the bundle-rebuild test fails for any mutant of a bundled module, so it would count every mutant as killed. A new test file that should kill mutants has to be added to that command in `stryker.conf.mjs`. It runs in the `Mutation` workflow, weekly and on demand, and fails below an overall score of 80 (`thresholds.break` in `stryker.conf.mjs`). The TypeScript checker is on (`ccsc-o94`), so mutants that do not typecheck are discarded as compile errors instead of being counted as killed:

```bash
gh workflow run mutation.yml             # ~64 min on a GitHub runner (TypeScript checker on)
bunx stryker run                         # Local: ~42 min, and has been OOM-killed on a small box
```

Record a new baseline in `000-docs/MUTATION_REPORT.md` whenever the scores move.

### Dev mode (bypasses the plugin allowlist)

```bash
claude --dangerously-load-development-channels server:slack
```

### Local git hooks

Husky owns `core.hooksPath`; hooks live in `.husky/`, not `.git/hooks/`. `bun install` does not install them — run `bun run hooks:install` once per clone. Each hook runs a beads block first (`bd hooks run`, which soft-fails on timeout or an uninitialised database) and then its gate:

- `.husky/pre-commit` — `bunx lint-staged`: Biome `check --write` on staged `*.{ts,js,json}`.
- `.husky/pre-push` — `bun run typecheck`, the cross-file guarantee the per-file pass can't give.

Both are deliberately lighter than CI.

## CI and merging

Workflows in `.github/workflows/`:

- `ci.yml` — one job, `Typecheck`. It pulls the pinned Ubuntu test image, runs the runtime bundle check and then the ten gates above in order on Node 22, and finishes by repeating the bundle check and the two runtime test files on Node 20.0.0, the documented minimum. Required by branch protection.
- `secrets-scan.yml` — job `gitleaks`: gitleaks v8.30.1 over the PR's commits, or the full ancestry on a push to `main`. Required by branch protection. `.gitleaks.toml` allowlists `.beads/` and `GHSA-*` advisory IDs; `.gitleaksignore` carries fingerprints for the journal-redactor test fixtures.
- `codeql.yml` — CodeQL with the `security-extended` pack. Its job reports as `Analyze (javascript-typescript) (javascript-typescript)`, which branch protection requires. The name comes from the job name plus its language matrix, so changing either renames the check: update branch protection in the same change, or every PR waits on a check that never reports.
- `mutation.yml` — the Stryker gate described above.
- `scorecard.yml` — OpenSSF Scorecard, weekly and on pushes to `main`. It does not report on pull requests and is not a merge requirement.
- `notify-marketplace.yml` — on a push to `main` that touches non-doc paths, asks the plugin marketplace repo to re-sync.

Greptile reviews PRs through its GitHub App, configured in `.greptile/`. Read its review. Its findings are advisory, and branch protection does not require its check.

`main` is protected with three required checks (`Typecheck`, `gitleaks` and the CodeQL `Analyze` job) and `strict: true`, so a PR must be up to date with `main` and green on all three before it merges. To see the live setting: `gh api repos/jeremylongshore/claude-code-slack-channel/branches/main/protection --jq .required_status_checks.contexts`.

Merge through the maintainer's merge guard. It is stricter than branch protection: it refuses unless every check that reported on the exact head commit passed (the three required checks, the `CodeQL` results check, and `Greptile Review` when Greptile reviews that push):

```bash
safe-merge jeremylongshore/claude-code-slack-channel <N> --squash   # --dry-run explains a refusal
```

Do not use `gh pr merge --admin`, and do not loosen branch protection to move a queue. When several PRs are queued, each later one needs `gh pr update-branch <N>` and a fresh run of the required checks after the one before it merges.

## Architecture

Bun and TypeScript in strict mode, no framework. Seventeen production modules sit flat at the repo root; `wc -l *.ts` shows current sizes. The runtime dependencies are `@modelcontextprotocol/sdk`, `@slack/web-api`, `@slack/socket-mode` and `zod`; the committed bundle carries them, so an installed plugin needs none of them on disk. `esbuild` is a development dependency pinned to an exact version for the bundle build.

The load-bearing core:

| File | Purpose |
|---|---|
| `server.ts` | Stateful runtime: Slack client bootstrap, token loading, MCP server and tool registration, event handlers, file I/O |
| `lib.ts` | Pure functions: `gate()`, `assertSendable()`, `assertOutboundAllowed()`, session types, audit-receipt and idempotent-send helpers |
| `supervisor.ts` | `SessionSupervisor`: activate / deactivate / quiesce, idle reaper, quarantine (Epic 32), outbox drain (`drainOutbox`, ccsc-o7x) |
| `journal.ts` | Hash-chained audit log: `JournalWriter`, `verifyJournal`, `EventKind`, redactor (Epic 30-A) |
| `policy.ts` | Declarative policy engine: `PolicyRule` schema, `evaluate()`, `detectShadowing`, `checkMonotonicity` (Epic 29) |
| `manifest.ts` | Bot-manifest protocol: schema, publish-side validation, subset check (Epic 31) |

Supporting modules (each file header carries its `ccsc-*` bead tag):

| File(s) | Purpose |
|---|---|
| `crypto.ts` · `audit-key-loader.ts` · `audit-key-cli.ts` | Ed25519 audit-event signing over RFC 8785 JCS, plus keypair load and CLI (journal v2). `scripts/audit-key.ts` is the production runner: `init` / `rotate` / `help`. |
| `admin.ts` · `mute-store.ts` · `nonce-hitl.ts` | Operator admin command dispatcher, peer-bot mute store, HMAC-nonce cross-channel human approval |
| `policy-dispatch.ts` | Side-effect-free dispatcher that routes a gated call through `evaluate()` to allow / deny / require |
| `peer-bot-rate-limit.ts` | Per-(channel, bot_id) sliding-window limit that breaks A→B→A runaway loops |
| `stream-reply.ts` | Progressive Slack reply via `chat.update` |
| `acp-adapter.ts` | Agent Client Protocol (ACP) stdio boundary adapter — the only place ACP vocabulary appears |
| `slack-delivery.ts` | Slack `WebClient` adapter for the crash-safe reply-delivery outbox (ccsc-o7x): `findDelivered` / `post`, with the idempotency key stamped into message metadata. The idempotent-send logic itself is in `lib.ts` (`makeIdempotentSend`, `deliveryIdempotencyKey`). |

Rules that shape where code goes:

- **Pure logic goes in `lib.ts` or a sibling module; `server.ts` is for wiring.** `lib.ts` is side-effect-free and takes its dependencies as parameters. Importing `server.ts` triggers module-load side effects, which is why adapters such as `slack-delivery.ts` and `acp-adapter.ts` are siblings: they can be unit-tested against fakes.
- **Advertisements are not grants (31-A.4).** `policy.ts` and `admin.ts` must never import `manifest.ts`. The manifest module only advertises; the policy engine is authoritative. `server.ts` does import `manifest.ts`, to wire the `publish_manifest` tool, and that is allowed.
- **The journal is the system of record.** `journal.ts` must never import `policy.ts`. The reverse is allowed: policy uses the journal's canonicaliser to compute its digest.

`.dependency-cruiser.js` enforces all three import bans (`no-policy-imports-manifest`, `no-admin-imports-manifest`, `no-journal-imports-policy`). The policy → manifest ban also has a regex import test in `server.test.ts`.

The MCP tools `server.ts` registers are `reply`, `react`, `edit_message`, `fetch_messages`, `download_attachment`, `list_sessions`, `read_peer_manifests` and `publish_manifest`. `.mcp.json` launches `node ${CLAUDE_PLUGIN_ROOT}/scripts/slack-channel-runtime.mjs`: a committed single-file Node bundle of `server.ts`, the sixteen modules it imports and their dependencies, built by `scripts/build-runtime.mjs` (`ccsc-udf`). A copied plugin needs Node.js 20 or newer on `PATH` and nothing else: no `node_modules`, no install step. The bundle is generated output. The source of truth stays the TypeScript modules, and Bun runs them directly for development and tests.

Other agents can load the same bundle as an ordinary MCP stdio server: Codex CLI, Grok CLI and Claude Code on MiniMax were tested on 2026-12-13, and Gemini CLI connected without a tool call (`000-docs/006`). They get the tools and the bridge-side guards (the journal only when `SLACK_AUDIT_LOG` is set) but not Channels push or Slack approvals, which are Claude Code only. Setup is in the README section "Other agents".

## Tests

All tests use `bun:test`. Take the count from `bun test`'s own summary line; it moves with every feature commit, and the real floor is coverage.

- `server.test.ts` — the primary suite, covering every security-critical function.
- `validation-migration.test.ts` — parity checks for the Zod major upgrade (ADR-005).
- `features/*.feature` — Wall 1 acceptance contracts, engineer-owned and pinned by `.harness-hash`: 61 scenarios across seven primitives (`inbound_gate`, `file_exfiltration_guard`, `outbound_reply_filter`, `policy_evaluation`, `audit_chain_verifier`, `admin_commands`, `tier-shadow`). AI tooling may add step definitions and glue but must not edit the scenarios.
- `features/runner.ts` + `features/runner.test.ts` + `features/steps/*.ts` — a hand-rolled Gherkin runner that executes those scenarios against the real primitives.
- `features/gate-properties.test.ts` — fast-check property tests for `gate()`.
- `features/jcs-interop.test.ts` — RFC 8785 JCS canonicalisation interop for audit signing, driven by the pinned `features/jcs-vectors.json`.
- `context-docs.test.ts` — the citation check for the module context notes (`scripts/check-context-docs.ts`), against in-memory and temp-directory fixtures.
- `slack-runtime-build.test.ts` — the bundle build: it reproduces byte-for-byte from another path, and refuses tampered or missing artifacts, lockfile drift, nonliteral module loads and non-builtin externals.
- `slack-runtime.test.ts` — launches a physical copy of the plugin's committed bundle with no dependency tree and no network, and checks the MCP handshake, the Channels capabilities and the exact tool list. It runs inside Docker and has no unconfined fallback: it needs Linux amd64, a non-root user, a running Docker daemon and the pinned image, pulled once with the `docker pull` line in `ci.yml`. Set `CCSC_TEST_NODE=/path/to/node` to run both files against another Node version.

Both runtime files hard-link `node_modules` into the temp directory, so `TMPDIR` must be on the same filesystem as the checkout.

## Design docs (load-bearing contracts)

The design-in-public commitment: the doc ships before the code, and the doc is the source of truth for security-boundary decisions. Read the matching doc before touching its subsystem — a PR that contradicts a frozen doc is a revert, not a merge. `000-docs/000-INDEX.md` lists everything.

Contracts:

- `ARCHITECTURE.md` — top-level component diagram, four-principal model.
- `000-docs/THREAT-MODEL.md` — trust boundaries, attack surface per primitive, threats T1–T12, invariants.
- `000-docs/session-state-machine.md` — `SessionKey`, supervisor contract, lifecycle, state-directory layout (Epic 32-A/B).
- `000-docs/policy-evaluation-flow.md` — `evaluate()` decision procedure, shadow linter, monotonicity (Epic 29-A/B).
- `000-docs/audit-journal-architecture.md` — hash chain, redaction, verify command (Epic 30-A/B).
- `000-docs/bot-manifest-protocol.md` — manifest schema, "advertisements are not grants" (Epic 31-A/B).
- `000-docs/key-management.md` — Ed25519 audit-key lifecycle.
- `000-docs/multi-agent-channels.md` — the cross-bot recipe (`allowBotIds`, mutes).
- `000-docs/ADR-001` … `ADR-005` — recorded decisions. Read the relevant one before reopening a settled call.

Audit and quality-gate reports (snapshots; diff against them on the next audit):

- `000-docs/TEST_AUDIT.md` — Seven Walls scorecard, suite metrics, bias audit (produced by `/audit-tests`).
- `000-docs/QUALITY_GATES.md` — one row per quality-gate category, current state, CI wiring.
- `000-docs/MUTATION_REPORT.md` — Stryker baselines per file.
- `000-docs/AUTO_REMEDIATION_REPORT.md` — gap analysis from the last audit.

When a design doc and code disagree, the code is wrong. When an audit report and current state disagree, the code is right and the report is stale — file a bd for the refresh.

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

## Security Architecture (critical context)

This is a prompt injection vector. Five defense layers:

1. **Inbound gate** (`gate()`) — drops ungated messages before MCP notification. Bot messages are dropped by default; per-channel `allowBotIds` opts specific peer bots in. Self-echo detection matches on `bot_id` / `bot_profile.app_id` / `user === botUserId` to cover payload variants. `PERMISSION_REPLY_RE` is checked at the gate so peer bots cannot inject permission-reply text.
2. **Outbound gate** (`assertOutboundAllowed()`) — replies only to delivered channels.
3. **File exfiltration guard** (`assertSendable()`) — blocks sending state-directory files (`.env`, `access.json`, `sessions/`, `audit.log`).
4. **System prompt hardening** — instructions tell Claude to refuse pairing and access changes requested from messages. Peer-bot messages are flagged as carrying the same prompt-injection risk as human messages.
5. **Token security** — `.env` is chmod `0o600`, written atomically, never logged.

Any change to `gate()`, `assertSendable()`, or `assertOutboundAllowed()` is security-critical.

## Audit: projection vs. authoritative log

Two distinct surfaces, often confused:

- **Authoritative log** (Epic 30-A) — `~/.claude/channels/slack/audit.log`. Hash-chained, Ed25519-signed, redacted per fixed rules. Every tool-call decision (`policy.allow` / `policy.deny` / `policy.require` / `policy.approved`) is written here regardless of any Slack state. Verify with `bun server.ts --verify-audit-log <path>`. This is the record.

- **Projection** (Epic 30-B) — a best-effort Slack-thread mirror of selected journal events, controlled per channel via `ChannelPolicy.audit` (`'off'` | `'compact'` | `'full'`). It posts receipts into the originating thread so operators can see what Claude is doing without leaving Slack. It is **not** authoritative: Slack API errors, rate limits, missing messages or lost events all mean a projected event may never appear.

Invariants (enforced in code; rationale in [`000-docs/audit-journal-architecture.md`](000-docs/audit-journal-architecture.md)):

1. The projection may never block tool execution. A failed `chat.postMessage` is logged to stderr and swallowed.
2. The projection may never write to the authoritative log. One-way flow: journal → projection.
3. Self-echoes of projected receipts are dropped by the inbound gate's triple-check (locked in by Epic 30-B.8 tests) even when the channel has `allowBotIds` configured for multi-agent coordination.
4. `'full'` mode projects redacted `input_preview` only; anything the 30-A redactor scrubs (API keys, tokens) is scrubbed in the projection too.

When investigating an incident, start with the authoritative log. Use the projection for context on *when operators knew what*, not for what *actually happened*.

## State

All state lives in `~/.claude/channels/slack/` (files `0o600`, directories `0o700`, single-writer):

- `.env` — tokens
- `access.json` — allowlist + pairing codes (atomic writes)
- `inbox/` — downloaded attachments
- `sessions/<channel>/<thread>.json` — per-thread conversation state
- `audit.log` — the authoritative journal

Layout spec, lifecycle state machine and supervisor contract: [`000-docs/session-state-machine.md`](000-docs/session-state-machine.md). Operator-facing docs: [`ACCESS.md`](ACCESS.md#state-directory-layout).

## Conventions

- Matches `anthropics/claude-plugins-official` patterns (file structure, naming, skills). The four skills under `skills/` are `configure`, `access`, `policy` (validates through `scripts/policy-validate.ts`) and `install`.
- Bun is the runtime for development, tests and CI. The installed plugin runs the committed Node.js bundle (Node 20 or newer). The Dockerfile is a separate source-development recipe.
- Epic / sub-epic titles read like English sentences, not code. Leaf bead titles can stay technical. `ccsc-v1b: Build the policy engine's core logic` ✓, not `29-A.Eval: evaluate() + load-time safety` ✗.
- Issues → 2–5 themed epics (A/B split + sub-epics when >5 children). Don't ship one flat epic with 10 children.
- Branch naming: `feat/<description>-bz-<bead-id>`, `fix/<description>-bz-<bead-id>`, `docs/<description>-bz-<bead-id>`. For several beads, chain a `-bz-<bead>` per bead (`feat/security-scanners-bz-bsz-bz-8g6`).
- Every user-visible change lands with a `CHANGELOG.md` entry (Keep a Changelog format).
- Client requirements: a current Claude Code build with Channels support, signed in with a `claude.ai` account or an Anthropic Console API key (see README). `2.1.80` was the original research-preview floor, not the current boundary.
- `deliverables/` (top-level, tracked) holds **draft content, not code** — competitive one-pagers, social and blog drafts, and the standalone HTML infographic under `deliverables/claude-for-slack-compare/`. It is outside the runtime, the tests and the CI gates; ignore it for codebase work. `docs/` is the GitHub Pages site.

## Issue tracking (bd) — readable-trail rule

The `/audit-tests` integrity closeout (PR #129) was filed because the prior deep pass (PR #127) skipped pieces of the skill without filing bds for them — leaving only a rationale paragraph in a doc. That's not a trail, that's a memory-leak. The rule that came out of it:

**File a bd for everything skipped, deferred, or accepted as a known gap — even when the rationale looks defensible in the moment.** The bd IS the trail. Docs rot, conversations evaporate, MCP logs age out. bds survive, have IDs, and support `bd search`.

### When to file

- A tool/script in a skill refuses to run or produces noise, and you work around it → file a bd (e.g., `ccsc-g1d` for `bias-count.sh`).
- A step in a rubric/skill is marked ⚪ N/A or skipped with a rationale → file a bd to revisit.
- An auto-remediation step is deferred because of time or dependency ordering → file a bd, wire dependencies.
- A limitation surfaces in a doc ("runner not wired", "only covers lib.ts", "proxy metric until TS tool lands") → file a bd and cite the ID in the doc.
- A code comment says "TODO" or "fix later" → file a bd, replace the comment with the ID.

### How to file

1. **Title** — one sentence in plain English, naming the outcome. `Wire a Gherkin runner to make features/*.feature scenarios executable` ✓, not `mjw: runner TODO` ✗.
2. **Description** — why the bd exists, what needs to be done, and enough context that a cold reader can act. Link the discovery site (doc, PR, commit SHA) so a future investigator can find the provenance.
3. **Acceptance criteria** — concrete, testable. `bunfig.toml configures [install.security] scanner; CI runs the scanner on install` ✓, not `scanner working` ✗.
4. **Labels** — tag related work so it can be pulled as a set (`audit-integrity`, `security`, `wall1`). Use `bd list --label <x>` to surface the set later.
5. **Dependencies** — `bd dep add <this> <blocker>` whenever a bd depends on another. `bd ready` honors blockers; `bd blocked` shows the waiting set.

### How to close

**With evidence, not with a wave.** The close `--reason` is what a future audit reads to verify the bd actually shipped:

```
bd close ccsc-xyz --reason "Shipped in PR #N (commit SHA). <what changed>. <what was verified — tests, lint, CI>."
```

If the bd was killed without shipping (wrong framing, superseded, obsolete), say so explicitly in `--reason` with the superseding bd id.

### Cross-linking in docs

When a design doc, audit report, or CLAUDE.md references a known limitation, cite the bd id inline — `ccsc-tr7`, not "a follow-up task." Treat bd ids as stable identifiers in prose. Readers can jump from the doc to `bd show <id>` and back.

The reference implementation of this pattern is `000-docs/TEST_AUDIT.md` → "Post-audit follow-up (filed bds)" — one table, every deferred item as a row with a bd id, status, and one-sentence title. Copy that shape when other docs need to project the same "here's what we didn't do and why" surface.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:ca08a54f -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - Create issues for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **PUSH TO REMOTE** - This is MANDATORY:
   ```bash
   git pull --rebase
   bd dolt push           # beads history → Dolt remote `origin` (refs/dolt/data on GitHub)
   git push
   git status  # MUST show "up to date with origin"
   ```
5. **Clean up** - Clear stashes, prune remote branches
6. **Verify** - All changes committed AND pushed
7. **Hand off** - Provide context for next session

**CRITICAL RULES:**
- Work is NOT complete until `git push` succeeds
- NEVER stop before pushing - that leaves work stranded locally
- NEVER say "ready to push when you are" - YOU must push
- If push fails, resolve and retry until it succeeds
<!-- END BEADS INTEGRATION -->

## Audit harness (Intent Solutions Testing SOP)

`intent-audit-harness` v1.4.0 is vendored at `.audit-harness/` (source and install date in `.audit-harness/PROVENANCE`) with a wrapper at `scripts/audit-harness`. Hooks and CI must call the in-repo copy, never a path under `~/.claude/`.

```bash
scripts/audit-harness list                   # show pinned files
scripts/audit-harness escape-scan --staged   # scan a diff for escape attempts
scripts/audit-harness verify                 # the tamper check CI runs
scripts/audit-harness init                   # re-pin after a reviewed edit to a pinned file
```

This is the only tamper check. The repo's older `scripts/harness-hash.sh` was removed (`ccsc-6ph.2`) because the two tools disagreed about the pin set.

`/audit-tests` produces `000-docs/TEST_AUDIT.md` and hands gaps to `/implement-tests`; re-run it to refresh the snapshot. The original per-repo baseline is `000-docs/audit-harness-test-baseline-2026-05-01.md`.

Upgrade: `AUDIT_HARNESS_VERSION=vX.Y.Z curl -sSL https://raw.githubusercontent.com/jeremylongshore/intent-audit-harness/main/install.sh | bash`.
