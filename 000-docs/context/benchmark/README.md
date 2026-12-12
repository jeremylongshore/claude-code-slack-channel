# Context-layer benchmark — results (2026-12-09)

**Tracking:** `ccsc-gmt3.2`, `ccsc-gmt3.7`. **Round 2 (harder questions, MiniMax and Grok):** [`round-2/README.md`](round-2/README.md). **Design:** [`../../005-AT-ARCH-agent-context-layer.md`](../../005-AT-ARCH-agent-context-layer.md).

## Question

Does giving a coding agent a language server, the code index or the module notes make it answer code questions about this repository more accurately, or more cheaply, than grep and reading alone?

## Method

- **Questions.** Twelve questions with an answer key ([`questions.json`](questions.json)) were written by an agent that never saw the design or the tools. They cover definition, callers, dependents, state ownership, external effects, authorization checks, related tests, diff impact and duplicate abstractions. Q1–Q6 were visible while the notes and profile were written. Q7–Q12 stayed sealed until every arm had run.
- **Pinned code.** Every arm answered about commit `6693826`. The later commits that added the profile and notes changed no production TypeScript (`git diff 6693826 895afee` on production `*.ts`: 0 lines).
- **Arms.** Each arm had three fresh headless Claude Code sessions on the same model (Sonnet), with the same prompt and the same global hooks.

  | Arm | Extra tool or instruction |
  |---|---|
  | `baseline` | None: read, grep and the shell |
  | `lsp-uninstructed` | `typescript-lsp` plugin enabled, not mentioned |
  | `lsp` | Plugin enabled, and told to prefer it for definitions, references and callers |
  | `codeintel-hinted` | Told the code-intel CLI exists, given its verbs and README |
  | `codeintel-required` | Told to start every question with the code-intel CLI |
  | `docs` | Told to read `000-docs/context/` and the Context layer section first (merged notes at `895afee`) |

- **Repeating it.** [`recipe.md`](recipe.md) has the model IDs, commits, command, the shared prompt and each arm's added instructions.
- **Scoring.** An independent agent applied a fixed prompt ([`scorer.md`](scorer.md)) and the key's own per-question rule. Per-run verdicts are in [`scores.json`](scores.json) and raw answers in [`answers.json`](answers.json). Tool calls, time, cost and tokens come from each session's own result record ([`metrics.json`](metrics.json)).

## Results

| Arm | Correct | Partial | Wrong | Tool calls (mean) | LSP / index calls (total) | Time s (mean) | USD (mean) |
|---|---|---|---|---|---|---|---|
| baseline | 33/36 | 3 | 0 | 46 | 0 | 234 | 1.33 |
| lsp-uninstructed | 35/36 | 1 | 0 | 50 | 0 | 239 | 1.35 |
| lsp | 33/36 | 3 | 0 | 49 | 0 | 193 | 1.30 |
| codeintel-hinted | 34/36 | 2 | 0 | 49 | 0 | 223 | 1.35 |
| codeintel-required | 34/36 | 2 | 0 | 45 | 48 | 277 | 1.41 |
| docs | 35/36 | 1 | 0 | 49 | 0 | 225 | 1.38 |

There are 12 partials. One is on Q2: a baseline run counted the definition as a call site. The other 11 are on Q6: which checks a reply passes before it is posted. The trap is listing the tool-result scrub as an outbound guard. Answers that listed it but said it runs on the tool result were scored partial. Under a strict reading some of them become confidently wrong, in every arm, the baseline included. `scores.json` records both readings.

## What we learned

1. **These questions have a ceiling.** Grep and reading already gave 33–35 correct answers out of 36 per arm, with no wrong answers. No tool moved accuracy by more than run-to-run noise.
2. **Agents do not use tools they are not made to use.** In 6 runs with the language server available, 3 of them told to prefer it, there were 0 LSP calls. In 3 runs told the code index exists, there were 0 index calls. A tool an agent ignores is worth nothing, however good it is.
3. **Forcing the code index cost time and bought nothing here.** With the index required (14–19 calls per run), accuracy matched the baseline and runs took about 18% longer (277 s against 234 s). The maintainer's benchmark of the same tool on another codebase found the same shape: accuracy equal or better, more calls and bytes.
4. **The notes were read and cost nothing.** Every `docs` run opened the notes, and the arm tied for best accuracy at the same cost as the baseline. Three runs can't separate that from noise.
5. **Q6 is where the real risk sits, in every arm.** Agents confuse the tool-result scrub with an outbound guard. That is a fact for the outbound note to state plainly, not something a tool fixes.

## Decisions taken from this

- `typescript-lsp` stays disabled for this project (`000-docs/005`).
- The code-intel profile and the session-start line stayed at the time, as cheap and silent extras. Both were removed on 2026-12-12 when the maintainer retired the shared tool (`000-docs/005`).
- The module notes and their CI citation check stay. They cost nothing measurable, and they are the only layer that carries invariants and common mistakes.
- The outbound note now says plainly that `scrubToolResult()` is not an outbound guard. It changed after every arm had run.
- A harder benchmark, built from real change tasks and multi-hop questions, is filed as `ccsc-gmt3.11`.

## Limits

Three runs per arm and one model. The answer key had one error (Q8), adjudicated in `questions.json`. The 18 headless sessions inherited the maintainer's user-level permission allowlist, so every arm could use the shell, not only the tools listed for it. No session touched the answer key or used a tool outside its arm; transcripts were checked for both.
