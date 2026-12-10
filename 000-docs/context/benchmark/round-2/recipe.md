# Round-2 run recipe

This is how to repeat the runs in [`README.md`](README.md). The paths are placeholders:
- `<checkout>`: the arm's detached checkout of `d5b41cd`, prepared as the README's table describes;
- `<code-intel>`: the directory holding the maintainer's code-intel CLI, which is not published here;
- `<prompt>`: the text of [`prompt.txt`](prompt.txt), with the arm instruction below substituted for `<ARM INSTRUCTION, if any>`.

## MiniMax-M3

The harness is the maintainer's headless agent shell. It calls the MiniMax chat-completions API with model `MiniMax-M3`, `temperature` 0.2 and `max_tokens` 32000. It gives the model a single `shell_exec(command, timeout)` tool, run as `bash -c` in `--cwd`, with tool output capped at 50,000 bytes. It stops at the first assistant message that has no tool calls. Every tool command and turn counter goes to stdout, which is where the call counts come from.

```bash
minimax-agent.py "<prompt>" --cwd <checkout> --max-turns 120 > runs/minimax-<arm>-<n>.log
```

Runs went four at a time. The API returned some HTTP 429s, and the harness retried them with backoff, which adds to wall time.

## Grok

The client was `grok` 1.0.106, on its default model. Each run's end record reports `grok-4.7-build`.

```bash
cd <checkout> && grok -p "<prompt>" --output-format streaming-json --always-approve --disable-web-search \
  --disallowed-tools write,search_replace,todo_write,image_gen,image_edit,image_to_video,reference_to_video,workflow,send_feedback \
  > runs/grok-<arm>-<n>.jsonl
```

Two flags did not do what they appear to do:
- `--tools` with a name the client does not recognise (`run_terminal_command`) left every tool enabled. Only `grok-base-1` ran that way. It used `read_file`, `grep` and one shell command, and wrote nothing.
- `--sandbox enabled` did not block file writes in a probe.

That is why write tools are removed by name. After all runs, `git status` showed no writes in any checkout.

## Arm instructions

Each instruction is appended after a blank line.

- `base`: none.
- `ci`: REQUIRED METHOD: for EVERY question, start by querying the code index CLI with your shell: `node <code-intel>/code-intel.mjs <verb> <name>` (verbs: def, callers, importers, deps, tests, effects, auth, similar, within, impact, status; README at <code-intel>/README.md). Base your answer on its output, and use grep or reading only to confirm or fill gaps it reports (unresolved, name-only, ambiguous).
- `docs`: REQUIRED METHOD: start by reading the module context notes under 000-docs/context/ and the "Context layer" section of CLAUDE.md, then search the source to confirm.

## Extraction and scoring

The answer is the last JSON object that starts with `"answers"` in the run's final text. One repair is applied and flagged in `metrics.json` as `repaired`: `"items":"a","b"]` becomes `"items":["a","b"]`. Calls, time and cost come from the harness log or Grok's `end` record. Scoring used [`scorer.md`](scorer.md), run by a Claude subagent.
