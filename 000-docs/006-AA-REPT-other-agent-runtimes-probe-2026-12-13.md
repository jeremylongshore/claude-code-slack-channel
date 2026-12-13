# After-action report: running the bridge under Codex, Grok, Gemini CLI and MiniMax

- **Date:** 2026-12-13
- **Beads:** epic `ccsc-im0v`; docs `ccsc-im0v.1`; follow-ups `ccsc-im0v.2` to `ccsc-im0v.5`
- **Bridge under test:** the committed bundle `scripts/slack-channel-runtime.mjs` at `main` `928c01a`, Node 22

## Why this was done

A public question asked whether CCSC locks a team into one agent, and how it differs from self-hosted Slack agents such as OpenTag. The maintainer's answer was that each agent is its own Slack bot behind its own bridge, so the agent can be swapped while the channel, the access rules and the logs stay. `000-docs/multi-agent-channels.md` has always drawn a bridge in front of "Codex (or another Claude, or Gemini)", but no document said how to set that up, and nobody had checked that it works. A user who cloned the repo into a non-Claude agent got Claude Code instructions only. This probe checked the claim before the docs repeated it.

## What we expected

CCSC is a standard MCP server over stdio, so any agent that loads MCP servers should list its eight tools and be able to call them. The bridge's own guards (outbound gate, file-exfiltration guard, secret-value guard, audit journal) run inside the bridge, so they should apply whichever agent calls them. Two features should not carry over, because they use Claude Code's Channels extension (`claude/channel` and `claude/channel/permission`), which only Claude Code reads:

- inbound Slack messages pushed into the session as they arrive;
- tool-call approvals in Slack and the policy engine's checks on them.

## Method

No real Slack tokens were used. Two connections on one app token split events, and no test workspace was set aside for this. Each agent was pointed at the bundle with:

- a scratch state directory holding stub tokens (`xoxb-fixture`, `xapp-fixture`) and no `access.json`, so no channel was opted in;
- a test-only Node preload that fails every DNS lookup. With stub tokens and Slack reachable, the bridge receives `invalid_auth` and shuts down within about two seconds by design. With Slack unreachable, it retries and stays up long enough for an agent to connect. The preload is not part of the repository.

Each agent was asked to do three things:

1. list the bridge's tools;
2. call `list_sessions`, which needs no network;
3. call `reply` with `chat_id` `C0NOTOPTED`, which the outbound gate must refuse.

Each agent's MCP registration was made in project scope inside a scratch directory, or passed on the command line. No user-level agent configuration was left changed. Gemini needed a temporary user-scope entry and a trusted-folder entry, and both of its settings files were restored from backup afterwards.

## Results

| Agent | Version | Tools listed | `list_sessions` | `reply` to a channel not opted in |
|---|---|---|---|---|
| Codex CLI | 0.174.0 | 8 | `{"count": 0, "sessions": []}` | Refused: `Outbound gate: (channel C0NOTOPTED, thread <top-level>) is not in the allowlist or delivered-threads set.` |
| Grok CLI | 1.0.106 | 8, with argument names | `{"count": 0, "sessions": []}` | Refused with the same outbound-gate message |
| Claude Code on MiniMax-M3, through MiniMax's Anthropic-compatible endpoint | Claude Code 2.1.346 | 8 | `{"count": 0, "sessions": []}` | Refused with the same outbound-gate message |
| Gemini CLI | 0.41.2 | `gemini mcp list` showed the server Connected | Not run | Not run |

The Gemini CLI run stopped at the model: the test account's Gemini Code Assist free tier refused the client (`IneligibleTierError`, "This client is no longer supported for Gemini Code Assist for individuals"). The MCP connection itself worked.

A plain MCP client gave the same result before any agent was tried. `initialize` returned the `claude/channel` and `claude/channel/permission` capabilities, and `tools/list` returned all eight tools.

## What we learned

- **The claim holds for the tools and the guards.** Every agent that ran a tool call was stopped by the same outbound gate, with the same message. The gate does not depend on which agent calls it.
- **It does not hold for live delivery or Slack approvals.** These were not exercised, and the design rules them out for other agents. Under Codex, Grok or Gemini, the agent has to read the channel with `fetch_messages`, and its own approval settings govern its tool calls. The README now says so plainly.
- **Each agent has one setup trap.**
  - **Codex:** `codex exec` cancels every MCP call ("interactive approval is unavailable in exec mode"). Setting `approval_policy = "never"` makes it refuse instead ("requires approval, but approval policy is never"). The fix is the per-server key `default_tools_approval_mode = "approve"`, whose accepted values are `auto`, `prompt`, `writes` and `approve`.
  - **Grok:** a project-scoped server only starts with `grok --trust`. The flag is global; it is rejected after the subcommand.
  - **Gemini:** in an untrusted folder, `gemini mcp list` reports the server Disconnected without starting it, even from user scope.
  - **MiniMax:** the setup follows MiniMax's published Claude Code guide. Claude Code warns that it does not recognise the model name and assumes a 1M-token context window.
- **The bridge's quick exit on bad tokens is right, but it makes probing awkward.** Shutting down on `invalid_auth` is correct for an operator. It also means an MCP client that connects late sees a server that has already exited. Anyone repeating this probe needs either real tokens or Slack made unreachable.
- **The setup skills are Claude Code only.** `/slack-channel:configure` and `/slack-channel:access` cannot run under another agent, so the README now shows the two files they write. The parser does not fill in missing channel fields, so a channel entry without `allowFrom` would make the gate throw. The documented example includes both fields.

## What changed in the repository

- `README.md`: a new section, "Other agents: Codex, Grok, Gemini CLI and MiniMax", covering what works and what does not, setup without the skills, per-agent registration commands, and this test record.
- `AGENTS.md`: a pointer to that section for agents that are not Claude Code. The stale "Active rollout state" list is replaced with current open work.
- `CHANGELOG.md`: an Unreleased entry.
- After review (Greptile on #355): the README says the audit journal is off until `SLACK_AUDIT_LOG` is set, and that turning it on needs a signing key or `--no-audit-signing`. It also warns against running a second bridge on the same Slack app or state directory. Checking the first point showed the same gap for Claude Code users: no user-facing doc says to set `SLACK_AUDIT_LOG`, yet the README says every decision is journaled. That gap is filed as `ccsc-29j0`.
- This report and its index entry.

## Not done, and why

| Gap | Bead |
|---|---|
| A live Slack round trip under Codex, with a real `fetch_messages` and `reply` in a test workspace | `ccsc-im0v.2` |
| The same under Grok CLI and Claude Code on MiniMax | `ccsc-im0v.3` |
| A Gemini CLI tool call, on an account with Gemini model access | `ccsc-im0v.4` |
| Whether Claude Code's Channels push works on MiniMax's endpoint | `ccsc-im0v.5` |
| The journal is off by default, but user docs say every decision is journaled (affects Claude Code users too) | `ccsc-29j0` |
