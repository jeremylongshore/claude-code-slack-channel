# Context-layer benchmark, round 2 (2026-12-10)

**Tracking:** `ccsc-gmt3.11`. **Round 1:** [`../README.md`](../README.md).

## Why a second round

In round 1, grep plus reading already answered 33–35 of 36 easy questions correctly. That couldn't tell the arms apart. Round 2 asked twelve questions written to defeat grep, on other models.

## Method

- **Questions.** All twelve stayed sealed until every run had finished. They were written by an agent that never saw the notes or the code index. Each was built so that a name search gives a wrong answer:

  | Kind | Count | Example of the trap |
  |---|---|---|
  | Reachability | 3 | Multi-hop chains across modules to a file write or a Slack API call |
  | Alias | 3 | Calls through `import { gate as libGate }`, re-exports, and same-named wrappers |
  | Indirect | 2 | Callbacks and injected `deps` objects, e.g. what `drainOutbox(send)` actually runs |
  | Impact | 2 | Exact call sites and tests that break under a specific signature change |
  | Trap | 2 | Methods that look wired but have no production caller |

  The key is in [`questions.json`](questions.json), with the scorer's five adjudications from the source. Four of them confirmed the key, and one (Q11) widened it.
- **Pinned code.** Commit `d5b41cd`, as three detached checkouts:

  | Arm | Notes | Code-intel profile | Context layer section in CLAUDE.md and AGENTS.md |
  |---|---|---|---|
  | `base` | removed | removed | removed |
  | `ci` | removed | kept | removed |
  | `docs` | kept | kept | kept |

  Round 1's benchmark files were removed from all three checkouts.
- **Arms.** Every arm had the same tools: a shell plus the harness's read tools. Only one instruction differed between arms ([`prompt.txt`](prompt.txt)):
  - `base`: no extra instruction.
  - `ci`: start every question with the code-index CLI (the wording is in round 1's [`recipe.md`](../recipe.md), arm C).
  - `docs`: start with the module notes and the Context layer section.
- **Models.**
  - MiniMax-M3, through a headless agent harness with one shell tool: 3 runs per arm.
  - Grok (`grok-4.7-build` reported) through `grok -p`, with write and media tools removed: 1 run per arm. Each Grok run cost about $5, so three per arm would have overrun the approved budget.
- **Repeating it.** [`recipe.md`](recipe.md) has the harnesses, versions, model settings, exact commands and arm instructions.
- **Scoring.** A Claude subagent applied [`scorer.md`](scorer.md). It adjudicated the key from source before reading any answer, then scored every run against the adjudicated key. It could see run names. I re-checked three verdicts by hand, all on the hardest-looking cases: `minimax-ci-1` Q1 and Q7 (the 33-item answer), and `minimax-base-3` Q11 (the leanest baseline). All three were right.

## Results

| Model | Arm | Runs | Correct | Tool calls (mean) | Index calls (total) | Note reads (total) | Time s (mean) | USD (mean) |
|---|---|---|---|---|---|---|---|---|
| MiniMax-M3 | base | 3 | 36/36 | 83 | 0 | 0 | 271 | n/a |
| MiniMax-M3 | ci | 3 | 36/36 | 121 | 36 | 0 | 399 | n/a |
| MiniMax-M3 | docs | 3 | 36/36 | 104 | 0 | 9 | 501 | n/a |
| Grok | base | 1 | 12/12 | 182 | 0 | 0 | 1036 | 4.95 |
| Grok | ci | 1 | 12/12 | 118 | 29 | 0 | 728 | 4.07 |
| Grok | docs | 1 | 12/12 | 203 | 0 | 6 | 1055 | 5.13 |

Every run answered every question correctly. MiniMax reports no cost per run. Two MiniMax `ci` runs wrote one answer's `items` as a string instead of an array. A single pattern repair fixed it, and those runs are flagged `repaired` in [`metrics.json`](metrics.json).

## What we learned

1. **The ceiling holds even for questions built to beat grep.** On this repository (about 17k production lines in flat modules), an agent with a shell traces multi-hop chains, aliased imports and injected callbacks correctly without help. That held for both models, across all three arms.
2. **Forcing the code index cost MiniMax time and calls, and bought nothing.** The `ci` arm took 47% longer than `base` (399 s against 271 s) with 46% more calls. Grok's single `ci` run was the fastest and cheapest Grok run (728 s, $4.07), but one run per arm can't separate that from noise.
3. **Reading the notes first was the slowest MiniMax arm** (501 s), with no accuracy gain. The notes' value isn't speed. It's in what they state that the code alone doesn't, such as invariants and known traps.
4. **The benchmark found real defects.** Q11 confirmed that `recoverOnStartup()`, `clearQuarantine()`, `recordTurnStart()`, `recordTurnEnd()`, `beginWork()` and `endWork()` have no production caller, and that `shutdown()` still always rejects. That is filed as `ccsc-zaa5` (#345), and the supervisor note now says so.

## Decision

Round 2 confirms round 1. On this repository, neither the code index nor the notes improves accuracy, and forcing either one costs time. The layer stays as it is: the index optional and silent, the LSP off, and the notes kept for invariants and traps, with their CI citation check. Measuring further on this repository is not worth its cost. A test that could show value would need a codebase large or indirect enough that grep stops working.

## Limits

- Three runs per arm on MiniMax and one on Grok. The scorer could see arm names.
- The questions came from one author agent.
- Both harnesses gave every arm a full shell, so the arms differed only in what they were told to do first.
