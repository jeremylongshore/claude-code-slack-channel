# Policy engine — context note

**Controlling docs:** [../policy-evaluation-flow.md](../policy-evaluation-flow.md), [../bot-manifest-protocol.md](../bot-manifest-protocol.md) (§ The binding invariant), [../THREAT-MODEL.md](../THREAT-MODEL.md) (T7, T9, T11, T12).
**Files:** `policy.ts`, `policy-dispatch.ts`, `nonce-hitl.ts`, `scripts/policy-validate.ts`; the wiring lives in `server.ts` (permission relay, vote handlers) and `lib.ts` (routing and quorum helpers).

## Purpose
Decides allow / deny / require-a-human for each Claude Code permission request, using the `policy` rules in `access.json`. `policy.ts` is pure: it parses, lints and evaluates. `policy-dispatch.ts` turns a decision into journal events and the deny notification. `nonce-hitl.ts` is the out-of-band confirmation for destructive admin verbs (`!restart`), not for tool approvals.

## Interfaces
- `parsePolicyRules()` / `parsePolicyRule()`: Zod-parse unknown input into `PolicyRule` (union of `AutoApproveRule`, `DenyRule`, `RequireApprovalRule` over a `MatchSpec`). Throws a ZodError. Does not check id uniqueness.
- `assertUniqueRuleIds()`: throws listing every duplicated id.
- `detectShadowing()` returns `ShadowWarning` items (within-tier subset, plus cross-tier: a non-admin auto_approve that intersects an admin deny, via `matchesIntersect()`). `detectBroadAutoApprove()` returns `BroadMatchWarning`; `detectUnenforceablePredicates()` returns `UnenforceablePredicateWarning`. All three warn and never throw.
- `checkMonotonicity()`: given previous and next rule sets, returns a `MonotonicityViolation` for each newly added auto_approve that a previous deny covers.
- `evaluate()`: takes a `ToolCall`, the rules, `now` and `EvaluateOptions`, and returns a `PolicyDecision` (`allow` / `deny` / `require`). Pure. `server.ts` imports it under an alias.
- `approvalKey()`, `activityKey()`, `recordActivity()`: keys for the approvals and activity maps, and the activity recorder the caller runs after each evaluation.
- `policyDigest()`: sha256 over `canonicalJson()` of the rules sorted by id; it is passed to the journal as a plain string.
- `decidePermissionRoute()` (`lib.ts`): maps a decision to a `PermissionRoute`. `recordApprovalVote()` (`lib.ts`): pure quorum step over `PendingPolicyApproval`.
- `permissionRouteJournalEvents()` / `permissionRouteJournalKinds()`: the events each route must write. `recordPolicyDenyToJournal()`: writes `policy.deny` and then `policy.deny.context_stripped`, awaiting both and swallowing errors. `buildDenyNotificationParams()`: returns exactly `{ request_id, behavior: 'deny' }`. The `buildPolicyAllowEvent()`, `buildPolicyRequireEvent()` and `buildPolicyApprovedEvent()` helpers build `WriteInput` objects.
- `mintNonce()` / `verifyNonce()` / `createMemoryNonceStore()`: a single-use 64-bit random nonce bound to (user, channel), with `DEFAULT_NONCE_TTL_MS` and `MAX_LIVE_NONCES_PER_USER`. Note: `nonce-hitl.ts` has its own `VerifyResult` type, which is not the one in `journal.ts`.
- `bun scripts/policy-validate.ts <access.json> | --rules <file> | --stdin`: prints one JSON line. It exits 1 on a parse failure or a duplicate id; warnings are part of the exit-0 output.

## Invariants
- Combining: the tier loop over `TIER_PRIORITY` (admin, then user, workspace, default) applies strictest tier first, then the first rule that applies within that tier. The authored order of the rules is the decision procedure.
- Fail-safe at the gate (T12): the relay builds its `ToolCall` with no input and the inputAvailable flag set to false. In that case `matchApplies()` returns `'indeterminate'` for pathPrefix/argEquals. `evaluate()` then skips an auto_approve rule and turns a deny or require_approval rule into `require`, with reason `INDETERMINATE_PREDICATE_REASON` and the `FAILSAFE_APPROVAL_TTL_MS` / `FAILSAFE_APPROVAL_QUORUM` defaults.
- If no rule matches, the result is allow with no rule id, which routes to `default_human` (a human is still asked). `DEFAULT_REQUIRE_AUTHORED_POLICY` is empty on purpose.
- Approvals are scoped by `approvalKey()` (rule id, channel and thread). Only `grantPolicyApproval()` in `server.ts` writes `policyApprovals`; `evaluate()` reads it and never writes it. The same rule holds for `policyActivity`.
- Quorum: `recordApprovalVote()` deduplicates voters by Slack user id, so a repeat vote returns `duplicate`. A single deny vote rejects the request.
- Every route is journaled except `default_human`. A `never` guard in `permissionRouteJournalEvents()` makes a new `PermissionRoute` variant fail to compile until it is mapped.
- `PolicyDecision` and `PolicyDecisionShape` (`lib.ts`) are kept identical by a two-way type check in `policy.ts`. Change both or the build breaks.
- Boot: `loadPolicyRulesAtBoot()` exits the process on a parse failure or a duplicate id, and prints the three linters' warnings to stderr.
- Import ban: `policy.ts` and `admin.ts` must never import `manifest.ts`, because advertisements are not grants. `.dependency-cruiser.js` enforces this with `no-policy-imports-manifest` and `no-admin-imports-manifest`. For `policy.ts` there are also tests: one parses its import specifiers (31-A.4), and a compile-time check rejects a manifest field on `ToolCall` (31-A.9). `server.ts` importing `manifest.ts` is allowed.

## Security boundary
Claude controls the tool name and `input_preview` of a permission request, so the evaluator matches only on tool, channel, thread_ts, actor and activity. Slack users and peer bots control the votes. A vote counts only from a user in the global allowFrom list (checked in the button handler and the `PERMISSION_REPLY_RE` branch of `server.ts`), and only in the thread where the request was made (`pendingPermissions` is keyed by thread). `handleBotEvent()` in `lib.ts` drops any bot message that looks like a permission reply. Peer-manifest content must never reach `ToolCall`, `PolicyRule` or `EvaluateOptions`. A deny tells Claude nothing beyond the bare deny (`buildDenyNotificationParams()`), so the model gets nothing to rephrase around.

## Effects
`policy.ts` performs no I/O except realpathSync.native inside the path canonicalizers. `policy-dispatch.ts` only calls the write function it is given. `nonce-hitl.ts` only reads the random number generator. The permission relay in `server.ts` does the rest: Slack `chat.postMessage` for the deny notice and for the Block Kit prompt, the MCP permission notification, and journal writes. `tryDispatchAdminVerb()` DMs the nonce with `chat.postMessage` sent to the user id. The policy validator script reads the file you pass it or stdin.

## Tests
- `bun test server.test.ts -t 'evaluate\(\)|PolicyRule|detectShadowing|checkMonotonicity|31-A\.[49] invariant|decidePermissionRoute|no silent gaps|ccsc-175|ccsc-06s|ccsc-ofn|recordApprovalVote|activity budget|policyDigest|detectBroadAutoApprove|detectUnenforceablePredicates|policy-validate'` (184 tests).
- `bun test features/runner.test.ts -t 'Policy evaluation|Cross-tier shadow'` runs the pinned scenarios in `features/policy_evaluation.feature` and `features/tier-shadow.feature`. Do not edit the scenarios.
- Mutation testing covers `policy.ts` (Stryker).

## Common mistakes
- Adding a branch to `matchesIntersect()` (CRAP 23) or `matchSubsetOrEqual()` (21). Adding a new match field means updating `matchApplies()`, `matchSubsetOrEqual()` and `matchesIntersect()` together, and the `MatchSpec` refinement.
- Expecting `checkMonotonicity()` or a policy hot reload to protect production. `policyRules` is read once at boot, and nothing in `server.ts` calls `checkMonotonicity()` (only tests do). Editing the `policy` rules in `access.json` requires a restart.
- Writing a pathPrefix or argEquals rule and expecting it to apply at the relay. It cannot; read the `detectUnenforceablePredicates()` warning.
- Writing deny events inline instead of through `recordPolicyDenyToJournal()`, or adding fields to the deny notification.
- Building a journal object literal in `server.ts` instead of extending a builder in `policy-dispatch.ts`.
- Calling the `nonce-hitl.ts` mechanism "HMAC": it is a random nonce. And never journal the nonce itself: `dispatchAdminCommand()` records only its expiry.
- Importing anything with "manifest" in its path into `policy.ts`, even only for its types.

## Recovery
Boot failures print `[slack] policy parse failed at boot` or `policy rule-id uniqueness failed`; warnings print `policy shadow warning`, `policy footgun warning` or `policy unenforceable-predicate warning`, plus a summary line counting the rules. Run `bun scripts/policy-validate.ts ~/.claude/channels/slack/access.json` before restarting. To see what was decided, read the journal (see `journal-and-audit.md`) for `policy.allow`, `policy.deny`, `policy.require` and `policy.approved`. A `policy.require` record whose input includes failsafeReason was routed by the fail-safe. No-match decisions leave no record.
