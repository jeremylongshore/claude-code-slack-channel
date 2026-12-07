# Microsoft Teams adapter: decision not to build

Decision date: 2026-12-07. Related issue:
[#243](https://github.com/jeremylongshore/claude-code-slack-channel/issues/243).
Tracking: epic `ccsc-3lh5y` and its four tasks (`ccsc-gae35`, `ccsc-hoha7`,
`ccsc-a21eq`, `ccsc-py5kv`).

## Decision

Do not build a Microsoft Teams channel. Close the spike epic and its four tasks
as decided, not shipped. The maintainer's standing position since June 2026 was
"no commit"; this record makes it final and says what would reopen it.

**Reopening trigger:** a paying customer who asks for Teams and will provide a
Microsoft 365 tenant for hands-on verification. Without both, the work below has
no consumer and no way to be tested.

## What was planned and what happened to it

The spike had four tasks. None was started; this record decides all four.

| Task | Plan | Disposition |
|---|---|---|
| `ccsc-gae35` | Verify the Teams constraints hands-on in a test tenant | Not done. There is no Microsoft 365 tenant, and verifying constraints for a product we are not building is not worth provisioning one. The documents were re-read on 2026-12-07 instead (below). |
| `ccsc-hoha7` | Refactor `gate()` onto a platform-neutral inbound-event type | Not done. See "Why the refactor has no consumer". |
| `ccsc-a21eq` | Prototype a Teams transport behind that type | Not done. It depended on `ccsc-hoha7`. |
| `ccsc-py5kv` | Write this decision record | Done: this file. |

## The constraints, re-checked on 2026-12-07

The June briefing listed two CCSC headline features that do not survive on Teams.
Re-reading Microsoft's documentation on 2026-12-07 confirms the first and narrows
the second.

### 1. CCSC runs with no public URL. A Teams bot cannot.

CCSC connects out to Slack over Socket Mode, so an operator runs it behind a
firewall with no inbound port. Teams delivers messages the other way: the bot
registration holds "the agent's runtime endpoint URL" and the service "sends
requests to this endpoint"
([registering an agent](https://learn.microsoft.com/en-us/microsoftteams/platform/teams-sdk/teams/azure-configuration),
page dated 2026-11-09). Microsoft documents no outbound-only connection mode
comparable to Socket Mode.

The official page does not use the words "publicly reachable". The plainest
statement is a Microsoft Q&A answer from a volunteer moderator, not Microsoft
documentation: "The Messaging Endpoint (in Azure Bot resource) must be publicly
reachable", and private-network deployments put Application Gateway, API
Management or Front Door in front of the bot
([Q&A 2153606](https://learn.microsoft.com/en-us/answers/questions/2153606/how-to-create-azure-bot-service-in-a-private-netwo),
answer dated 2025-05-16). Treat that as unofficial, but it matches how the
service is built: Teams pushes, the bot listens.

**Status: holds.** A Teams port needs public ingress, which removes the
"nothing to expose" property operators choose CCSC for.

### 2. Listening without an @-mention needs an org-admin permission

Teams: "By default, in group chats and channels, the only chat messages that an
agent receives … are the messages in which it's @mentioned." Receiving the rest
needs the resource-specific consent permission `ChannelMessage.Read.Group`
([receive all messages](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/conversations/channel-messages-for-bots-and-agents),
page dated 2026-10-09).

Two things changed since the June briefing:

- **CCSC's own default moved.** Since `ccsc-apj.1` a newly opted-in Slack channel
  is mention-to-engage (`requireMention: true`). So the default experience now
  matches Teams' default. What still needs the extra permission on Teams is
  thread-sticky engagement (a human keeps talking in an engaged thread without
  re-mentioning) and `--ambient` channels. Both are features operators use.
- **Private channels are partly covered now.** The briefing said RSC does not
  support private channels. Microsoft's RSC page now says channel permissions
  extend to all of a team's channels "except private and shared channels", and
  that they "only extend to private and shared channels in which a user has
  explicitly added the agent or app"
  ([resource-specific consent](https://learn.microsoft.com/en-us/microsoftteams/platform/graph-api/rsc/resource-specific-consent),
  page dated 2026-10-18). So private channels work after a per-channel install,
  not never.

**Status: narrowed.** Thread-sticky engagement and ambient mode need an
org-admin consent step that Slack does not. That is friction, not a wall.

### 3. Audit lives in Microsoft Purview

Teams organizations audit through Purview, which the tenant controls. CCSC's
signed local journal would be a second trail beside it. Offline-verifiable
Ed25519 signing is still something Purview does not give a regulated buyer, so
this is a positioning question rather than a blocker. Not re-verified, because
it does not change the decision.

## What would port, and what would still need changes

The governance logic is reusable: `policy.ts`, `journal.ts`, `supervisor.ts` and
the idempotent-send contract in `lib.ts` (`makeIdempotentSend`,
`deliveryIdempotencyKey`). A Teams transport would sit where `slack-delivery.ts`
and the Socket Mode wiring in `server.ts` sit now.

Replacing the transport is not enough on its own. Three Slack assumptions sit
inside that logic and would need changes:

- **Policy identifiers.** `MatchSpec` in `policy.ts` accepts only Slack-shaped
  values: `channel` must match `^[CD][A-Z0-9]+$` and `thread_ts` must be a
  Slack timestamp. Teams conversation and message IDs would fail validation.
- **Delivery retry.** The outbox drain in `supervisor.ts` decides whether to
  retry a failed send from a Slack error code (`extractSlackErrorCode`,
  `classifyDeliveryError`). Teams errors would need their own classifier.
- **Session keys.** `SessionKey` is `(channel, thread)` in Slack terms, and the
  state-directory layout follows it.

None of these is large, and the journal's hash chain and signing have no
Slack dependency. That is why the option stays cheap to reopen, though not
free.

## Why the refactor has no consumer

`ccsc-hoha7` would have put a platform-neutral event type in front of `gate()`
and the bot-event helpers, which read Slack fields directly (`bot_id`,
`bot_profile.app_id`, `subtype`, `channel_type`, `<@U…>` mentions). The task
justified it twice: as the seam a Teams adapter needs, and as a seam the Agent
Governance Plane (AGP) needs "regardless of whether Teams ships".

The second reason does not hold. AGP's own decision record says it imports
nothing from this repository: "There are zero imports from any `substrate/ccsc/`
path" (`agent-governance-plane` `000-docs/040-AT-ADR-substrate-boundary-reconciliation-2026-06-12.md`).
AGP reimplemented the policy gate, journal and nonce approval in its own source.
With Teams declined, the refactor would be a security-critical change to `gate()`
(a THREAT-MODEL invariant) with no code that uses the result. The right time for
it is when a second transport exists.

## Consequences

- #243 closes with a link to this record. The epic and its four tasks close.
- No code changes. `gate()` keeps reading Slack-shaped events.
- If the trigger fires, start from this record: the reusable modules and the
  three Slack assumptions above, the ingress requirement, and the RSC consent
  step for engaged threads and ambient channels.
