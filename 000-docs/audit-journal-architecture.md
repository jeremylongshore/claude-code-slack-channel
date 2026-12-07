# Audit Journal Architecture

Design reference for the journal sink named in
[`../ARCHITECTURE.md`](../ARCHITECTURE.md) and implemented by **Epic 30-A**
(ccsc-5pi) for v0.4.1 and Epic 30-B for v0.5.0+. This document fixes the
append format, hash-chain semantics, redaction rules, and verification
command before any code lands, so 30-A PRs can be reviewed against a frozen
record format.

The audit journal is the **only** component that sees every
security-relevant event the plugin handles: inbound gate drops, outbound
gate refusals, policy decisions, session transitions, exfil-guard hits,
pairing events. Losing the journal loses the post-hoc forensic surface —
so the journal is write-once, append-only, hash-chained, and careful about
what it stores.

---

## JournalEvent schema

```ts
interface JournalEvent {
  v:        1                              // schema version; bump on incompatible change
  ts:       string                         // ISO-8601 UTC with ms precision; monotonic counter disambiguates ties
  seq:      number                         // monotonic per-process; never resets within a chain
  kind:     EventKind                      // see table below
  toolName?:string                         // when kind involves a tool call
  input?:   Record<string, unknown>        // redacted tool-call args
  outcome?: 'allow' | 'deny' | 'require' | 'drop' | 'n/a'
  reason?:  string                         // short, human-readable; no PII, no secrets
  ruleId?:  string                         // for policy decisions
  sessionKey?: { channel: string; thread: string }
  actor?:   'session_owner' | 'claude_process' | 'human_approver' | 'peer_agent' | 'system'
  correlationId?: string                   // links related events (Dapper-style)
  prevHash: string                         // sha256 hex of the previous event's serialized form
  hash:     string                         // sha256 hex of (prevHash || canonicalJson(event_without_hash))
}

type EventKind =
  | 'gate.inbound.deliver'
  | 'gate.inbound.drop'
  | 'gate.outbound.allow'
  | 'gate.outbound.deny'
  | 'policy.allow'
  | 'policy.deny'
  | 'policy.require'
  | 'policy.approved'
  | 'exfil.block'
  | 'session.activate'
  | 'session.quiesce'
  | 'session.deactivate'
  | 'session.quarantine'
  | 'session.activate_rejected'  // ccsc-4e9bf — refused a new session at the maxConcurrentSessions cap
  | 'pairing.issued'
  | 'pairing.accepted'
  | 'pairing.expired'
  | 'system.boot'
  | 'system.shutdown'
  | 'system.reload'
```

Three cuts worth highlighting:

- **`v: 1`** is the only way we'll ever introduce an incompatible shape.
  Verification tools refuse mixed versions in one chain.
- **`seq`** lets us detect dropped writes even when `ts` collisions are
  within clock resolution. A missing `seq` between two events is a
  tamper signal during verification.
- **`correlationId`** is the Dapper-style thread that links, e.g., a
  single tool call's `policy.require` → `pairing.issued` →
  `pairing.accepted` → `policy.approved` → `gate.outbound.allow`.
  Sampling of correlated event chains is what makes the journal useful
  under volume.

---

## Hash chain (Schneier & Kelsey, 1999)

```
hash_n = sha256(hash_{n-1} || canonical_json(event_n without 'hash'))
hash_0 = sha256(TRUSTED_ANCHOR)
```

`TRUSTED_ANCHOR` is a per-chain random value written as the payload of the
very first `system.boot` event. The anchor is part of the event body, so
it cannot be forged without discovering it from the journal itself.

**Why SHA-256, not an HMAC?** An HMAC would require a key accessible to
the writer and to the verifier. The writer is the same process that wrote
every event, and the verifier is a separate tool run by a human — sharing
a key between them is fragile. The chain property (any edit breaks the
next hash) is enough for tamper detection; post-fact confidentiality of
the journal is not what we're after.

`canonicalJson()` is the standard JCS (RFC 8785) form so two independent
implementations compute the same hash.

### Canonicalization interop (ccsc-713)

`canonicalJson()` (journal.ts:668) implements RFC 8785 over a **narrower
input domain** than the full spec. The journal's event schema is
deliberately ASCII-/integer-/BMP-only — every field is one of:

- hex digests (lowercase ASCII), ISO-8601 timestamps (ASCII), Slack IDs
  (alphanumeric ASCII), or operator-authored reason strings (ASCII)
- integers (`seq`, schema versions)
- booleans, `null`, sorted-key objects, order-preserving arrays

Anything outside this domain — non-integer numbers, `Infinity` / `NaN`,
`undefined`, symbols, functions, bigints, non-BMP strings — is rejected
at canonicalize time with a thrown error. The narrower domain is the
trade we make for keeping the canonicalizer tiny (~25 LoC) without
sacrificing RFC 8785 compatibility within the supported subset.

**Why this matters for journal v2 (`ccsc-22l`)**: when events are signed
with Ed25519, third-party verifiers compute the same canonical bytes
and check the signature against our published public key. Byte-divergence
between our canonicalizer and theirs would silently break verification.
The fixture-pinned interop test (`features/jcs-interop.test.ts` against
`features/jcs-vectors.json`) is the gate that catches such divergence
on every PR.

**Vector suite**: `features/jcs-vectors.json` carries 30 supported
vectors + 5 throws-vectors, every entry annotated with the RFC 8785
section it exercises. The file is hash-pinned in `.harness-hash` — silent
edits would let an "innocent" refactor of `canonicalJson()` change the
canonical form without breaking the spec gate. Re-pinning requires
`scripts/audit-harness init` (engineer-mediated, not automated).

**Vector provenance**: RFC 8785 itself (the Appendix B test data referenced
inline in each vector's `origin` field) plus one synthetic vector that
exercises the actual `JournalEvent` shape that v2 events will sign. We
do not copy the RFC's vectors verbatim because (a) several use non-integer
numbers our canonicalizer rejects and (b) some target full-JSON
canonicalization beyond our integer-only domain. We pin the subset that
applies to our schema and document the rest as throws-cases.

### What tampering does and does not detect

Detects:

- Edit of any event's body → `hash` no longer matches → verify fails at
  that event.
- Reorder of any two events → `prevHash` chain breaks.
- Insertion of a forged event → `prevHash` of the event after insertion
  mismatches.

Does **not** detect:

- **Truncation of the tail** (the last N events deleted). Nothing in
  events 1..N-M-1 points forward to N-M..N, so the chain is valid up to
  where it stops. Mitigations:
  - External log forwarding (Epic 30-B) — tail is mirrored off-host.
  - Trusted-anchor publication — periodically, the latest `(seq, hash)`
    pair is written to a second sink (e.g., a pinned gist or a syslog
    receiver) so a truncation leaves the anchor dangling.
- **Complete journal deletion** — out of scope; at that point the
  attacker has filesystem control and the journal is the wrong layer.

---

## Write path (sequence diagram)

```mermaid
sequenceDiagram
    autonumber
    participant CALL as Caller<br/>(gate / policy / session)
    participant RED as Redactor
    participant WR as Journal writer
    participant FS as audit.log (O_APPEND, 0o600)
    participant TAIL as Tail anchor<br/>(Epic 30-B)

    CALL->>WR: writeEvent(partial)
    WR->>WR: validate, then drop undefined (JSON form)
    WR->>RED: redact(partial.input, partial.reason)
    RED-->>WR: partial' (tokens replaced with [REDACTED:kind])
    WR->>WR: partial'.seq  = ++seq
    WR->>WR: partial'.ts   = nowIso()
    WR->>WR: partial'.prevHash = lastHash
    WR->>WR: partial'.hash = sha256(lastHash || jcs(partial' sans hash))
    WR->>FS: fs.write(fd, JSON + "\n")
    Note over FS: O_APPEND — writes land atomically<br/>at end of file, one JSON per line.
    WR->>WR: lastHash = partial'.hash
    opt External mirror (30-B)
        WR--)TAIL: publish (seq, hash)
    end
    WR-->>CALL: ok | error
```

**Undefined fields are dropped before hashing (ccsc-9vxf).** Callers build
events from optional values: `thread_ts` is `undefined` for a message outside
a thread, `sessionKey` is `undefined` when no thread is active. The line on
disk is `JSON.stringify` output, which already omits an `undefined` object
member and writes an `undefined` array element as `null`. The writer applies
exactly that transform to the whole write input right after validation, so
the hashed form, the on-disk form and the verifier's recomputation are the
same bytes. `canonicalJson` itself stays strict (functions, symbols, bigints
and non-integer numbers still throw).

Before this, `canonicalJson` threw on the `undefined`, the fire-and-forget
`journalWrite()` logged the error to stderr, and the event never reached the
log. From #94 (2026-04-19) until this fix, the journal was missing
`gate.inbound.deliver` for every top-level message, and `gate.outbound.*` and
`policy.*` records for permission requests made with no active thread.

The writer is a single struct (`JournalWriter`) with a mutex around the
increment-hash-write block. All callers serialize through it — the
order of operations matters, and re-entrancy would be a footgun. There
is exactly one `JournalWriter` per process.

File handling:

- Opened once at boot with `O_APPEND | O_WRONLY | O_CREAT`, mode `0o600`.
- `O_APPEND` means concurrent writers on POSIX append atomically; we
  still serialize for the hash chain, not for write safety.
- On rotation signal (Epic 30-B), writer closes and reopens; the
  *new* file begins with a `system.reload` event whose `prevHash` is
  the last hash of the previous file — cross-file chain continuity.

---

## Redaction

Run *before* the event is hashed or written.

```ts
const TOKEN_PATTERNS: Array<{ kind: string; re: RegExp }> = [
  { kind: 'anthropic',  re: /sk-[a-zA-Z0-9-]{20,}/g },
  { kind: 'slack_bot',  re: /xoxb-[0-9]+-[0-9]+-[a-zA-Z0-9]+/g },
  { kind: 'slack_app',  re: /xapp-[0-9]+-[A-Z0-9]+-[0-9]+-[a-f0-9]+/g },
  { kind: 'github',     re: /\bghp_[A-Za-z0-9]{36}\b/g },
  { kind: 'aws_access', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: 'jwt',        re: /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g },
]

function redact(v: unknown): unknown {
  // Deep-walk; replace each match with `[REDACTED:${kind}]`.
}
```

Applied to `input`, `reason`, and any nested string. Not applied to
top-level typed fields (`ts`, `seq`, `kind`, `hash`, …) — those never
carry secrets.

**What redaction does not do:**

- Does not guard against bespoke secrets (internal tokens, user
  messages that contain passwords). The operator is told explicitly
  that the journal may contain message content and must be stored at
  `0o600`.
- Does not claim fitness for compliance frameworks. This is a forensic
  record for one developer, not a SOC 2 audit trail.

**What redaction adds to the hash.** The redacted form is what's hashed,
because that's what ends up on disk. A verifier working from a copy of
the file cannot recover redacted tokens from the hash.

---

## Truncation

Long string values are truncated to a hard limit (default 2048 chars
per field) with a marker `[... truncated 12345 chars]` so the record
stays bounded. Truncation happens after redaction, so a half-truncated
token never appears on disk.

The original length is preserved in a sibling field (`<field>.len`) so
forensics can tell when a payload was large without seeing it.

---

## Projection to Slack (Epic 30-B, not 30-A)

In v0.4.1 the journal is **local only**. The `--audit-log-file` CLI flag
and `SLACK_AUDIT_LOG` env var set the destination; there is zero Slack
surface.

In v0.5.0+ a separate projection component reads the local journal and
forwards a filtered subset to an `#audit` channel, subject to the
outbound gate. The projection is explicitly *not* the source of truth
— the source of truth stays on disk, hash-chained, operator-owned.

Why separate the projection?

1. **The local log must survive Slack being unreachable.** If Slack is
   down, we still want the journal.
2. **The projection filters** — not every event makes sense in a chat
   channel. Filtering belongs in a dedicated transform, not muddled
   into the writer.
3. **The projection can be disabled** without losing anything; the
   journal is primary.

### The reply-delivery outbox is NOT the audit projection (ccsc-o7x.2.1)

The crash-safety epic (`ccsc-o7x`) adds a **reply-delivery outbox** — a durable
"reply owed" record (`DeliveryObligation`) written when a turn reaches its
terminal state, so a failed `chat.postMessage` is retried instead of swallowed.
It is easy to confuse with the audit projection (both touch Slack), so the
boundary is stated explicitly:

| | **Audit projection** (30-B) | **Reply-delivery outbox** (`ccsc-o7x.2`) |
|---|---|---|
| Authoritative for | nothing — it is a best-effort *mirror* of the journal | **delivery** of one outbound reply |
| Source of truth | the local hash-chained journal | the `outbox` field on the session file |
| Stored where | derived from `audit.log` | `Session.outbox` (per-thread state file) — **never** `audit.log` |
| May block tool execution? | never (invariant 1) | never — recorded *before* the send, drained out-of-band by the poller |
| Direction | one-way journal → projection | one-way turn-terminal → outbox → poller → Slack |

Three rules keep them disjoint:

1. **The obligation is never written to `audit.log`.** It lives in the session
   file. The journal records *that a reply was owed/sent* as ordinary events if
   at all; it is not the delivery ledger.
2. **The audit projection is never made authoritative for delivery.** A reply
   appearing (or not) in the `#audit` projection says nothing about whether the
   reply was delivered — only the outbox does.
3. **Neither blocks tool execution.** The projection swallows failures
   (invariant 1); the outbox is written atomically with the turn's terminal
   marker and drained by a *separate* leased poller (`ccsc-o7x.2.2`), so a
   Slack outage delays delivery without stalling the turn.

#### The delivery poller (`ccsc-o7x.2.2`)

`supervisor.drainOutbox(send, opts?)` is the **consumer** side of the outbox —
one pass over every `pending` obligation (`pendingDeliveries()`). For each it
performs the real Slack send via the injected `send` and resolves the obligation
in one fenced write, replacing the old stderr-and-swallow on a failed
`chat.postMessage`:

- **success** → `state: 'delivered'`, `attempts` incremented;
- **retryable** error (rate limiting, transient 5xx, network — `classifyDeliveryError`
  in `lib.ts`) → retried in-pass with exponential backoff (`computeBackoffMs`) up
  to `maxAttempts` (default `DEFAULT_MAX_DELIVERY_ATTEMPTS = 5`), then dead-lettered
  if still failing — bounded, never an infinite loop;
- **non-retryable** error (channel gone, bad auth, payload malformed — the
  `NON_RETRYABLE_SLACK_ERRORS` set) → `state: 'dead'` immediately, the Slack error
  code recorded in `lastError` (a dead-letter is never a silent black hole).

The classification + backoff helpers are pure functions in `lib.ts` (so they are
unit-testable and the supervisor keeps zero Slack-SDK coupling); the send loop +
state transitions live in `supervisor.ts` (outside AGP's vendored kernel).

**Lease discipline — why the poller can't double-send.** Every obligation is
delivered under the fencing lease held over its session (`ccsc-o7x.1.1`). The
poller re-checks the lease (`heartbeat`) immediately *before each send* and again
*before the persist*; if a newer owner has superseded it, the poller yields
without sending (or without committing) and leaves the obligation `pending` for
that owner — so a stale owner never races a live one into a duplicate post. The
benign lease-loss yield does **not** quarantine the session (that would lock out
the legitimate new owner); only a genuine fenced write or save failure does. The
residual crash-window duplicate — *sent but not yet marked delivered* — is closed
by the idempotency key (`DeliveryObligation.id`) in `ccsc-o7x.2.3`; the lease
covers the in-process superseded-owner race, idempotency covers the cross-restart
one. Throughout, the poller touches **only** the outbox — never `audit.log`,
never the projection (the three rules above hold unchanged).

#### Idempotent redelivery (`ccsc-o7x.2.3`)

The lease stops a *superseded owner* from double-sending, but it cannot help the
**ambiguous failure**: the post reached Slack and the message landed, but the ack
was lost (timeout / crash) before the obligation could be marked `delivered`. On
the next pass the obligation is still `pending`, so a naive retry would post the
reply twice. The fix is a deterministic idempotency key:

- `deliveryIdempotencyKey(ob)` (pure, `lib.ts`) derives `ccsc-reply:<id>` from the
  obligation's stable `id` (the same id the 2.1 doc calls the logical-message
  identity). Same obligation → same key, across restarts.
- `makeIdempotentSend(deps)` (pure combinator, `lib.ts`) wraps a raw Slack post:
  before posting it asks `deps.findDelivered(channel, thread, key)` whether a
  message bearing that key already exists in the thread; if so the send is a
  **no-op** (the prior post stands), otherwise it posts under the key
  (`deps.post` stamps it into Slack message `metadata`, `event_type`
  `ccsc_reply_delivery`). The poller (`drainOutbox`) consumes the wrapped `send`
  unchanged — idempotency is a property of the send, not of the poll loop.

So **exactly-once visible delivery = lease (in-process) + idempotency key
(cross-restart)**: the lease blocks the live race, the key makes any replay after
an ack-loss window a no-op. `lib.ts` imports no Slack SDK — the production
`findDelivered` (scan `conversations.replies` for our delivery metadata) and
`post` (`chat.postMessage` with the key stamped) are injected from `server.ts`,
so the combinator stays in AGP's vendored kernel.

---

## Signed events — journal v2 (ccsc-22l)

Journal v2 layers Ed25519 signing on top of the hash chain. The schema
bump is **additive only**:

| Field | v1 | v2 |
|---|---|---|
| `v` | `1` | `2` |
| `signature` | absent | base64-encoded 64-byte Ed25519 over canonical bytes |
| `policy_attestation` | absent | `{ digest: <sha256-hex>, alg: 'sha256' }` |

The `signature` signs the same canonical bytes the `hash` covers
(`canonicalJson(event minus hash minus signature)`). Hash and
signature are independent attestations of the same payload, not
nested — the hash protects the chain order, the signature protects
the writer identity.

`policy_attestation.digest` is computed by `policyDigest()` in
`policy.ts` (SHA-256 of `canonicalJson(sortedById(rules))`). It ties
every event to the policy in effect when the writer wrote it — without
it, an audit reader can tell THAT a decision happened but not UNDER
WHAT RULES.

### Module ownership (`no-journal-imports-policy` invariant)

`journal.ts` MUST NOT import from `policy.ts`. The digest crosses the
module boundary as an opaque 64-char hex string — `journal.ts` treats
it as a primitive. The reverse direction (`policy.ts` importing
`canonicalJson` from `journal.ts`) is permitted: both modules need
the same canonicalizer to agree on byte form. The invariant is
enforced by `.dependency-cruiser.js`.

### Writer modes

| Boot config | Writer emits |
|---|---|
| `signingKey: undefined` (no SOPS key, or `--no-audit-signing`) | v1 events (backward-compatible) |
| `signingKey: <Ed25519KeyPair>` | v2 events with `signature` |
| `signingKey: <kp>, policyDigest: <hex>` | v2 events with `signature` + `policy_attestation` |

`JournalWriter.setPolicyDigest(digest)` updates the attestation on
subsequent events when the operator hot-reloads policy. Calling it on
an unsigned writer is a no-op.

### Verifier (`verifyJournal(path, opts)`)

`opts.initialPublicKey` is the operator's published key (the one pinned
in the external gist per `key-management.md`). The verifier walks the
chain and:

1. Checks the schema version transition: v1 → v2 contiguous is
   permitted; v2 → v1 after a v2 event is a **rollback tamper signal**
   and fails verification.
2. For v2 events that carry a `signature`, verifies it against the
   currently-active public key. The verifier swaps keys on every
   accepted `system.key_rotation` event — that event itself must
   verify under the OLD key, after which `input.new_public_key`
   becomes active.
3. A v2 event with a `signature` but no verifier-provided key fails
   loudly (you cannot verify a signed chain without the key).
4. A v2 event WITHOUT a `signature` while the verifier holds a key is
   rejected (unsigned event smuggled into a signed chain).

### Verification anchors — closing the head-truncation / downgrade residuals (ccsc-x0t.7)

The genesis-seq pin (`ccsc-x0t` / #264) rejects a *naive* head-shear (drop
`seq=1`, leave survivors at `seq=2…`). It does **not**, by itself, stop two
attacks a writer-capable adversary can still mount, both documented as the
`ccsc-x0t.2` residual:

- **v1 renumber + rechain.** On an *unsigned* (v1) chain the hash chain is a
  bare keyless SHA-256, so the attacker shears the head, renumbers survivors to
  `seq=1…`, and recomputes the chain with no secret — it verifies clean.
- **Uniform downgrade to v1.** Even a *signed* (v2) chain can be rewritten so
  every event is unsigned v1 (signatures stripped). The verifier's v2→v1
  rollback check only fires *within* a file once a v2 has been accepted; a
  file that is uniformly v1 never trips it.

Two optional `VerifyOptions` anchors close these — both are operator-supplied
out-of-band facts the attacker cannot reproduce from the file alone:

| Option | Rule enforced | Defeats |
|---|---|---|
| `pinnedGenesisHash` | the **first** accepted event's `prevHash` MUST equal this exact value | head-shear + rechain (v1 *and* v2): a sheared file's new first event has a different `prevHash` |
| `v2FloorSeq` | every event with `seq ≥ v2FloorSeq` MUST be `v2` (a v1 event at/after the floor is a break) | uniform downgrade-to-v1 of a chain that was signed from `v2FloorSeq` onward |

The genesis hash is the writer's `initialPrevHash`, chosen at journal creation;
an operator who records it out-of-band (e.g. alongside the published signing
key) can pin it. `v2FloorSeq` is the `seq` at which the operator turned signing
on. Both are exposed on the verify CLI as `--expected-genesis-hash <hex>` and
`--v2-floor-seq <N>`. Absent either option, verification behaves exactly as
before — these are additive, opt-in hardening for operators who captured the
anchors.

These anchors are **contract-level convergent** with the signed-head-checkpoint
design the sibling [agent-governance-plane](https://github.com/jeremylongshore/agent-governance-plane)
ships independently (`src/journal/verify.ts`): same idea (an out-of-band pinned
anchor the file can't self-attest), **CCSC's own implementation, no shared code**
— both stay runnable standalone (`ccsc-j39`).

### Rotation and slice reseed

`audit.log` grows unbounded; an operator rotating it (archive the old file,
start a new one) must preserve chain continuity across the boundary. The reseed
protocol:

1. Note the **last event's `hash`** in the file being archived — call it `H`.
2. Open the new file with `JournalWriter.open({ initialPrevHash: H, … })`. The
   writer already supports this (no code change) — the new file's `seq` restarts
   at 1 but its genesis `prevHash` is `H`, so the two files chain end-to-end.
3. To verify the new slice in isolation, pass `--expected-genesis-hash H`
   (the archived file's head). To verify the full history, concatenate the
   files in order and verify the whole — the seams chain because each new-file
   genesis `prevHash` equals the prior file's head `hash`.

Rotation is therefore a documented *operator procedure* plus the two verify
anchors, not a new mechanism in the writer. A rotated-and-anchored history is
as tamper-evident as an un-rotated one; a rotation that forgets to record `H`
loses the cross-file link (the new file verifies as its own chain, but nothing
ties it to the archived prefix — call that out in the runbook).

### `system.key_rotation` event

| Field | Value |
|---|---|
| `v` | `2` |
| `kind` | `'system.key_rotation'` |
| `actor` | `'session_owner'` |
| `input.old_public_key` | base64 of the retiring key |
| `input.new_public_key` | base64 of the incoming key |
| `input.rotation_reason` | `'scheduled-90day'` / `'compromise-suspected'` / `'operator-initiated'` |
| `signature` | signed under the OLD key |

The verifier uses the old key to verify this event, then switches to
`input.new_public_key` for every subsequent event. This is the
same pattern RFC 6962 Certificate Transparency uses for log-key
rotation: the rotation itself is part of the auditable record,
signed by the authority that's stepping down.

### Backward-compatible reading

The verifier accepts any of:
- All v1 chain (no public key needed)
- All v2 chain with `initialPublicKey`
- v1-then-v2 contiguous transition with `initialPublicKey` (the
  cutover lands as the operator boots into signed mode)

Mixed v2-then-v1 is rejected — the only legitimate way a chain
contains a v1 event after a v2 event is a downgrade attack, so it's a
tamper signal.

See `000-docs/key-management.md` for the operational doc on key
storage (SOPS+age), rotation cadence (90 days), and recovery
procedures.

---

## Verification command

Epic 30-A ships `verifyJournal(path)` as an exported function from
`journal.ts`. Behavior:

1. Read the file line-by-line, parse each as JSON.
2. Reject if schema versions differ or the event fails strict
   `JournalEvent` validation.
3. For each event, recompute
   `expected = sha256(prevHash || jcs(event sans hash))` and compare.
4. On any break, return a `VerifyResult` with `ok: false` and a
   `break` describing `lineNumber`, `seq`, `ts`, `reason`, and — when
   applicable — `expected` / `actual` hashes. The function never
   modifies the file.
5. On success return `{ ok: true, eventsVerified: N }`.

### Example 3-line log

A minimal intact chain — each `prevHash` equals the previous event's
`hash`, and `seq` increments by one. (Hashes truncated for
readability; real entries are 64-char hex.)

```jsonl
{"v":1,"seq":1,"ts":"2026-04-19T18:57:00.100Z","kind":"system.boot","actor":"system","prevHash":"0000…0000","hash":"a1b2…c3d4"}
{"v":1,"seq":2,"ts":"2026-04-19T18:57:00.420Z","kind":"gate.inbound.deliver","actor":"system","sessionKey":{"channel":"C01","thread":"17..."},"prevHash":"a1b2…c3d4","hash":"5e6f…7890"}
{"v":1,"seq":3,"ts":"2026-04-19T18:57:01.015Z","kind":"gate.outbound.allow","actor":"claude_process","sessionKey":{"channel":"C01","thread":"17..."},"prevHash":"5e6f…7890","hash":"9abc…def0"}
```

Any edit to any field in line 2 changes its recomputed `hash` —
verification fails at line 2. Reordering lines 2 and 3 makes line 3's
`prevHash` no longer equal line 2's new `hash` — verification fails
at line 3. Deleting line 3 silently (tail truncation) is **not**
detected by the chain alone; see §107-115 for why, and Epic 30-B for
the external-anchor mitigation.

### CLI (`--verify-audit-log`)

Epic 30-A.15 wires `verifyJournal()` as a `server.ts` subcommand. The
intercept runs before any state setup — no `.env`, no `STATE_DIR`, no
Slack client needed. An operator can copy a journal off the host and
verify it from anywhere the repo is checked out.

```bash
bun server.ts --verify-audit-log ~/.claude/channels/slack/audit.log
# Fail if the log has fewer than N events (catches a wiped/truncated log):
bun server.ts --verify-audit-log ~/.claude/channels/slack/audit.log --min-events 100
```

Output contract (stable — operators may grep):

- Success: `OK: <N> event(s) verified in <path>` on stdout.
- Break: multi-line `FAIL:` block on stderr with `line:`, `seq:`, `ts:`,
  `reason:`, plus `expected:` / `actual:` when applicable and an
  `events verified before break:` tail for truncation forensics.
- Too short: `FAIL: audit journal too short …` on stderr when `--min-events N`
  is set and fewer than `N` events verified.

**`--min-events N` — the eventsVerified floor (ccsc-x0t.9).** A hash-clean chain
that verifies *zero* events (a wiped-to-empty `audit.log`) returns
`{ ok: true, eventsVerified: 0 }` and would otherwise print `OK: 0 event(s)
verified` with exit `0` — so a monitoring cron reads a **destroyed log as
"verified clean."** An operator who knows the log should hold at least `N`
events passes `--min-events N`; if it has been truncated below that, verification
**fails** (exit 1). The floor is operator-supplied, not a hard "empty = fail",
because a first-boot log legitimately has zero events. This is a *lower-bound*
liveness check on top of the hash-chain integrity check — it does not detect a
full-file forge (see § Signed events for that), only a shrink.

Exit codes:

- `0` — chain intact end-to-end (and ≥ `--min-events` when set).
- `1` — chain break (hash mismatch, `prevHash` mismatch, `seq` gap,
  schema violation, version skew, or parse error) **or** fewer events than
  `--min-events`.
- `2` — unexpected error in the verifier itself (should not happen in
  production; surfaced for operator visibility over a silent success).

---

## Storage and rotation

- One file: `<SLACK_AUDIT_LOG or --audit-log-file>` or
  `~/.claude/channels/slack/audit.log`.
- Mode `0o600`.
- Rotation: Epic 30-B, based on file size or external signal. Each
  rotated file is written with a `system.reload` event whose
  `prevHash` ties it to the previous file.
- No retention policy in the plugin — operator decides when to archive.

---

## Relationship to other subsystems

- **Inbound gate** calls `writeEvent({kind: 'gate.inbound.drop', ...})`
  on every rejected event. Drops are journaled even though they never
  reach Claude — this is how we see attack attempts.
- **Button-click relay** (`block_actions`, inbound primitive #9 in
  `THREAT-MODEL.md`) journals through the same two kinds with
  `input.source: 'block_actions'`: every gate-rejected click is a
  `gate.inbound.drop` (gate miss or `interaction.already_consumed`),
  and every delivered click is a `gate.inbound.deliver` carrying the
  clicked `action_id` and the session key it activated — a click is a
  security-relevant inbound event that can trigger agent action, so it
  leaves a chain record on both outcomes. Transport redeliveries of the
  same click (duplicate `action_ts` within the dedup TTL) are filtered
  *before* the gate and are not journaled — exactly as message-event
  redeliveries are: a Slack retry is transport noise, not a gate
  decision, and journaling it would let a flaky connection spam the
  chain. The outbound side journals `gate.outbound.deny` when a
  reply's blocks payload is rejected for a reserved `perm:`
  `action_id`.
- **Outbound gate** journals every reply attempt, allowed or refused.
- **Policy evaluator** has no journal dependency; the caller emits the
  decision event.
- **Session supervisor** emits activate/quiesce/deactivate/quarantine
  events. Quarantine also files a bead (separate subsystem).
- **Pairing flow** emits issued/accepted/expired.

The journal is read-only to every other component except its own
writer. No one else opens the file.

---

## Pairing events (ccsc-rc1 / ccsc-scv)

The journal declares three `pairing.*` event kinds. Wiring them into the
running server is not uniform, because pairing state lives in
`access.json` and two of the three lifecycle transitions happen outside
the server process. The table below pins the emission site for each.

| Event | Trigger | Emission site | Ships in |
|---|---|---|---|
| `pairing.issued` | Unknown Slack user DMs the bot; server allocates a pending code | `server.ts` pair-handler in `handleMessage` | v0.5.0 |
| `pairing.expired` | `pending[code].expiresAt <= Date.now()` on next `getAccess()` | `server.ts getAccess()` after `pruneExpired()` | ccsc-rc1 (PR #149) |
| `pairing.accepted` | `/slack-channel:access pair <code>` adds the sender to `allowFrom` | `server.ts getAccess()` via allowFrom snapshot diff | ccsc-scv |

### Why pairing.accepted needs a diff, not a direct emit

`/slack-channel:access pair <code>` is a Claude Code skill. It runs in
Claude's process space, not in the running MCP server's process. It
mutates `access.json` directly (atomic write, mode `0o600`) and the
server only observes the change on its next load. There is no IPC
channel from the skill back to the server, and inventing one would
introduce a new trust boundary for a single observational event.

Three designs were considered when scoping ccsc-scv:

1. **File-watcher** — `server.ts` installs `fs.watch` on `access.json`,
   diffs the prev/next state on each change event. Pros: responsive.
   Cons: `fs.watch` behavior varies across platforms and filesystems
   (FAT, SMB mounts, Docker bind-mounts), debouncing is required to
   collapse rename-tmp-to-target saves, and a broken watcher fails
   silently.
2. **Skill writes a journal-drain file** — the skill appends a
   `pairing.accepted` record to a sidecar file the server drains on
   startup and on demand. Pros: no race, no platform variance. Cons:
   introduces a second writer to the audit surface, complicates the
   hash-chain story (who seals the event?), and makes the skill itself
   a contributor to the append log.
3. **Relocate pairing into the server process** — skill becomes a thin
   CLI shim that signals the server (SIGUSR1 + staging file, named
   pipe, or local HTTP) to perform the mutation. Pros: single writer.
   Cons: largest surface area change; adds a new IPC attack vector
   with its own gate + authorization contract; inverts the current
   separation where the skill is the only thing that can approve
   pairings.

### The chosen approach: lazy snapshot diff in `getAccess()`

`server.ts getAccess()` already runs on every inbound message (it is
how the server observes `access.json` edits). The same hot path that
calls `pruneExpired()` and journals `pairing.expired` can hold a
module-level snapshot of the prior `allowFrom` set, compute the
difference against the current one, and emit one `pairing.accepted`
per newly-added user id.

Pseudocode (see `server.ts` for the real wiring):

```
let prevAllowFrom: ReadonlySet<string> | null = null

function getAccess() {
  const access = loadAccess()
  for (const [, entry] of pruneExpired(access)) journal(pairing.expired, ...)
  if (prevAllowFrom !== null) {
    for (const userId of detectNewAllowFrom(prevAllowFrom, access.allowFrom)) {
      journal(pairing.accepted, { user: userId })
    }
  }
  prevAllowFrom = new Set(access.allowFrom)
  return access
}
```

Properties this gives us:

- **Platform-agnostic.** No filesystem watcher; the existing `loadAccess()`
  round-trip carries the signal. Works on every supported platform and
  every filesystem layout.
- **First-call baseline.** The first `getAccess()` after boot seeds the
  snapshot without emitting events; this avoids spamming the journal
  with the entire pre-existing `allowFrom` on every process restart.
- **Tamper-resistant by construction.** The diff fires on any
  `allowFrom` growth, not just skill-driven additions. If an operator
  edits `access.json` by hand or an attacker tampers with the file,
  the server's next hot-path read sees the delta and records it. This
  is stronger than Options 2 or 3, which are skill-/IPC-scoped.
- **Lazy and bounded in latency.** Detection is gated by the next
  inbound message. In practice `getAccess()` runs within seconds of
  any meaningful activity, so the audit entry arrives close to the
  acceptance time. The event timestamp reflects detection, not
  acceptance; operators who need the exact acceptance moment read the
  `access.json` mtime in parallel.
- **Semantic on the event name.** `pairing.accepted` fires on any
  `allowFrom` addition, regardless of which path (pair code, `access
  add <user_id>`, or manual edit) caused it. In practice every
  production path goes through the skill, but the event name is a
  statement about the state transition, not the command that drove
  it. This keeps the implementation trivial and the invariant clear:
  *an `allowFrom` addition always produces exactly one
  `pairing.accepted`*.
- **Removal is silent.** Entries leaving `allowFrom` are not a pairing
  event; no `pairing.removed` kind exists and we do not invent one.
  The declared set stays at 19 kinds.

Edge cases the implementation handles:

- **Duplicates in the input array.** `access.allowFrom` is a `string[]`
  and callers are not required to deduplicate. The snapshot + diff use
  `Set` semantics, so a duplicate value never produces a second event.
- **Pre-existing entries at boot.** The first `getAccess()` call
  establishes the baseline by setting `prevAllowFrom = new Set(...)`
  before any comparison runs. Entries present at boot produce no
  events; only growth *after* boot is journaled.
- **Static mode.** `getAccess()` short-circuits to the frozen
  `staticAccess` without re-reading the file. In static mode the
  allowlist does not grow at runtime, so no diff is needed and none is
  performed.
- **Concurrent boot race.** The snapshot is initialized on the first
  `getAccess()` call, not at module load. The window between server
  boot and first message is a window where an acceptance would be
  missed — but this is identical to the `pairing.issued` behaviour
  (no events fire before the socket is up), so symmetry is preserved.

### The detection primitive

The pure diff is factored into `detectNewAllowFrom(prev, current)` in
`lib.ts`. It takes the prior snapshot (`ReadonlySet<string> | null`)
and the current `allowFrom` array, and returns the new user ids. When
`prev` is `null` (no baseline yet) it returns `[]` — the
first-call-seeds-baseline contract lives in this function rather than
in the server wiring.

---

## Streaming reply (ccsc-ele)

Long Claude replies stream into Slack progressively via `chat.update`:
the user sees the message body grow in real time. Implemented in
`stream-reply.ts:streamReply()`.

### Journal contract — exactly two events per stream

| Phase | EventKind | When | Body |
|---|---|---|---|
| Stream start | `gate.outbound.allow` | Before any Slack call, after pre-flight gate | `input.full_text_hash` (SHA-256 of complete text), `input.expected_chunks`, `input.stream: true` |
| Stream end | `system.stream_finalize` | After last chunk lands (success or mid-stream failure) | `input.ts` (cached message ts), `input.chunks_sent`, `input.committed_hash`. `outcome: 'allow'` on success, `'deny'` on mid-stream failure with `reason` |

**Critical: NO per-chunk events.** Recording each chunk would cause
O(n²) canonicalize cost on the hash chain and introduce a finalization
race where chunk-N's event might land before chunk-(N-1)'s. The
pre-committed hash + matching finalize hash is the integrity property:
a verifier replaying the chain can confirm the message that was sent
matches the hash committed at start — without needing intermediate
state.

### Cached-ts invariant

`chat.update` calls reuse the `ts` returned by the initial
`chat.postMessage`. The dispatcher never recomputes the ts, never
takes it from caller input. Pinned by test.

### Per-chunk gate check

`assertOutboundAllowed` runs on EVERY chunk, not just the initial.
The journal events stay at one-per-stream, but the gate's defensive
check happens every time. If the channel is removed from access
mid-stream:

1. Gate throws on the next chunk's check
2. streamReply catches the throw
3. `system.stream_finalize` is written with `outcome: 'deny'` and
   the reason
4. Stream returns `failed_mid_stream` with chunks-sent count

This addresses verification plan item #8 ("`chat.update` after channel
removal still rejected") without per-chunk event noise.

### Rate-limit awareness

Slack's `chat.update` is Tier 4: 1 req/sec per channel. Default
`rateLimitMs = 1000`. `streamReply` sleeps between chunks; the sleep
is injected as a dep so tests bypass wall-clock waits.

### Audit-resilience asymmetry

| Where journal throws | Behavior | Rationale |
|---|---|---|
| `gate.outbound.allow` at start | streamReply REJECTS — no Slack post happens | Posting content that can't be journaled is the worse outcome; aborting before postMessage is the safer fail |
| `system.stream_finalize` at end | streamReply catches, logs to stderr, returns `completed` anyway | Chunks already landed in Slack — they can't be unwound. A missing finalize event is an audit gap, not a correctness break |

Pinned by two distinct tests.

---

## Admin verb events (ccsc-3w0)

Operator-initiated admin commands (`!clear`, `!restart`) emit five
distinct EventKinds. Each is journaled BEFORE side effects (tmux
send-keys, supervisor.quiesce, Slack reaction) so the durable record
exists even if the side effects fail.

| EventKind | Emitted by | Carries | When |
|---|---|---|---|
| `admin.clear` | `dispatchAdminCommand` | `sessionKey: { channel, thread }`, `actor: 'session_owner'` | `!clear` accepted (allowlist pass) |
| `admin.clear.denied` | `dispatchAdminCommand` | same + `reason` | `!clear` rejected (allowlist miss) |
| `admin.restart` | `dispatchAdminCommand` | `sessionKey`, `actor` | `!restart` redeemed (nonce verified) |
| `admin.restart.denied` | `dispatchAdminCommand` | same + `reason` (allowlist miss OR nonce-verification failure) | `!restart` rejected |
| `admin.restart.challenge` | `dispatchAdminCommand` | `sessionKey`, `input.expires_at` | `!restart` first phase — nonce minted + DM'd |

### Nonce is never journaled

`admin.restart.challenge` records the challenge expiry timestamp but
**NOT** the nonce value. A journal-read attacker who could harvest the
nonce would have a free replay credential. The expiry is recorded so
an investigator can correlate challenge timing with subsequent
verifications (`admin.restart` or `admin.restart.denied` events
follow within the TTL).

Verified by test `server.test.ts §"ccsc-3w0 — journal does NOT record
the nonce itself"`.

### admin.* are signed under v2 from day 1

Per the rollout's locked design: every admin event signs with the
operator's Ed25519 audit key (ccsc-22l) and carries
`policy_attestation` with the active policy digest. A future operator
auditing "did I really run this !restart?" can verify the signature
plus prove what policy was in effect at the moment.

### Module-boundary invariant — admin.ts ⊥ manifest.ts

`admin.ts` MUST NOT import from `manifest.ts`. Admin verbs are
authoritative operator actions; the manifest module is advertising-
only ("advertisements are not grants"). If `admin.ts` imported
`manifest.ts`, a peer bot that advertises a capability could influence
admin dispatch — exactly the bypass the 31-A.4 invariant exists to
prevent. Enforced by `.dependency-cruiser.js` rule
`no-admin-imports-manifest`.

---

## Non-goals

- **Not a log aggregator.** One host, one file.
- **Not a compliance-grade audit system.** The operator is a single
  developer; the threat model treats them as trusted.
- **Not a distributed append log.** No Raft, no external receipts (the
  trusted-anchor publication in 30-B is a one-line gist write, not a
  consensus protocol).
- **Not a metrics pipeline.** Events carry structure sufficient for
  forensics, not for dashboards.
- **Not deletable from the running process.** The writer does not
  expose a `truncate` or `delete` method. Operator removes files via
  the OS when they archive.

---

## Invariants

Every 30-A PR is checked against these.

1. Every security-relevant event flows through exactly one
   `JournalWriter`.
2. Redaction runs before hashing; the hashed form is the on-disk form.
3. `hash_n = sha256(prev_hash || jcs(event_n sans hash))`, SHA-256,
   JCS canonical JSON.
4. `seq` is monotonic per chain and never reset mid-file.
5. Writes are `O_APPEND` + newline-delimited JSON; one line = one
   event.
6. No module outside the writer opens the audit file for write.
7. Verification tool matches the write implementation bit-for-bit;
   both share the serializer.
8. Rotation, when it arrives in 30-B, preserves chain continuity via
   a `system.reload` event whose `prevHash` ties files together.
9. An `undefined` field never costs an event: the writer drops it the way
   JSON serialisation does, before redaction and hashing (ccsc-9vxf).

---

## References

- Schneier, B. & Kelsey, J. (1999). *Secure Audit Logs to Support
  Computer Forensics.* ACM TISSEC — hash-chain construction.
- Sigelman, B. et al. (2010). *Dapper, a Large-Scale Distributed
  Systems Tracing Infrastructure.* Google — correlation ID shape.
- RFC 8785 (2020). *JSON Canonicalization Scheme (JCS)* — serializer
  used for hashing.
- [`../ARCHITECTURE.md`](../ARCHITECTURE.md) — journal sink component
  definition.
- [`../000-docs/THREAT-MODEL.md`](THREAT-MODEL.md) — T8 (audit-log
  tampering).
- Bead **ccsc-hmj** — this document. Blocks Epic 30-A (ccsc-5pi).
- Epic 30-A children (ccsc-5pi.1 – ccsc-5pi.11) — implementation
  beads.
