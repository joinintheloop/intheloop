# In the Loop iOS companion: implementation plan

**Basis, 2026-10-30:** the brief and all named repository files, including `ios/`. Existing behavior is grounded there; **all new names, paths, limits, estimates and implementation/product choices are proposed assumptions**. External Firebase references check platform feasibility only.

Mac remains authoritative: every Claude call uses the desktop setup/plan; iOS has no model credentials or Claude app integration. LAN needs no cloud account; opt-in **Connect** creates one. Assume one authoritative Mac/several paired devices, no teammates/payments/cloud execution.

## 1. Features by screen

Follow `ui-principles.md`: four destinations, one meeting control bar, one switchable panel, explain actions before permissions. Loop/work/history/calendar are Home drill-downs; pairing/Connect/preferences are sheets. Keep `Theme.swift`'s pine `#2f6f62`, amber `#e0a422`, warm paper/dark meeting and clay orb; use SF system type, Dynamic Type and Reduce Motion.

| iOS surface | Desktop equivalent / phone scope |
|---|---|
| Home (`LoopsView.swift`) | `ProjectSummary`, `projects:list`, `projects:calendar`: readiness, build progress, next meeting, day/week agenda with clear times. Separate snapshot age from Mac reachability; cached “in-meeting” is not live presence. |
| Loop (`LoopView.swift`) | `work:list`, prepared sections, recent meeting history/minutes, small before/after previews. Quick feedback targets work/revision and shows queued/delivered/applied states. |
| Pre-join (`PreJoinView.swift`, new) | `SessionLinkInfo`/`join:info`: agenda, changes, booked/held/missing/now, meet early and text mode. Fresh Mac acknowledgment required to join. |
| Meeting (`LiveView.swift`) | Stage, captions, transcript, sections; all `Ask` variants (choice/confirm/rate). One bottom bar for compose/send, later mic, more and leave; transcript/agenda/minutes share a panel/sheet. Dismiss and end are distinct. |
| End (`EndView.swift`, new) | Rating, confirmed decisions, minutes, next booking and build status; cached reading/queued comments when Mac sleeps. |
| Phone conveniences | Quick feedback, decision cards, calendar deep links, local reminders and later push. At most one build nudge/day/loop; booking reminders remain separate, matching desktop architecture. |

Keep agent installation/login, project creation/import, connector configuration/export execution, filesystem/raw trace/eval tools and heavy artifact editing on Mac. V1 previews are static: existing loopback `stage.url` cannot work remotely. No arbitrary project HTML from Firebase; advanced roadmap features are later scope.

## 2. Phases: one useful PR each, in order

| Phase | Useful scope / done-when |
|---|---|
| **1 — Tonight: reliable LAN companion** (assume 3–5 hours, one engineer) | Existing SwiftUI/bridge: add compact agenda with already-allowed `projects:calendar`, preserve failed-send drafts, persist lastSync, clear cache/live state/drafts on unpair, fix `slides` versus `deck` icon. Add a small fixture seam. **Done:** unsigned simulator pairing → loops/agenda → demo captions/choice → failed-send retry → offline/relaunch → unpair, with screenshots/video. Use `demo.ts` and fixture responses, no model calls or Apple changes. Existing plaintext HTTP bearer remains a development PoC until phase 2. |
| **2 — Secure LAN async companion** | Shared v2 messages, QR keys, encrypted cache, snapshots/history/previews, durable feedback and crash-safe receipts; same service instance as Mac window. **Done:** read cached work/minutes with Mac stopped; queue feedback, restart both sides and reconnect with one feedback/task effect; reject wrong keys/revoked pairing. |
| **3 — Connect: remote async companion** | Opt-in anonymous auth, persistent identity, encrypted Firestore sync/pairing/rules. **Done:** emulator tests then configured Firebase smoke with LAN disabled: pair, view snapshot, queue while Mac off, deliver on wake; token refresh/restart and revocation/rotation pass. LAN-only creates no cloud identity/listeners. No Admin SDK/Functions. |
| **4 — Text meetings from iOS** | Start/attach/state, controller lease, replayable events on both transports. **Done:** pre-join → start → text/choice/confirm → leave/rating → minutes/booking/build; reconnect without duplicate action/text. Reject simultaneous controllers, stale answers and expired commands. |
| **5 — Calendar and polish** | Version-checked reschedule/cancel, history pagination, preview anchors, local reminders/accessibility. Offline schedule edits stay drafts requiring fresh confirmation. **Done:** conflicts handled, accepted bookings replace reminders, small-screen/large-text layouts pass; no APNs required. |
| **6 — Voice and release** | On-device recognition/local speech first, audio ownership/interruption/device tests. **Done:** owner-enabled signing/TestFlight and real-device validation. Apple sign-in and APNs are separate follow-ups; nothing tonight depends on them. |

Phases 1–5 are simulator-testable; permissions/background/network need device validation before public release. Each implementation PR gets the ADR, architecture/devlog updates and review/CI required by `CLAUDE.md`. This task only writes this plan.

## 3. Firestore, pairing, encryption and rules

### Exact namespace and contents

`U`: initial Mac anonymous Auth UID/stable user namespace. `P`: **separate** phone anonymous UID. `M`: random Mac ID. Opaque content IDs map to project names only inside ciphertext. Never share auth tokens. `B` = `/users/{U}/macs/{M}`.

| Document path | Minimum plaintext / encrypted payload |
|---|---|
| `/users/{U}` | Immutable `ownerUid=U`, schema, creation time, Connect consent time. No email/name/plan entitlement; optional profile is encrypted. |
| `B` | Immutable `authUid=U` for v1, active flag, current key epoch, protocol, last-seen/lease deadline. Encrypted Mac display name and capabilities. |
| `/users/{U}/devices/{P}` | Immutable auth UID, Mac ID, device role, originating invite ID, active/revoked and creation time. Encrypted device label. Owner-managed membership ACL. |
| `/users/{U}/devices/{P}/keys/{epoch}` | Epoch and encrypted wrap of that Mac's space key under this phone's pairing key. Never a plaintext content key. |
| `/pairings/{I}` and `/pairings/{I}/claims/{P}` | Invite: owner/Mac IDs, expiry, open/consumed/revoked and approved UID. Claim: creation time plus encrypted pairing proof/device label. `I` is a random 256-bit lookup capability, distinct from the encryption secret. |
| `B/snapshots/home`, `B/snapshots/{opaqueLoopId}` | Envelope epoch/revision/time; encrypted loop index, calendar, work list, recent meeting summaries/minutes references, pending decisions and preview manifest. Home carries the live-session reference inside ciphertext. |
| `B/history/{opaqueMeetingId}`, child `pages/{pageId}` | Encrypted minutes, decisions and paginated transcript; page references/order inside encrypted manifest. |
| `B/previews/{opaquePreviewId}` | Encrypted thumbnail bytes, work reference and revision. Maximum 128 KiB encoded document; no full artifacts/audio uploads. |
| `B/mailbox/{P}/commands/{C}`, sibling `receipts/{C}` | Immutable random command ID; envelope, server creation/expiry, durable/live class. Encrypted method/arguments/meeting context; encrypted receipt result/error and applied revision. Rules bind sender through path `P`. |
| `B/meetings/{opaqueSessionId}`, child `events/{batchId}` | Encrypted checkpoint/current ask/controller state and event batches; plaintext epoch, revision/sequence range and expiry for replay/cleanup. |
| `/users/{U}/usage/{YYYY-MM}_{M}` | Mac-only daily read/write/byte estimates, command counts and meeting seconds; per-user future billing telemetry, not trustworthy invoices. |

Validate envelopes: version, epoch, nonce, ciphertext/tag. Plain ACLs, routing IDs, timestamps, sequence/revision, expiry, sizes and usage expose membership/activity volume. Encrypt **names/titles/goals, paths/selectors, schedules/agenda, transcripts/minutes, feedback/decisions/errors, previews and Claude plan usage**. No pairing key/LAN bearer in Firestore. Exempt ciphertext/nonce from indexes. Cap content/commands/claims at 256/64/8 KiB; page larger content. Keep current snapshots, 30-day history/mailbox and 24-hour events; bounded Mac cleanup on wake, enforce expiry before deletion. No TTL dependency.

### Keys and joining without a server

Use AES-256-GCM (CryptoKit/Node crypto), fresh random 96-bit nonce per encryption, 128-bit tag and HKDF-SHA256 with versioned purpose/context labels. AAD binds full path, protocol, epoch, revision/sequence and expiry. Server timestamps are ordering hints; encrypted context governs actions. Reject tampering, cross-path substitution and revision rollback.

Mac generates independent random 32-byte **`Kpair[P]`** per phone and **`Kspace[e]`** per Mac/epoch. HKDF derives claim/wrap/command/receipt/directional LAN keys from `Kpair`, content/event keys from `Kspace`, with `U/M/P/epoch` context as applicable. QR/link carries `U,M,I,Kpair`, protocol/expiry. Never log/capture secrets; demos use disposable credentials. Fresh v2 pairing replaces old bearers. LAN-only uses a random local device ID; Connect re-pairs/binds the anonymous UID to its LAN identity.

1. Mac opts into Connect, signs in anonymously, creates its owner/Mac documents and a ten-minute invite. Phone signs in anonymously after opting in, reads the exact invite ID and submits a claim encrypted under its QR pairing key, binding `P,U,M,I` and a fresh challenge.
2. The awake Mac validates the claim's AEAD and bindings and shows a named-device approval in the already-open pairing sheet. In one Firestore transaction it consumes the invite for exactly `P`, creates active membership and writes `Kspace` wrapped with this phone's derived wrap key. Rules never need to decrypt. No phone can grant itself membership; knowing `U` or merely being anonymously authenticated grants nothing.
3. Phone reads only its own membership/key wrap, decrypts the space key and then reads Mac snapshots. Simultaneous claims cannot both consume an invite. An expired/offline-Mac invitation waits/fails honestly; pairing does not require an always-on server. LAN-only pairing exchanges the same fresh pairing key through the Mac QR, without cloud identities.

Store pairing/space keys in iOS Keychain (`ThisDeviceOnly`), with a distinct cache key; on Mac use the native shell's Keychain bridge, not plaintext `phone.json`. Firebase session/refresh credentials live separately in platform auth storage/vault. Unpair wipes local cache/outbox/keys; offline server revocation remains pending. Mac revocation blocks cloud/LAN access, increments epoch and wraps fresh keys for remaining devices. Republish current snapshots; cached/decrypted history cannot be recalled. Surviving devices retain old keys; newly approved phones receive additional wraps for retained history epochs after the grant transaction. Reject revoked-device commands/stale epochs. Delete keys once their retained content expires.

**Mac auth continuity:** Node's default Auth persistence is `none` ([Firebase persistence](https://firebase.google.com/docs/auth/web/auth-state-persistence)). Proposed `src/phone/firebase-auth.ts` signs in anonymously once with the JS client SDK and saves its UID/refresh token through the Mac Keychain bridge. On restart/refresh, exchange that token using the [Auth refresh endpoint](https://firebase.google.com/docs/reference/rest/auth#section-refresh-token), persist any replacement token, and initialize the JS client `FirebaseServerApp` with `authIdToken`; await auth readiness before Firestore. This retains user-context rules, unlike Admin ([FirebaseServerApp](https://firebase.google.com/docs/web/ssr-apps)). Assumption requiring phase-3 proof: the pinned SDK supports this long-lived Node lifecycle; refresh swaps instances/listeners from saved cursors without dropping commands. Never silently create a replacement owner UID after vault loss. Later Apple sign-in links a device's existing anonymous UID; it does not automatically merge distinct devices or recover encryption keys. Mac-approved re-pairing handles reinstall/lost identity.

### Security rules contract (`firestore.rules`, proposed)

Default-deny every unmatched path; no blanket “authenticated users” grant. Define `owner(U)` as authenticated UID `U`; `mac(U,M)` additionally requires the active Mac document's immutable auth UID; `phone(U,M,P)` requires authenticated UID `P` and active matching membership. No custom claims, service account or Admin bypass.

| Scope | Allowed operations and invariants |
|---|---|
| User/Mac/device ACLs | User create only at own UID with immutable ownership. Only owner manages Mac registrations and device membership; v1 Mac auth UID must equal owner. Phone gets its own device doc and referenced Mac/user status, not other devices. Key wraps: only Mac writes; only owner or that active phone reads. New membership must reference an invite consumed for the same UID/Mac in the same transaction (`getAfter`). |
| Invites/claims | Mac creates its own bounded-expiry invite. Any authenticated claimant knowing `I` may **get** an open unexpired invite; no collection list. Owner may inspect consumed invites. Claim create only under caller UID on an open unexpired invite, with fixed field set/size/time and no updates. Claim read by its author or owner; claim list only owner. Owner alone consumes/revokes; consumed UID is immutable, must reference an existing claim, and cannot be changed to reopen. |
| Snapshots/history/previews/events | Mac alone publishes/deletes; Mac or active same-Mac phones read. Current epoch on writes, immutable batches, increasing checkpoint/snapshot revisions. |
| Mailbox | Active `P` creates immutable own commands: current epoch, `createdAt=request.time`, fixed fields/size, `request.time < expiresAt ≤ request.time + TTL` (live 60s/durable 30d). Only Mac/`P` read; Mac alone receipts/cleans. Mac validates decrypted method/args/target/session. |
| Usage | Only Mac writes bounded nonnegative aggregates under its own Mac suffix; only owner reads. Phones cannot set prices, roles or paid entitlements. |

Check membership on **every child path**. Scope queries to authorized Mac/mailbox, limit 100; no cross-user collection groups. Resume commands by `(createdAt, documentId)`, events by sequence. Rules are not filters; grant batches must respect `getAfter` access limits ([rules conditions](https://firebase.google.com/docs/firestore/security/rules-conditions)). Tests must deny unauthenticated/foreign UID, self-membership, forged sender, replayed invite, revoked phone, phone receipt/snapshot/usage writes, oversized payload and illegal query; allow the real anonymous grant transaction and mailbox lifecycle.

### Cost guard

**Workload/rate assumptions, not a quote:** one Mac/phone, ten loops, twenty 30-minute meetings/month; roughly 600 coalesced event documents/meeting (adapt batches, never drop decisions), 20 feedback commands/day, changed snapshots debounced, five-minute Mac idle heartbeat. Budget roughly **30k writes, 150k reads (including rules/reconnect allowance), 20k deletes, 0.1 GiB retained and 0.5 GiB outbound/user/month**. Using conservative assumed rates of $0.06/$0.18/$0.02 per 100k reads/writes/deletes, $0.18/GiB-month and $0.12/GiB transfer gives about **$0.23/user/month before free allowances**; reserve **$0.50**. Region must be chosen/repriced before rollout ([location pricing](https://cloud.google.com/firestore/pricing)).

For 1–10 developer users, target $0 on Spark while within the shared daily quotas, or under $5/month under these assumptions. Free allowances are project-wide, including 50k reads/day, 20k writes/day, 1 GiB storage and 10 GiB/month transfer ([quotas](https://firebase.google.com/docs/firestore/quotas)). Listen only to Home and the active session/mailbox; fetch detail/preview on demand, detach phone listeners in background, never sync mic meters, token deltas, full artifacts or audio through Firestore. Instrument actual operations; exceeding the modeled workload triggers investigation. Start on Spark for a quota ceiling; budget alerts on a later billed project are not a hard spend cap. Client counters cannot prevent hostile authenticated usage or support trustworthy paid metering; commercial billing needs a separately designed trusted component.

## 4. iOS architecture and offline behavior

Keep Swift 6/iOS 18+, `@MainActor @Observable AppModel`. Proposed files under `ios/Sources/InLoopiOS/`: `Domain/CompanionModels.swift`; `Transport/{CompanionTransport,LANTransport,FirebaseTransport,TransportRouter}.swift`; `Sync/{SyncEngine,OfflineStore,CommandOutbox}.swift`; `Security/{PairingCoordinator,KeyVault,EnvelopeCrypto}.swift`. Views consume typed state; share Codable contract fixtures for desktop models/events.

`CompanionTransport`: connect/capabilities, snapshot fetch, command/receipt, resumable event stream. Router prefers authenticated LAN, falls back to explicitly enabled Connect, otherwise cache. Cancel old listeners; uncertain submissions retry the **same command ID**. Track cloud connectivity, Mac freshness and delivery separately.

`OfflineStore` atomically saves encrypted Codable snapshots/cursors/outbox in protected, backup-excluded Application Support; plaintext is memory-only. Migrate/delete today's UserDefaults loop cache. States: local queued → cloud stored/waiting for Mac → applied/rejected receipt. Only feedback queues offline; live actions require timely current-session/lease validation and never deliberately queue offline. Unpair clears user-scoped cache/outbox/keys. SDK ciphertext cache is not the domain cache. Refresh on foreground; iOS suspension prevents guaranteed background delivery.

## 5. Mac publication and one message format

Proposed `src/phone/{protocol,dispatcher,snapshots,mailbox,crypto,firebase-sync,firebase-auth}.ts`: `CompanionCommand` includes ID, method/args, loop/session, expected revision/ask, controller generation and deadline; `CompanionEvent` adds boot/session identity and sequence to sanitized `UiEvent`; `CommandReceipt` reports outcome. LAN HTTP/SSE and Firestore frame/encrypt the same messages; both use `PhoneDispatcher` allowlist/validation before `InLoopService.call`.

Phase 2 replaces plaintext bearer auth with v2 QR-key challenge/HMAC and directional AEAD request/response/event bodies, replay rejection and paired-Mac identity verification. Retire v1 for production pairing; Bonjour is discovery, not identity.

Publish debounced projections on startup reconciliation, bookings, meeting completion and builder milestones. Add `phone:snapshot`, `phone:history`, `phone:preview`; `trace:runs` is not minutes. Add `booking:reschedule/cancel` in phase 5 with expected booking sequence, through ProjectStore. Replace general `phoneEvent` forwarding with a safe allowlist excluding mic levels, local URLs/diagnostics and full images. Publish current ask/plan/transcript checkpoint plus reduced static previews.

CLI bridge/native window must attach to **one service/channel**. New `ProjectStore.applyPhoneFeedback(commandId, …)` journals identity before effects, uses deterministic feedback/task IDs, reconciles partial writes/commit after crashes, then receipts and schedules work. Receipts alone do not ensure exactly-once effects. LAN/cloud share a dedup ledger with tombstones beyond command retention. Preserve `leaveNote` behavior (build when free), confirmation hashes and builder pause/guards.

## 6. Taking a meeting

Today's phone allowlist omits `meeting:start`; it follows Mac-started meetings. Phase 4 adds start/attach/state explicitly. Mac grants one controller lease/generation across Mac/phone; others follow read-only, with explicit handoff. Validate active session, ask/plan revision, generation and deadline; reject absent-channel actions instead of optional-chaining success.

V1 is a foreground **text** meeting with static stage previews, replies, decisions, agenda, confirmation/rating and normal close/build. Dismiss does not leave. Reattach after brief disconnect; expired lease removes steering authority. Service death ends the session, matching desktop recovery; never replay old starts/leave. Subscription display uses Claude plan usage, not dollars (`owner-notes.md`, IPC `usage`).

Later: on-device recognition sends editable final text as `meeting:say`; unsupported languages use typing. Phone TTS speaks full replies once per utterance ID, with exclusive audio ownership so Mac is silent. Streamed Mac audio needs a separate authenticated encrypted transport and latency/echo/interruption tests; never Firestore audio or phone model credentials.

## 7. Ranked risks and owner decisions

1. **P0: identity/key loss.** Anonymous reinstall/vault loss strands access; QR leaks compromise pairing. Default: Mac recovery authority, expiring invitations, device approval/rotation. Owner: accept Mac-only recovery until Apple sign-in and encrypted recovery design?
2. **P0: duplicate effects/split control.** Gate Connect/meetings on journal crash tests, shared service and controller tests. UID-preserving Node token refresh/restart is also a phase-3 blocker.
3. **P1: sleeping devices.** Cached readiness is stale; Firebase/APNs cannot wake a powered-off Mac. Default: visible sync age, queued feedback, foreground text meetings. Owner: confirm one authoritative Mac.
4. **P1: history/privacy.** Dedicated minutes IPC is new; minutes are roadmap scope. Project recorded facts, label missing minutes, never silently add summary model calls. Owner: confirm 30-day retention and loop exclusions.
5. **P1: cost/abuse.** Rules are not billing enforcement. Default: bounded dev Spark project/no media relay. Owner selects region/project; paid Connect policy/trusted metering comes later, separate from Claude usage.
6. **P2: Apple/voice.** Owner later supplies signing/TestFlight, Apple capability and APNs key. Push also needs a trusted sender, not an APNs key in iOS. Device audio quality gates release.

## 8. Validation and design loop

Every phase PR attaches targeted results, changed-state simulator screenshots and a 30–60-second demo showing success plus failure/recovery. Run `npm run check` bare (exit 0), unsigned simulator `xcodebuild`, applicable new Swift unit/UI test targets and repository CI/review gates; no implied public release.

Swift tests: decoding, migration, outbox/routing/reducer and crypto fixtures. TypeScript: safe projection/allowlists, crash-boundary dedup/shared service. Phase 3: emulator rule/query denial matrix, two-user isolation, pairing races, tamper/path substitution, revocation and UID-preserving refresh/restart. Phase 4: lease/stale-answer/reconnect tests. Share Swift/Node crypto vectors. Default to demo/fakes; real meetings use disposable projects and record plan usage.

Design passes: **structure** (four destinations, controls hidden/replaced); **states** (loading/empty, stale cache, Mac off, queued/rejected note, expired ask, recovery); **native polish** (small/large simulator, keyboard, light/dark, large type, VoiceOver, contrast, Reduce Motion). Capture → inspect → fix → recapture affected states; final video captions/receipts must match actual outcomes.
