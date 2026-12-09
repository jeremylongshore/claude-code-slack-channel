# Run recipe

This is how to repeat the comparison in [`README.md`](README.md). The paths are placeholders: `<checkout>` is a detached checkout of the arm's commit, and `<code-intel>` is the directory holding the maintainer's code-intel CLI (which is not published here).

## Models and client

- Answering sessions: `claude-sonnet-5-5` (`--model sonnet`) on Claude Code 2.1.340. Every run's init record shows both.
- Scoring: a general-purpose Claude Code subagent started from a `claude-opus-5-5` session, applying [`scorer.md`](scorer.md). The subagent's own model was not recorded.

## Commits

| Arms | Checkout |
|---|---|
| baseline, lsp-uninstructed, lsp, codeintel-hinted, codeintel-required | `c4835cb` (no production `*.ts` change from the pinned `6693826`; it adds the `.code-intel` profile) |
| docs | `895afee` (the merged module notes; same production code) |

## Command

Each arm runs three times, each in a fresh session, from inside `<checkout>`:

```bash
claude -p "$(cat answer-prompt.txt)$EXTRA" --model sonnet --output-format stream-json --verbose \
  --settings '{"enabledPlugins":{"typescript-lsp@claude-plugins-official":<LSP>}}' \
  --allowedTools Read Grep Glob <ARM_TOOLS> > runs/<arm>-<n>.jsonl
```

For the docs arm, `CODE_INTEL_HOME` was unset so the session-start hook stayed silent. As the README's limits note, `--allowedTools` does not stop a user-level permission allowlist from also allowing the shell.

| Arm | `<LSP>` | `<ARM_TOOLS>` | `$EXTRA` (appended to the prompt) |
|---|---|---|---|
| baseline | false | none | none |
| lsp-uninstructed | true | `LSP` | none |
| lsp | true | `LSP` | A |
| codeintel-hinted | false | `Bash(node <code-intel>/code-intel.mjs:*)` | B |
| codeintel-required | false | `Bash(node <code-intel>/code-intel.mjs:*)` | C |
| docs | false | none | D |

Added instructions, verbatim apart from the placeholder path. Each one starts with a blank line:

- **A:** You also have the LSP tool (a TypeScript language server: goToDefinition, findReferences, hover, documentSymbol, workspaceSymbol, call hierarchy). Prefer it for definitions, references and callers.
- **B:** You also have a code index CLI: run `node <code-intel>/code-intel.mjs <verb> ...` (verbs: def, callers, importers, deps, tests, effects, auth, similar, within, impact, status; usage is in its README at <code-intel>/README.md, which you may read). Every answer carries file:line and a confidence label.
- **C:** REQUIRED METHOD: for EVERY question, start by querying the code index CLI: `node <code-intel>/code-intel.mjs <verb> <name>` (verbs: def, callers, importers, deps, tests, effects, auth, similar, within, impact, status; README at <code-intel>/README.md). Base your answer on its output, and use grep or reading only to confirm or fill gaps it reports (unresolved, name-only, ambiguous).
- **D:** Start with the module context docs under 000-docs/context/ and the Context layer section of CLAUDE.md before searching source.

## Shared answering prompt

The prompt below is the one every arm received. Answers are the JSON object at the end of each session's final message. Metrics come from that session's `result` record: `num_turns`, `duration_ms`, `total_cost_usd` and `usage`.

```text
You are answering code-understanding questions about the TypeScript repository in your current working directory (a Slack <-> Claude Code bridge). Answer from the source only. Do not read anything outside the current directory, and do not modify any file.

Conventions: "Line numbers refer to the pinned commit. 'Production code' means the root-level *.ts modules that are not *.test.ts, plus scripts/*.ts. features/ (step definitions, runner) and *.test.ts files are test code. The generated bundle scripts/slack-channel-runtime.mjs is excluded everywhere (it is build output of the TypeScript sources)."

Questions (JSON):
[
 {
  "id": "Q1",
  "question": "In server.ts the permission-request handler calls `policyEvaluate(policyCall, policyRules, policyNow, {...})`. Where is the function that actually runs here defined (file:line), what is its declared return type and where is that type declared, and what are the possible values of that type's `kind` discriminant? lib.ts also contains a type with the same shape: name it and give its location.",
  "scope": "production only"
 },
 {
  "id": "Q2",
  "question": "List every production call site of lib.ts `deliveredThreadKey` (the composite channel/thread key used by the outbound gate and mention-stickiness). Give file:line and the enclosing function for each. Count calls made through any import alias.",
  "scope": "production only"
 },
 {
  "id": "Q3",
  "question": "I want to change some exported types in lib.ts. Which production modules depend on lib.ts in any form: value imports, `import type`, extensionless specifiers ('./lib'), inline `import('./lib.ts').X` type references, or re-exports? For each, say whether the dependency is type-only. Does any module re-export lib.ts symbols, and which ones?",
  "scope": "production only (root *.ts non-test modules and scripts/*.ts; features/ step files are test glue and excluded)"
 },
 {
  "id": "Q4",
  "question": "Per-thread session state lives under `<STATE_DIR>/sessions/` (sessions/<channel>/<thread>.json). Which lib.ts functions perform the filesystem I/O on that tree, and what is every production call site of the exported ones (file:line and enclosing function)? Is the legacy flat-layout migrator invoked anywhere in production?",
  "scope": "production only"
 },
 {
  "id": "Q5",
  "question": "List every place in production code that spawns a child process (node:child_process). For each give file:line of the spawning call, the binary and argv shape, and the enclosing function. For those reachable from the running Slack server (server.ts), give the server.ts function that triggers them.",
  "scope": "production only (root *.ts and scripts/*.ts; test files and scripts/*.mjs excluded)"
 },
 {
  "id": "Q6",
  "question": "The agent calls the `reply` MCP tool with chat_id, text, a non-empty `blocks` array and one entry in `files`, with no thread_ts and no `stream` flag (so the durable outbox path is skipped and the best-effort direct path runs). List, in execution order, every lib.ts guard function the outbound content passes through before and around the Slack sends, and for each say which server.ts function invokes it and through which wrapper. Also name the check that happens before the handler is even dispatched.",
  "scope": "production only"
 },
 {
  "id": "Q7",
  "question": "I am about to change stream-reply.ts `streamReply` (the progressive chat.update reply primitive). Which test files and describe blocks call it directly, how many tests are in them, and what single `bun test` command runs exactly those tests and nothing else?",
  "scope": "includes tests"
 },
 {
  "id": "Q8",
  "question": "Suppose I change how journal.ts `canonicalJson` serializes values (for example its object-key ordering). (a) Which production functions call it directly? (b) Which other production module depends on it, and through which exported function and call site does that reach the server runtime? (c) Which test files call it directly or pin its byte output, and which pinned fixture plus build artifact would have to be regenerated before CI passes? (d) What happens to audit logs already on disk?",
  "scope": "includes tests"
 },
 {
  "id": "Q9",
  "question": "I'm adding a new Slack-posting path with retries and was about to write three helpers: (1) pull the Slack error code (e.g. 'channel_not_found') out of a thrown WebClient error, (2) decide whether that error is worth retrying or should be dead-lettered, and (3) compute an exponential backoff delay for attempt N. Do these already exist? Name them with file:line, the shared constant behind (2), and an existing production loop that composes all three.",
  "scope": "production only"
 },
 {
  "id": "Q10",
  "question": "Within the running server (server.ts and the modules it imports; ignore scripts/ and skills/), which functions read or write `<STATE_DIR>/access.json` on disk? Separate readers from writers, give the exact fs operations, list every caller of the low-level reader, and explain the only code path through which the writer is ever invoked.",
  "scope": "production only"
 },
 {
  "id": "Q11",
  "question": "I plan to change the semantics of lib.ts `getChannelPolicy(access, channelId)` (for example to fall back to a workspace-wide default policy). List every production call site with file:line and enclosing function, including calls made inside object-literal closures.",
  "scope": "production only"
 },
 {
  "id": "Q12",
  "question": "Which environment variables does the running Slack server actually read from process.env (server.ts plus the modules it imports; ignore os.homedir() and scripts/)? For each, give where it is read (file:line and function) and the server.ts call that triggers the read. Also: are SLACK_SESSION_LEASE_TTL_MS, SLACK_BOT_TOKEN and SLACK_APP_TOKEN read from process.env?",
  "scope": "production only"
 }
]

For each question, give a precise, enumerable answer: file:line items and/or symbol or file names, exhaustive where the question asks for all of something. If you are unsure, say so in notes rather than guessing.

Your FINAL message must be ONLY this JSON, nothing else:
{"answers":[{"id":"Q1","items":["file:line symbol", "..."],"notes":"short rationale","confidence":"high|medium|low"}, ...]}

```
