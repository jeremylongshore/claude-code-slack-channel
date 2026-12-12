# 005 — Agent context layer

**Status:** accepted, 2026-12-09. **Tracking:** `ccsc-gmt3` (GitHub #340).

## Problem

Coding agents working in this repository start every session cold. They grep for definitions, guess at callers, miss which functions call the Slack Web API or write state files, and sometimes cite helpers that do not exist. Mistakes that were fixed once get repeated because the lesson lived only in a closed conversation. This repository is also a prompt-injection boundary, so a wrong guess about which guard sits on a path is a security problem, not just wasted time.

## Decision

Give agents a queryable map of the code that cannot go stale, short module notes that cite symbols, and a governed place to record lessons. **Reuse existing tools first. Build only what nothing else provides, and keep reusable tooling out of this repository.**

## Five kinds of knowledge, kept apart

| Class | What it is | Where it lives | How it stays true |
|---|---|---|---|
| A. Code facts | Definitions, callers, imports, effects, guards, tests, diff impact | The source itself, read with grep (a local index answered these until 2026-12-12; see Build versus reuse) | Always current, because nothing is stored |
| B. Lessons | Reusable "this broke because… fixed by…" findings | The maintainer's governed knowledge base, in local mode on the maintainer's machine | Deterministic dedupe, policy and promotion with a hash-chained receipt; supersession by subject key |
| C. Policy and design | Contracts, invariants, decisions | `000-docs/` design docs and ADRs, `CLAUDE.md`, `AGENTS.md` | Code review; the design doc wins over code |
| D. Execution state | What is being worked on, what is blocked | Beads (`.beads/`) | `bd` |
| E. Evidence | What actually shipped and passed | Git history and CI runs | Immutable |

The classes link to each other through `file:line` references, bead ids and citations. None copies another: a module note points at the design doc instead of restating it, and a lesson cites the commit instead of pasting code.

## Build versus reuse

| Need | Decision | Reason |
|---|---|---|
| Go to definition, hover, diagnostics | **Not enabled.** The official `typescript-lsp` plugin was measured and left off (see Known limits) | In 6 benchmark runs with the tool available, 3 of them told to prefer it, agents made no LSP calls. Its references answer was also incomplete |
| Callers, importers, effects, guard sites, related tests, diff impact, "does this helper already exist" | **Retired 2026-12-12.** These were answered by the maintainer's shared `code-intel` CLI through a committed profile. Now: grep | Two benchmark rounds found no accuracy gain over grep, agents did not call the index unless told to, and the maintainer stopped maintaining the tool |
| Lessons, retrieval, review, audit trail | **Reuse** the maintainer's knowledge base as deployed | Capture, governed promotion and cited search already exist |
| Project-specific knowledge: guard list, files that need the full suite | **Written** in the Context layer section of `CLAUDE.md` and `AGENTS.md` | It was configuration for the retired index; the facts are still needed, so they moved into prose |
| Module notes | **Write** six short files under `000-docs/context/` | Nothing else carries "common mistakes" and "recovery" per module |
| Scheduled jobs, git hooks, new MCP servers, new dependencies | **None** | Freshness is checked when a question is asked, so nothing has to run in the background |

The index, its profile and the session-start hook were removed on 2026-12-12. The tool's source was never published here, so outside contributors lose nothing they could run. What remains of this layer is the module notes, their CI citation check and the lesson path.

## Known limits (measured, 2026-12-09)

- **The LSP plugin did not earn its place.** With `typescript-lsp` enabled, benchmark agents never called it: 0 calls in 6 runs, including 3 told to prefer it. When called directly, it was also incomplete.
- **LSP references are incomplete in a fresh session.** `typescript-language-server` answers `findReferences` only from files that are already open. Asked about `assertPublishAllowed`, it returned just the declaration, even though `server.ts` imports and calls it. Use grep for "who calls X".
- **Aliased imports.** This repository imports its guards under aliases (`gate as libGate`). A grep for the original name misses calls made through the alias, and the retired index missed them too. Search for both names.

## Lessons

A lesson is recorded only when it is reusable beyond the task that found it. It names the problem, cause, fix and the test that proves the fix, and it cites files and commits. Lessons must carry no secrets, tokens or infrastructure details, because they become searchable by every agent the maintainer runs. The shared tooling is adding a structured lesson format with an automated secret check. Until it lands, the author checks by hand, using the patterns of the audit journal's redactor (`tokenPatterns()` in `journal.ts`) as the list. Raw conversation transcripts are never captured.

## Measuring whether it helps

Twelve questions were written by an agent that never saw this design: six visible and six sealed until the tooling was frozen. They cover definitions, callers, dependents, state ownership, external effects, authorization checks, related tests, diff impact and duplicate abstractions. The answer key was verified against source at a pinned commit. Each arm is answered by three fresh sessions on the same model: grep only, grep plus LSP, grep plus `code-intel`, and grep plus the module notes. Per question we record correct, wrong, confidently wrong or unanswered, plus tool calls, tokens and time. Results are committed under `000-docs/context/benchmark/`.

Result, two rounds: no arm improved accuracy. In round 1 (Claude Sonnet, 12 easy questions), grep alone scored 33 of 36. In round 2 (MiniMax-M3 and Grok, 12 questions built to defeat grep), every arm scored every question. Agents ignored the LSP and the index unless told to use them, and forcing the index made runs slower. After round 2 the index was kept as an optional, silent extra. On 2026-12-12 it was removed: it had gone unused, and the maintainer retired the shared tool. The LSP stays off, and the notes are kept for invariants and traps, which the code alone does not state.

## What this does not change

The runtime, the committed Node bundle, the gates and their thresholds, and every security boundary in [`THREAT-MODEL.md`](THREAT-MODEL.md) stay as they are. When a module note and a design doc disagree, the design doc wins and the note is fixed.
