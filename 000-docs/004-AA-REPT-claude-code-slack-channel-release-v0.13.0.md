# Release review: claude-code-slack-channel v0.13.0

- **Released:** 2026-12-07
- **Tag:** `v0.13.0` on `c2199d6` (squash merge of release PR #332)
- **Release:** https://github.com/jeremylongshore/claude-code-slack-channel/releases/tag/v0.13.0
- **Range:** `v0.12.0..v0.13.0`, 70 commits, 165 days after v0.12.0 (2026-06-25)
- **Bump:** MINOR. The features are additive and optional; no public API, flag or config key was removed or renamed.

## What shipped

The headline is the self-contained runtime (#308): a copied plugin starts from a committed single-file Node bundle (`scripts/slack-channel-runtime.mjs`) with Node 20 or newer and no install step. This release is what lets the marketplace copy drop `npx tsx`.

The PRs merged in the backlog-clearing session that produced this release:

| PR | Change | Task |
|---|---|---|
| #322 | Four stale docs corrected; the marketplace dispatch fails loudly instead of silently getting a 301 | `ccsc-mpp`, `ccsc-9dd` |
| #323 | The 1,000-event journal test no longer needs 1,000 fsyncs; coverage run stable over 20 consecutive runs | `ccsc-8km`, `ccsc-2oy` |
| #324 | The bundle builder rejects non-builtin module loads; the gate is proven inside the bundle; `tsx` dropped | `ccsc-wm8`, `ccsc-ogv` |
| #325 | The journal no longer loses events with an undefined field (gap open since #94, 2026-04-19) | `ccsc-9vxf` |
| #326 | Microsoft Teams: decision record, no-go | `ccsc-3lh5y` and four tasks, closes #243 |
| #327, #330 | Per-channel activity budget: design, then implementation | `ccsc-ogq.2` |
| #328 | The event dedup cache is capped at 2,000 entries | `ccsc-2seb`, closes #11 |
| #329 | Code-snippet outbound surface designed in the threat model | `ccsc-2kw` (code still open) |
| #331 | Stryker's TypeScript checker on; new baseline 85.53% | `ccsc-o94` |
| #332 | The release itself | |
| AGP #144 | The AGP README says it reimplements CCSC, matching its ADR 040 | `ccsc-j39`, `ccsc-bqw` |

The full list is the `[0.13.0]` entry in `CHANGELOG.md`.

## Gates

| Gate | Result |
|---|---|
| `version-check.sh --target 0.13.0` | PASS: SemVer, forward from v0.12.0, tag free |
| `changelog-gate.sh 0.13.0` | PASS |
| Bundle check plus nine CI gates in the release worktree | PASS: 1,449 tests, coverage line 96.68% / function 98.49%, crap max 30, harness verify OK |
| Required checks on #332 | Typecheck, gitleaks and CodeQL Analyze passed; Greptile passed with no comments |
| Secrets over the range | The release skill's generic scan flagged two `server.test.ts` fixtures (the redactor's sample JWT, a fake `xoxb` canary). Gitleaks with the repo's own config over the range found no leaks across 68 commits. |
| Mutation (run 47732671397, TypeScript checker on) | PASS: 85.53% against a break threshold of 80 |

## What went wrong or was learned

- **A real P1 surfaced while testing something else.** The bundled-gate test for #324 expected a `gate.inbound.deliver` journal record and got none. The cause was `canonicalJson` throwing on an undefined `thread_ts`, swallowed by the fire-and-forget `journalWrite()`. The authoritative log had under-recorded top-level deliveries for about seven and a half months. Fixed at the writer boundary in #325. Lesson: an end-to-end assertion on the journal found what unit tests on each primitive did not.
- **The marketplace dispatch had been failing silently since the repo rename**, because `curl --fail-with-body` ignores a 301. It now requires HTTP 204 (#322). The marketplace's own sync workflow still fails on an expired `BOT_PR_TOKEN`, which only the owner can renew.
- **Bead export conflicts on every merge of main.** `.beads/issues.jsonl` is generated, so the fix each time was to regenerate it from Dolt (`bd export`), not to hand-merge it.
- **A `git stash -- <file>` slip** briefly stashed an in-progress fix. It was restored from the stash entry it created; the older `ccsc-udf` stash entry was not touched.
- **The release skill's version check only knows `package.json`.** `.claude-plugin/plugin.json` also carries the version and was bumped by hand.

## Rollback

```bash
gh release delete v0.13.0 --yes
git push origin :refs/tags/v0.13.0
gh pr revert 332
```

Reverting #332 only undoes the version bump and changelog promotion; the features merged in their own PRs.

## Deferred

- **Code snippets** (`ccsc-2kw`): designed in #329; the implementation is in progress and ships in a later release.
- **Canvas output** (`ccsc-ogq.1`): parked until the Slack app has the `canvases:write` scope; #247 stays open for it.
- **Marketplace copy sync to v0.13.0**: cross-session umbrella task `bd_000-projects-q34n2`, for the marketplace session.
- **`/validate-consistency`** was not run for this release; a version-string grep found only the README title and link, both fixed in #332.
