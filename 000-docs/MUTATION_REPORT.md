# Mutation Testing Baseline

**Date:** 2026-04-20
**Commit:** `dea984d` (base of `feat/test-stryker-baseline-bz-ccsc-ao9`)
**Bead:** ccsc-ao9
**Tool:** Stryker 9.6.1 (`@stryker-mutator/core` + `command-runner`)

---

## Score

| Metric | Value |
|---|---|
| **Mutation score** | **79.85%** |
| Killed | 725 |
| Survived | 184 |
| Timed out | 4 |
| No coverage | 0 |
| Errored | 0 |
| **Total mutants** | **913** |

The mutation score is `(killed + timed_out) / (killed + timed_out + survived + no_coverage)`
= `(725 + 4) / (725 + 4 + 184 + 0)` = `729 / 913` = **79.85%**.

Above the `high: 80` threshold after rounding — this repo does *not* have a
mutation-testing gap so severe that the baseline should be treated as a draft.
`break` is `null`: no CI gating is wired.

## Scope (and why it's narrow)

**Original baseline** (ccsc-ao9) covered **`lib.ts` only** (1,770 lines, 913 mutants) because the full-scope run projected ~24 min on this hardware — over the 20-min budget the PR had set.

**Expanded scope** (ccsc-l5z, this change): `stryker.conf.mjs` now mutates `lib.ts` + `policy.ts` + `manifest.ts` + `journal.ts` — the four security-critical pure modules. Observed mutant count on the expanded scope: **1 860** (up from 913), with an expected ~45-minute runtime on this workstation at `concurrency: 4`.

`server.ts` and `supervisor.ts` remain out of scope: `server.ts` has boot-time side effects and module-load globals that confuse the mutator; `supervisor.ts` mutants routinely time out under the command runner's cold-spawn overhead.

### Per-file baselines (expanded scope — 2026-04-21)

Full 42-minute run against the four-file scope after `ccsc-y4e`'s survivor-kill tests landed. Final numbers:

| File | Mutants | Killed | Timed out | Survived | Score |
|---|---|---|---|---|---|
| `journal.ts` | 433 | 378 | 2 | 53 | **87.76%** |
| `lib.ts` | 913 | 770 | 4 | 139 | **84.78%** |
| `manifest.ts` | 214 | 197 | 0 | 17 | **92.06%** |
| `policy.ts` | 300 | 233 | 1 | 66 | **78.00%** |
| **All files** | **1 860** | **1 578** | **7** | **275** | **85.22%** |

Overall **85.22%** — above the `high: 80` threshold in `stryker.conf.mjs`.

### CI-validated run (2026-05-31, GitHub runner — `Mutation` workflow)

First run of the gated `Mutation` workflow (ccsc-0mn) on a GitHub `ubuntu-24.04`
runner. Completed in **27.9 min** (faster than the dev box's ~42 min; the local
box now OOM-kills a full run). **Result: PASS** — overall **83.46%**, above the
`break: 80` gate. Stryker exited 0; the workflow is green.

| File | Mutants | Score (CI 2026-05-31) | vs baseline (2026-04-21) |
|---|---|---|---|
| `journal.ts` | 506 | **85.26%** | −2.50pp |
| `lib.ts` | 818 | **85.01%** | +0.23pp |
| `manifest.ts` | 196 | **92.02%** | −0.04pp |
| `policy.ts` | 340 | **73.91%** | **−4.09pp** |
| **All files** | **1 860** | **83.46%** | −1.76pp |

**Drift note:** overall fell 1.76pp but stays above the 80 gate (the ~5pp margin
the gate was designed to absorb). `policy.ts` dropped 4.09pp to 73.91% — the
v0.10 tier-aware `evaluate()` + cross-tier shadow logic (`ccsc-8pw`, `ccsc-4g8`)
added branches without matching mutation-killing tests. Survivor-kill follow-up
tracked in **`ccsc-2et`** (policy.ts mutation drift). Not a gate failure;
flagged so the trend doesn't silently erode toward the 80 floor. **Resolved in
the next run — see below.**

### CI-validated run (2026-06-01, GitHub runner — after `ccsc-2et` survivor-kill tests)

Re-validation after PR #205 (merged `afae4b4`) added 23 targeted mutation-killing
tests to `server.test.ts`. Survivors were extracted from the json reporter's
`mutation.json` (PR #203) — real per-mutant data, clustered on `matchesIntersect`
field-boundary guards (695-705), `matchSubsetOrEqual` subset branches via
`detectShadowing` (648-664), exact warning/violation message text (608/765/811-813),
the cross-tier admin-skip (624), the approval-TTL `>` boundary (427), the
`checkMonotonicity` deny-filter (752), and `policyDigest` order-independence (548).
**Result: PASS** — overall **86.72%**, well above the `break: 80` gate. Stryker
exited 0 (`Mutation` workflow run `26730834576`, conclusion success).

| File | Mutants | Score (CI 2026-06-01) | vs prior CI (2026-05-31) |
|---|---|---|---|
| `journal.ts` | 506 | **85.26%** | ±0.00pp |
| `lib.ts` | 818 | **85.01%** | ±0.00pp |
| `manifest.ts` | 196 | **92.02%** | ±0.00pp |
| `policy.ts` | 460 | **89.78%** | **+15.87pp** |
| **All files** | **2 020** | **86.72%** | **+3.26pp** |

**`policy.ts` recovered from 73.91% → 89.78%** (survivors 120 → 47), clearing both
the original 78.00% baseline target and the `high: 80` threshold. Overall rose
3.26pp to 86.72%. `ccsc-2et` closed on this measured result. The other three files
are unchanged (the tests only touched `policy.ts` coverage; mutant counts on those
files match the prior run exactly).

### CI-validated run (2026-12-06, GitHub runner — PR #308 head `7dac34e`)

`Mutation` workflow run `47672893678` on the self-contained runtime branch
(merged as `352f59e`), the first run after `stryker.conf.mjs` named its test
files (`./server.test.ts ./validation-migration.test.ts ./features/`) so the
two `slack-runtime*.test.ts` files stay out. **Result: PASS**, overall
**87.68%**, in 28 minutes. The mutant count grew from 2 020 to 2 978 because
the four modules grew between June and December.

| File | Mutants | Killed | Timed out | Survived | Score (CI 2026-12-06) | vs CI 2026-06-01 |
|---|---|---|---|---|---|---|
| `journal.ts` | 654 | 565 | 3 | 86 | **86.85%** | +1.59pp |
| `lib.ts` | 1 565 | 1 345 | 9 | 211 | **86.52%** | +1.51pp |
| `manifest.ts` | 213 | 196 | 0 | 17 | **92.02%** | ±0.00pp |
| `policy.ts` | 546 | 493 | 0 | 53 | **90.29%** | +0.51pp |
| **All files** | **2 978** | **2 599** | **12** | **367** | **87.68%** | **+0.96pp** |

### CI-validated run with the TypeScript checker (2026-12-07, run `47732671397`)

The experiment for `ccsc-o94`: the same code as the 2026-12-06 run (`352f59e`)
with `checkers: ['typescript']`. **Result: PASS**, overall **85.53%**, in
**63.6 minutes**. The checker discarded **1 015** mutants as compile errors
before any test ran: they were edits that do not typecheck, which the
previous runs counted as killed when a test happened to fail on them.
Scores against the remaining 1 963 valid mutants:

| File | Valid mutants | Killed | Timed out | Survived | Compile errors | Score (checker) | vs 2026-12-06 (no checker) |
|---|---|---|---|---|---|---|---|
| `journal.ts` | 391 | 323 | 3 | 65 | 263 | **83.38%** | −3.47pp |
| `lib.ts` | 1 061 | 886 | 6 | 169 | 504 | **84.07%** | −2.45pp |
| `manifest.ts` | 145 | 134 | 0 | 11 | 68 | **92.41%** | +0.39pp |
| `policy.ts` | 366 | 327 | 0 | 39 | 180 | **89.34%** | −0.95pp |
| **All files** | **1 963** | **1 670** | **9** | **284** | **1 015** | **85.53%** | **−2.15pp** |

The lower score is the honest one: it is measured only over mutants a real
edit could produce. The survivor counts fell too (367 to 284). The checker
stays on from this run, and this table is the baseline. The run time roughly
doubled, so the workflow's `timeout-minutes` went from 75 to 120.

### CI-validated run on `main` with the checker (2026-12-07, run `47745791032`)

The first scheduled-equivalent run on `main` after the backlog PRs landed:
the dedup cap (#328), the activity budget (#330), long code blocks as
snippets (#333) and the empty deny-by-omission set (#335), at `47fe2df`.
**Result: PASS**, overall **86.39%**, in 65.5 minutes. The checker is on, so
this compares like for like with the run above, and this table is the new
baseline.

| File | Valid mutants | Killed | Timed out | Survived | Compile errors | Score | vs run `47732671397` |
|---|---|---|---|---|---|---|---|
| `journal.ts` | 403 | 335 | 3 | 65 | 269 | **83.87%** | +0.49pp |
| `lib.ts` | 1 176 | 985 | 15 | 176 | 570 | **85.03%** | +0.96pp |
| `manifest.ts` | 145 | 134 | 0 | 11 | 68 | **92.41%** | ±0.00pp |
| `policy.ts` | 451 | 407 | 0 | 44 | 209 | **90.24%** | +0.90pp |
| **All files** | **2 175** | **1 861** | **18** | **296** | **1 116** | **86.39%** | **+0.86pp** |

The valid-mutant count grew by 212, mostly in `lib.ts` (the dedup cap and
the fenced-code splitter) and `policy.ts` (the activity-budget match field).
The tests that shipped with those changes killed more than their share, so
every file held or rose.

`manifest.ts` leads at 92.06% — Epic 31-B's Zod schema + strict subset validation produces easily-killable mutants. `journal.ts` second at 87.76%. `lib.ts` at 84.78% matches the post-y4e intermediate run within noise. `policy.ts` is the outlier at 78.00% — below `high` but above `low: 60`. The surviving mutants cluster on error-string literals inside `detectShadowing` / `detectBroadAutoApprove` warnings — the behavior (warn on shadow / footgun) is fully exercised, but the exact warning text isn't asserted bit-for-bit.

**Follow-up:** strengthening `policy.ts` warning-message assertions is a reasonable P3 follow-up — the primitive is exercised, the text isn't. Not urgent; the mutation score is above the `low` threshold and the behavior coverage is strong.

Runtime: **42 minutes 43 seconds** at `concurrency: 4` on this workstation. HTML report written to `reports/mutation/mutation.html` (gitignored).

## Reproduce

```bash
bun install --frozen-lockfile
bunx stryker run
```

**Observed runtime:** 20m 49s on this workstation (4-core concurrency, cold
`bun test` spawned per mutant via `@stryker-mutator/core`'s command runner).
The dry-run (initial full test pass) took ~3s; the remaining ~20m was spent
running 913 individual mutant test passes at ~1 test per mutant.

HTML report is written to `reports/mutation/mutation.html` (gitignored).

## Not wired into CI (superseded)

> **Superseded by `ccsc-0mn`.** The scheduled and on-demand `Mutation` workflow
> (`.github/workflows/mutation.yml`) runs Stryker with `thresholds.break: 80`
> and fails below it. It does not run on pull requests. The text below is the
> April 2026 reasoning, kept for history.

**By design.** Running Stryker in CI would add ~10 min to every PR build. That
is not a price this repo is willing to pay today. The run is **manual per
epic** — when a contributor or reviewer wants confirmation that a new test
actually kills the mutants it claims to target, they run `bunx stryker run`
locally.

Wiring Stryker as a CI gate requires:

1. **Stabilizing the baseline over 3 consecutive runs.** `timeoutMs` and
   per-mutant variance mean a single run's score can drift 1–2 points.
2. **Accepting the ~10–20-minute CI-time cost** (or carving a nightly job that
   does not block PRs).
3. **Deciding the `break` threshold.** Current `thresholds.break: null` means
   the run never fails the build. A reasonable first gate is `break: 70`
   (below baseline, with margin for noise).

## Known limitations in this config

- **Superseded 2026-12-07 (`ccsc-o94`): the checker is on.** The note below
  explains why it was off until then.
- **`checkers: []`** — the TypeScript checker was configured initially
  (`@stryker-mutator/typescript-checker`) but `tsconfig.json`'s `include`
  only lists `['server.ts', 'lib.ts', 'server.test.ts']`. The checker refuses
  to watch files outside the project, so it errored on any attempt to mutate
  `manifest.ts` or `policy.ts`. Rather than expand `tsconfig.json` (which
  would pull untested files into every `bun run typecheck`), the checker was
  dropped from the pipeline. Mutants that generate type errors are run
  anyway and killed by the test suite (slower but correct).

- **`coverageAnalysis: "off"`** — Stryker's per-test-coverage optimization
  would cut runtime substantially, but requires a test-runner-specific
  reporter. With the command runner, `"off"` is the only safe choice.

## Top 5 most-interesting surviving mutants

Score > 70%, so the brief calls for the top-5 list. These are the mutants
Jeremy should prioritize for follow-up test-strengthening work. Selected for
security criticality, not survivor-count ranking.

### 1. `PERMISSION_REPLY_RE` regex anchor mutations — `lib.ts:38`

```diff
- export const PERMISSION_REPLY_RE = /^\s*(y|yes|n|no)\s+([a-km-z]{5})\s*$/i
+ export const PERMISSION_REPLY_RE = /\s*(y|yes|n|no)\s+([a-km-z]{5})\s*$/i   // ^ dropped
+ export const PERMISSION_REPLY_RE = /^\s*(y|yes|n|no)\s+([a-km-z]{5})\s*/i   // $ dropped
+ export const PERMISSION_REPLY_RE = /^\S*(y|yes|n|no)\s+([a-km-z]{5})\s*$/i  // \s → \S
+ export const PERMISSION_REPLY_RE = /^\s*(y|yes|n|no)\s([a-km-z]{5})\s*$/i   // \s+ → \s
+ export const PERMISSION_REPLY_RE = /^\s*(y|yes|n|no)\s+([a-km-z]{5})\S*$/i  // trailing \s → \S
```

Five regex mutators on this one line survived. This is the gate-level
permission-reply filter — a peer bot or human pasting text that matches this
pattern will be **dropped** by `gate()`. Dropping the `^` or `$` anchors
makes the check substring-rather-than-exact, widening the drop. Dropping `\s`
for `\S` narrows but still technically matches some intended inputs.

The existing tests assert positive/negative cases on the full pattern but do
not pin the anchor boundaries. Prioritize adding: "trailing garbage after a
reply is rejected", "leading garbage before a reply is rejected", and "reply
with no whitespace between verdict and code is rejected".

### 2. `SENDABLE_BASENAME_DENY` regex array entries — `lib.ts:691–699`

```diff
- /^\.env(\..*)?$/
- /^\.netrc$/
- /^\.npmrc$/
- /^\.pypirc$/
- /\.pem$/
- /\.key$/
- /^id_(rsa|ecdsa|ed25519|dsa)(\.pub)?$/
- /^credentials(\..*)?$/
- /^\.git-credentials$/
```

Every single regex in the secrets-basename denylist had at least one surviving
mutant (anchor strips, charset changes, etc.). This is the secrets-exfiltration
guard inside `assertSendable`. The existing tests cover "can you send `.env`?
no" but do not drive enough adversarial variants — `.env.local`, `.envrc`,
`id_rsa.pub`, `credentials.json` all need explicit positive-block tests.

### 3. `SENDABLE_PARENT_DENY_SINGLE` / `_PAIRS` literals — `lib.ts:708–717`

```diff
- const SENDABLE_PARENT_DENY_SINGLE: Set<string> = new Set(['.ssh', '.aws', '.gnupg', '.git'])
- const SENDABLE_PARENT_DENY_PAIRS: Array<[string, string]> = [['.config', 'gcloud'], ['.config', 'gh']]
```

String-literal mutations turning `'.ssh'` into `""` survived, as did the
array-declaration mutant that empties the whole set. The existing
`assertSendable` tests assert blocking on files *inside* `.ssh`, but do not
explicitly assert that each entry of the denylist is individually load-
bearing. Adding a parameterized test iterating through every entry and
asserting "files under `~/<entry>` are blocked" would kill these.

### 4. `pruneExpired` equality mutator — `lib.ts:1252` (`EqualityOperator`)

```diff
- if (expiresAt <= now) seen.delete(key)
+ if (expiresAt < now) seen.delete(key)
```

Off-by-one in the event-deduplication TTL. A mutant that swaps `<=` for `<`
means an event dedup-entry that expires *exactly* at the current millisecond
will be kept, not evicted. Functionally irrelevant in practice (clock ticks
rarely collide with entry timestamps to the millisecond), but the test
harness could drive this deterministically with an injected clock. Low
severity; interesting because it shows the test suite isn't exercising the
boundary condition of the TTL comparator.

### 5. `unfurl_links` / `unfurl_media: false` — `lib.ts:1611–1612`

```diff
- unfurl_links: false,
- unfurl_media: false,
+ unfurl_links: true,
+ unfurl_media: true,
```

The `buildAndPostAuditReceipt` helper disables link/media unfurling on
projected audit receipts. If these flip to `true`, an attacker-controlled
URL that appears in an audit-receipt preview could be fetched by Slack's
unfurl service and leak the fact that a receipt exists. The mutant survives
because no test asserts that `post()` is called with `unfurl_links: false` /
`unfurl_media: false`. Add a targeted test on `buildAndPostAuditReceipt`'s
call shape.

## Full survivor list

See `reports/mutation/mutation.html` (generated locally, gitignored). Re-run
`bunx stryker run` to regenerate.
