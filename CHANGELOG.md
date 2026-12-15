# zaileys

## 4.24.0

### Minor Changes

- **security:** upgrade Baileys from `7.1.1` to `7.2.3` (pinned exactly), fixing the critical advisory GHSA-gr39-hf76-ppfv.
- add `client.calls()`: voice and video calls (answer, place, group calls, call links) through the optional `baileys-voip` + `node-datachannel` peers. Missing peers throw `ZaileysDomainError('FEATURE_UNAVAILABLE')` with the install command. The manager is destroyed on disconnect/reconnect. Exported types `VoipCallManager`, `VoipModule`.
- add WhatsApp Business agents and chat assignment: `business.agents()`, `chatAssignment(jid)`, `assignedChats(agent)`, `assignChat(jid, agent)`, `unassignChat(jid)`; events `agent-update` and `chat-assignment` (`agentId: null` when unassigned).
- add group history: `group.create(subject, participants, { shareHistory: 'admins' | 'all' })` (old two-argument call unchanged), `group.shareHistoryMode(groupId, who)`, `group.shareHistory(groupId, receivers, messages, opts?)`, `group.importHistory(bundle)`. `baileys.autoImportGroupHistory` passes through.
- add `group-number-change` event (Baileys `group-participants.update` with action `modify`).
- media downloads use `baileys.fetchAgent` when set.
- new error code `FEATURE_UNAVAILABLE`.

### Automatic fixes from Baileys 7.2.0–7.2.3

- resumable phone-code pairing, custom browser names with pairing codes, albums in groups, legacy buttons/lists on Android, product create/update/delete timeouts, catalogs, retries (479, `maxMsgRetryCount`), messages delivered when own devices can't be encrypted for, channel react/reply/link preview, status reactions, About via MEX, disappearing timers, LID handling. `music-metadata` dropped.
- not exposed: Restricted-chat placeholders (stub messages) are only visible on raw `client.socket.ev`.

## 4.23.1

### Patch Changes

- README on npm now lists the v4.23 changes under "What's new". No code changes.

## 4.23.0

### Minor Changes

- upgrade Baileys from `7.0.0-rc14` to stable `7.1.1`. Fewer needless disconnects: an error in one incoming stanza no longer closes the socket, a failed WebSocket upgrade aborts cleanly instead of hanging, a media download that drops mid-stream fails that download only, and the version-fetch 404 behind the 405 reconnect loop is fixed. Newsletter (channel) images and voice notes no longer arrive gray or fail with error 479. Includes the 7.0.2 security fixes (Noise certificate check, media URL/MAC checks, link-preview SSRF).
- albums use Baileys' new `association: { type: 'MEDIA_ALBUM' }` instead of the deprecated `albumParentKey`; same result on the wire.
- remove the `a.whatsapp.net` media-host workaround, now fixed in Baileys (#2900).

### Check before upgrading

- a retry receipt only re-sends messages we sent: `getMessage` now returns nothing unless both the requested key and the stored message have `fromMe: true`. A custom message store must keep `key.fromMe` on saved messages.
- media downloads are stricter: a bad MAC, a `directPath` without a leading `/` or a non-`whatsapp.net` URL now throws instead of returning corrupt bytes.
- raw `client.socket.query()` throws a Boom 408 on timeout instead of resolving `undefined`.
- env vars `WHATSAPP_RUST_BRIDGE_*` are renamed to `BAILEYS_CORE_*` by Baileys; mock WhatsApp servers need a `noiseCertificateRoot`.

## 4.22.0

### Minor Changes

- 9bc6a08: long reconnect outages escalate instead of hammering WhatsApp. After 10 failed retries in a row the client retries every 5, 15, then 30 min (was every 60 s) and emits `reconnect-stalled` once; set `reconnect.stallThreshold: Infinity` for the old pace. `disconnect`/`reconnecting` carry `detail` (raw status, error code such as `ENOTFOUND`, category) so `unknown` is no longer a dead end. Host-side network errors trigger a DNS check before the next login (`reconnecting.networkDown`, option `reconnect.networkCheck`).

### Behaviour change (can affect a working bot)

- A `logged-out` that ends a stalled outage keeps the credentials, emits `logout-suspected` and stops instead of erasing the login; a second logout erases as before. Opt out with `session.keepCredsOnStalledLogout: false`.

## 4.21.0

### Minor Changes

- 2b0badc: add sound stickers: `sticker(src, { sound: true })` plays the source video's own audio when tapped, and `sound: <file>` gives any sticker a custom sound (Opus, up to 6 s); WhatsApp Web only

## 4.20.1

### Patch Changes

- carry the chat's disappearing timer on every outgoing message, including stickers and raw `client.socket.sendMessage()` / `relayMessage()` sends, so WhatsApp no longer shows "This message won't disappear – sender may be using an older version of WhatsApp" in chats with disappearing messages on
- learn a chat's timer from chat and group setting changes, the history sync and `setDisappearing()`, not only from incoming messages, and keep it under both the phone-number and LID address of the chat
- keep learned chat timers across restarts in stores that support session values (`setSessionValue`/`getSessionValue`), so the first message after a restart already carries the timer

## 4.20.0

### Check before upgrading

- command flood protection is on by default: one sender may run 20 commands per minute across every chat, and further commands emit `command-blocked` with the new reason `'flood'`; pass `commandFlood: false` for the old unlimited behaviour, and add a `'flood'` case to any exhaustive `switch (reason)`
- `store.clear()` now also removes `ctx.session` values

### Minor Changes

- add `ctx.ask()` and `client.waitForMessage()` for multi-step conversations: ask a question and await the same user's next message, with a `timeout` (default 60 s), a `filter` and an optional `timeoutMessage`; an answer is never run as a command, and an unanswered question ends the command quietly
- add `ctx.session` and `client.session(jid)` for small persistent per-user values (JSON, up to 64 KB, optional `ttl`), stored by every built-in message store in its own table or keys; new `ZaileysStoreError` codes `STORE_VALUE_TOO_LARGE` and `STORE_INVALID_INPUT`
- add `commandFlood: { maxCommands, windowMs, notice }` to tune the per-sender command budget, with `notice` replied at most once per window
- add an experimental, opt-in `watchdog` that reconnects a WhatsApp Web session which stops receiving while its socket stays open; off by default, credentials never touched

### Patch Changes

- build the message context once and copy it for the `text` event, cutting about 12% of inbound CPU time
- skip the jid decode round trip for jids that are already normalised
- evict from one long-lived iterator so a full `MemoryMessageStore` saves in constant time

## 4.19.0

### Check before upgrading

- `client.broadcast()` sends one message per second by default, evenly spaced, instead of five per second with the first five at once; pass `rateLimitPerSec: 5` for the old pace
- `MemoryMessageStore` (the default store) keeps the latest 10,000 messages; pass `new MemoryMessageStore({ maxMessages: Infinity })` to keep everything
- an invalid `reconnect` option (a negative, `NaN` or `Infinity` delay, or a `jitterFactor` outside 0 to 1) now throws `ZaileysConnectionError` `INVALID_OPTIONS` when the client is created

### Minor Changes

- throw `ZaileysConnectionError` with stable codes (`INVALID_OPTIONS`, `CREDS_READ_FAILED`, `CONNECT_ABORTED`, `CONNECTION_CLOSED`, `SESSION_PROTECTED`, `STORE_NOT_REOPENABLE`, `PAIRING_FAILED`, `INVALID_STATE`) from the connection lifecycle; messages are unchanged and store failures still surface as `ZaileysStoreError`
- add `group.cachedMetadata()` and `group.invalidateMetadata()`; group sends and the inbound pipeline reuse a five-minute metadata cache refreshed by group events
- add `cloud.requestTimeoutMs` (default 30 s) so a hung Graph API request can no longer block sends
- add `maxMessages` to `MemoryMessageStore`

### Patch Changes

- overlapping `disconnect()` calls share one teardown instead of crashing the process
- a plugin event method that rejects is logged instead of becoming an unhandled rejection
- `disconnect()` during the credential read no longer leaves a logged-in socket behind
- a close that will not reconnect stops the scheduler, presence timers, sweeper and plugin watcher, and `disconnect()` still closes the stores
- plugins no longer load twice when the loader stops during start
- command cooldowns are kept per client and for their full length, past one hour
- scheduled messages stay pending through a connection outage instead of being dropped
- `isTagMe` is true when an unresolved mention carries the bot's LID
- received media whose url points at the `a.whatsapp.net` placeholder host downloads again
- the message-retry and device caches survive reconnects and are bounded
- reconnect at once on the first `restart-required` close after linking
- cap reconnect and presence delays at the Node timer limit
- Cloud media downloads are bounded by time and size across the whole body
- stop waiting for the WhatsApp version lookup after 3 seconds
- load `jimp` on first use, cutting about 90 ms from startup
- write sticker EXIF with a built-in WebP writer instead of `node-webpmux`
- send media warnings through the client logger instead of `console.warn`
- drop the unused `async-mutex`, `nanospinner` and `valibot` dependencies, and patch vulnerable `sharp` and `music-metadata`

## 4.18.0

### Minor Changes

- report delivery receipts on a linked device: `message-status` now fires on both providers with `sent`, `delivered`, `read`, and `failed`, decoded from Baileys acks. Receipts for messages the bot did not send are ignored, and `PENDING` is not reported. `conversationId` and `error` stay Cloud-only

## 4.17.0

### Minor Changes

- render html cards without the download prompt by default: `htmlApp()` follows each card with an identical edit (`bypassDownload`, on by default); the card reloads whenever the recipient opens the keyboard, so pass `bypassDownload: false` for pages that keep state

## 4.16.0

### Breaking changes to the experimental htmlApp

- `htmlApp()` is now an inline card for WhatsApp Android with no network, links, storage, or scrolling, based on on-device measurements
- removed `buildHtmlAppContent`, `HtmlAppDevice`, the `AIRichPart` re-export, and the `htmlApp()` options `text`, `footer`, `fallbackUrl`, `fallbackButtonText`, `trustedSources`, and `bypassDownload`
- a non-Android `device` sends `fallback` as plain text, or throws `INVALID_RECIPIENT` without it
- the follow-up edit that skipped the Download prompt is gone because it reloaded the card whenever the keyboard opened

### Minor Changes

- add `htmlApp()` options `title`, `height`, `device`, `fallback`, and `maxBytes` (default 256 KB)
- add `html`, `htmlJson`, `escapeHtml`, `rawHtml`, and `SafeHtml` to escape values placed in html cards

### Patch Changes

- name htmlApp in the error for rich content on the cloud provider

## 4.15.1

### Patch Changes

- drop -vsync from animated stickers so ffmpeg 7+ accepts the arguments

## 4.15.0

### Minor Changes

- add tablePrefix so several sessions can share one sql database
- expose media loading and processing limits and always protect the auth directory
- flag quoted context rebuilt from unauthenticated contextInfo
- quarantine credentials before any erase so a wipe stays recoverable
- add htmlApp content with android inline HTML and webview fallback

### Patch Changes

- parse the full chat jid when pruning convex messages
- reopen stores closed by disconnect so connect can run again
- add weighted backpressure for messages waiting on lid resolution
- bound the ffmpeg job queue and hand slots over without overshooting
- repair non-executable bundled ffmpeg binaries and resolve ffprobe consistently
- clamp long timers, stop endless retries, and fix redis range direction
- bound every remote-keyed cache and cancel presence timers on disconnect
- validate sessionId so it cannot escape the auth directory
- require signed webhooks, pin the media host, and redact secrets from logs
- deny media reads inside the auth directory and block private-network fetches
- time out and kill ffmpeg children, bound concurrency, validate ffprobe input
- reject decompression bombs and cap bytes read from urls and files
- bound mention fan-out with a cap, batching and an LRU
- remove quadratic text scans reachable from one inbound message
- drop self-only protocol messages spoofed by a remote sender
- compare identities within their namespace so ban lists cannot be bypassed
- refuse to re-pair or de-register a stored session
- stop handing baileys a clear() that erases credentials
- scope clear() to store keys so it cannot delete the session
- load credentials before the socket exists
- only an explicit logout may erase stored credentials

## 4.14.1

### Patch Changes

- dispatch commands sent as a media caption

## 4.14.0

### Minor Changes

- add ctx.send and group context members by kind

## 4.13.0

### Minor Changes

- inherit the chat disappearing timer on every send

## 4.12.0

### Major Changes

- rename the command handler to message

## 4.11.2

### Patch Changes

- inherit the chat disappearing timer when replying

## 4.11.1

### Patch Changes

- load plugins that declare handlers without a setup function

## 4.11.0

### Minor Changes

- expose the client on the command context and pass plugin context to handlers

## 4.10.0

### Minor Changes

- declare commands and event handlers on the plugin itself

## 4.9.0

### Minor Changes

- add object command specs with metadata, guards, and lifecycle events

## 4.8.9

## 4.8.8

### Minor Changes

- expand the message payload and fix silently dropped context
- resolve whatsapp usernames via the mex graphql lookup
- send personal status via audience()
- add bulk lid/pn mapping lookups
- add fetchHistory to request older messages
- add call privacy setting
- expose senderUsername on the message context
- expose caller details from the raw call stanza

## 4.8.7

### Patch Changes

- d127443: Group status now supports media. `client.send(groupJid).groupStatus({ image, caption })` posts a photo, video, or voice note, and `groupStatus(ctx)` reposts an existing media message. Verified live — image and video both receive delivery receipts.

  Media inside a `groupStatusMessageV2` envelope was previously dropped by the server with no error: baileys derives the stanza's `mediatype` attribute from the raw message (`getMediaType`, which does not unwrap the envelope) _before_ it calls `patchMessageBeforeSending`, so a nested media status ships without the attribute and never reaches anyone. zaileys now relays the media at the top level so the attribute is set, then wraps it into the envelope inside the patch hook. A user-supplied `patchMessageBeforeSending` still runs, composed after the wrap.

  Media is always re-uploaded — a status cannot reuse another message's media pointers, so only the text repost path is cheap.

## 4.8.6

### Patch Changes

- dd9edb4: Upgrade baileys to 7.0.0-rc14 (pulls patched `ws` 8.21.0, newer WhatsApp Web version, and a profile-picture tc-token fix), bump `jimp` to `^1.6.1` to satisfy the new peer range, update `valibot` to `^1.4.2`, and pin `protobufjs` to `^7.6.5` via a pnpm override.
- b3a552f: Add group status support. `client.send(groupJid).groupStatus(text, { backgroundColor, font })` posts a group status, and `groupStatus(message)` reposts an existing text message as one. Groups only: a non-`@g.us` recipient rejects with `INVALID_RECIPIENT`.

  Verified against a live WhatsApp session: plain text, hex background, raw ARGB-integer background, a named font, reposting a text message, and overriding its text all render in an ordinary `@g.us` group, and a non-group recipient is rejected. `backgroundColor` accepts both a hex string and a raw ARGB integer — baileys' own `assertColor` silently returns `undefined` for numeric input, so zaileys parses colours itself. One caveat: `.mentions()` attaches `mentionedJid` but WhatsApp does not render a visible mention on a group status.

  **Text only.** Reposting an image, video, or voice note rejects with `INVALID_OPTIONS`. Eight variants were relayed against a live session and none rendered, while that same session posted a media `status@broadcast` that did render — so the limitation is the group-status envelope, not the media pipeline, and text in the same envelope works. A status that silently vanishes is worse than a clear error, so it is blocked.

  Two pre-existing bugs are fixed alongside it.

  **Behaviour change — inbound group statuses now fire events.** `groupStatusMessage` and `groupStatusMessageV2` were missing from the decoder's wrapper list, so every inbound group status was silently dropped: no `message`, no `text`, no `image`. They now decode to their inner content, so `chatType` reflects what the status contains rather than the envelope. Handlers that route commands off `message`/`text` will start seeing group status posts. Use the new `ctx.isGroupStatus` flag to skip them:

  ```typescript
  client.on('message', (ctx) => {
    if (ctx.isGroupStatus) return;
  });
  ```

  `ctx.isGroupStatus` is distinct from the existing `ctx.isGroupStatusMention`, which means someone mentioned this group in _their_ status. This decode path is covered by unit fixtures; it has not been exercised against a real WhatsApp-generated group status, because the WhatsApp client used for testing offers no way to post one.

  **Relay path now applies message modifiers.** `.mentions()`, `.mentionAll()`, and `.disappearing()` were silently dropped for every relay-based content type — `buttons`, `list`, `carousel`, `template`, `groupInvite`, and AIRich. They are now applied to the message, and relayed messages carry a `messageSecret` for parity with the normal send path.

- f10106d: Add customizable sticker pack and author metadata via `ClientOptions.sticker` and per-message `.sticker(src, { pack, author })`, plus improved quoted-message context resolution in direct chats.

## 4.8.5

### Patch Changes

- 23d3f6a: Fix the docs site search: the Pagefind index was never generated, so the search box failed with "Failed to load search index. TypeError: Importing a module script failed." The docs build now indexes the static export into `_pagefind/` after `next build`.

## 4.8.4

### Patch Changes

- bd6be18: Auto-reject incoming calls. New `autoRejectCall` client option (`true`, or `{ enabled, allow, onReject }`) hangs up incoming WhatsApp calls automatically — with an allow-list (jid/digits array or predicate) and an `onReject` hook to notify the caller. The underlying `client.rejectCall(call)` / `client.rejectCall(callId, from)` method is exposed for manual control from a `call-incoming` handler. Off by default; unofficial provider only (the Cloud API has no calls — it throws `UNSUPPORTED_ON_CLOUD`).

## 4.8.3

### Patch Changes

- Cloud provider: parse the inbound reply `context` so `msg.replied()` resolves the quoted message on the official Cloud API (text, media, and interactive replies), matching baileys behavior.

## 4.8.2

### Patch Changes

- Rewrite the Agent Skill suite to be provider-aware — the bundled AI skills now teach the official Meta Cloud API provider (`provider: 'cloud'`, `wa.webhook()`, `sendTemplate`, `wa.cloud.*`, cloud events, the 24-hour window, and cloud error codes) alongside the unofficial WhatsApp Web provider, including a new cloud reference, cloud recipes, anti-patterns, and troubleshooting.

## 4.8.1

### Patch Changes

- Document the official Meta WhatsApp Cloud API provider in the README — Zaileys now runs on two providers (unofficial WhatsApp Web + official Cloud API) behind one API.

## 4.8.0

### Minor Changes

- 9541add: Official Meta WhatsApp Cloud API provider. `new Client({ provider: 'cloud', cloud: { accessToken, phoneNumberId, verifyToken, appSecret } })` keeps the full zaileys DX on the sanctioned API: `send().text/media/buttons/list/location/contact`, `reply`, `react`, `forward`, plus cloud-only `sendTemplate()`, `markRead(id, { typing })`, and a `message-status` event. Inbound arrives through `wa.webhook()` — a framework-agnostic `(Request) => Response` handler with GET verification and HMAC signature checks — and flows through the same event pipeline (`text`, `image`, `reaction`, `button-click`, `list-select`, ...). Web-only surfaces (`group`, `newsletter`, `community`, `privacy`, `presence`, `edit`, `delete`, `pin`) throw a typed `ZaileysProviderError('UNSUPPORTED_ON_CLOUD')`. The baileys provider stays the default and is completely unchanged. Batch 2 adds the cloud-only management namespace `wa.cloud.*`: template CRUD with a `template-status` event, business profile get/update, WhatsApp Flows (send + `flow-response` event + list), catalog commerce (product/product-list sends + inbound `order` event), address requests, blocklist, QR code links, conversation/messaging analytics, and phone-number registration management.

## 4.7.2

### Patch Changes

- 61bb53c: Remove `pg`/`redis` type imports from published typings — consumers without the optional peer deps no longer fail typecheck (TS2307). Declarations are now emitted by TypeScript 7 directly instead of bundled, and the packaging guard fails the build if any optional peer ever leaks into `dist` typings again.
- 2285bd7: Stop wiping a valid session on a spurious 401 (issue #54). WhatsApp sometimes emits a `logged-out` close right after a successful connect; the client now reconnects to confirm before clearing credentials. A genuine logout (the retry never re-opens) is still cleared, so no orphaned sessions are left behind.

## 4.7.1

### Patch Changes

- markRead Long timestamp NaN and empty lastMessages guard

## 4.7.0

### Minor Changes

- add downloadMedia(key) for store-backed media downloads
- re-export baileys message types from zaileys

## 4.6.2

### Patch Changes

- remove Lottie/WAS sticker conversion

## 4.6.1

### Patch Changes

- lossless single-pass webp for lottie stickers (crisper + faster)

## 4.6.0

### Minor Changes

- convert Lottie/WAS premium stickers to animated WebP

## 4.5.1

### Patch Changes

- detect premium/lottie stickers wrapped in lottieStickerMessage

## 4.5.0

### Minor Changes

- enable autoDelete by default with 1-month retention
- wire plugin loader into lifecycle
- recursive loader with fs.watch hot-reload
- registry with disposer-tracked load and unload
- add unuse to remove command middleware
- plugin types and definePlugin helper
- wire autoDelete sweeper into lifecycle
- add unregister to command registry
- autodelete sweeper + generic prune fallback
- convex adapter deleteMessage + pruneMessages
- redis adapter deleteMessage + pruneMessages
- postgres adapter deleteMessage + pruneMessages
- sqlite adapter deleteMessage + pruneMessages
- memory adapter deleteMessage + pruneMessages
- add pruneMessages/deleteMessage contract + types

### Patch Changes

- convert autoDelete cutoff to epoch seconds to match stored timestamps
- keep plugin loader alive across reconnects
- serialize hot-reload flush and tidy disposer rollback
- exclude msg-data keys from pruneMessages scan, drop redundant non-null assertion
- guard redundant DISTINCT fetch + wrap pruneMessages in ZaileysStoreError
- push the version tag explicitly (lightweight tags skip --follow-tags)

## 4.4.0

### Minor Changes

- re-export baileys jid helpers + client.lidToPn/pnToLid (LID<->PN resolve)
- expose public helpers — jid (normalize/isLid/isPn/jidToPhone/phoneToJid), id hashers, extractLinks, loadMedia, senderDeviceOf, epochSecondsToMs
- business module — profile/catalog/collections/orderDetails/product CRUD
- newsletter (react/subscribers/messages/adminCount/changeOwner/demote) + community (metadata/list/settings/approval) gaps
- group join-requests/list/inviteInfo/approval + contact module (check/save/remove)
- chat module — archive/pin/mute/markRead/star/delete/clear via chatModify
- profile module — setName/setStatus/setPicture/removePicture/getPicture/getStatus
- send product, requestPhoneNumber, sharePhoneNumber, limitSharing; client.setDisappearing
- videoNote (ptv) send + client.pin/unpin message
- groupInvite default expiry (~3d, unix seconds) and optional jpeg thumbnail
- send event and groupInvite messages
- decode group-invite, product, order, payment, and link-preview as media

### Patch Changes

- relay groupInvite as raw proto to skip pfp fetch (avoids item-not-found)
- floor event start/end to whole seconds (avoid fractional int64 timestamp)
- resolve LID-only sender/room/receiver to PN, not just mentions
- album counts are null when absent instead of a fabricated 0
- decode album messages as chatType album instead of empty text

## 4.3.0

### Minor Changes

- Add umbrella `message` event that fires for any inbound message type.
- Add `staticId` (stable hash of roomId+senderId) and make `uniqueId` a 16-char uppercase hex.
- Resolve `@lid` mentions to PN via the lid mapping, normalize device suffixes, and rewrite inline @numbers in text to match.
- Derive message flags from content: `isEdited`, `isDeleted`, `isPinned`, `isUnPinned`, `isBot`, `isStatusMention`, `isGroupStatusMention`, `isStory`, `isHideTags`.

### Patch Changes

- Fix quoted/`replied()` context: carry media, resolve sender LID→PN, inherit the parent chat room, and parse timestamps from number/string/Long.
- Fix `senderDevice` always reporting `android` (the device suffix was stripped before decoding).
- Bound LID mention resolution with a 3s timeout so a hung resolver never drops the message.

## 4.0.0

### Major Changes

**Zaileys v4.0.0 is a complete, breaking rewrite.** The public API was redesigned from the
ground up; v3.x code will not run unchanged. See [MIGRATION.md](./MIGRATION.md) for a
side-by-side upgrade guide.

#### Breaking

- Clean break from the v3.x API — no compatibility shim. `session` → `sessionId`,
  `prefix` → `commandPrefix`, raw `wa.on('messages', ...)` → typed per-event handlers,
  object-spread `send()` → chainable builder, file-based plugins → command framework.
- `phoneNumber` is now a `string` (was a number).
- Removed `showLogs` / `fancyLogs` / `showSpinner` (use the structural `logger` option),
  the bundled-FFmpeg `disableFFmpeg` flag, `definePlugins` / `pluginsDir` / `pluginsHmr`,
  `wa.inject` context injection, and the `citation` authorization helper.

#### Added

- **Baileys `7.0.0-rc13`** (from `7.0.0-rc.9`) — patches **CVE-2026-48063 /
  GHSA-qvv5-jq5g-4cgg** message-spoofing via `protocolMessage.type`. See
  [SECURITY.md](./SECURITY.md).
- **Typed event handlers** — `client.on('text' | 'image' | 'video' | 'audio' | 'document'
| 'sticker' | 'reaction' | 'edit' | 'delete' | 'poll-vote' | 'button-click' |
'list-select' | 'mention' | 'mention-all' | 'group-update' | 'group-join' |
'group-leave' | 'member-tag' | 'call-incoming' | 'call-ended' | 'history-sync' |
'limited' | 'presence' | 'newsletter', ...)` plus connection events (`connect`,
  `disconnect`, `qr`, `pairing-code`, `reconnecting`, `error`), each with a fully typed
  payload.
- **Chainable builder** — `client.send(jid).text().reply().mentions().mentionAll()
.image().video().audio().document().sticker().album().buttons().list().poll()
.location().contact()`; awaiting returns the sent `WAMessageKey`. Mutations:
  `client.edit(key)`, `client.delete(key, { forEveryone })`, `client.react(key, emoji)`,
  `client.forward(key, to)`.
- **Auto-connect lifecycle** — `new Client()` connects automatically (no `await
connect()`); auto-reconnect with backoff; QR or pairing-code selection from config.
- **Interactive messages** — native `buttons()` (`reply` / `url` / `copy` / `call` /
  `reminder` / `cancel-reminder` / `location` / `address`), `carousel()`, and `list()`
  (rendered via the modern nativeFlow `single_select` so they show on personal accounts),
  with optional `bottomSheet` / `limitedTimeOffer` params. Taps round-trip through the
  `button-click` / `list-select` events.
- **Rich (AIRich) responses** — `client.send(jid).text(markdown, { rich: true })` renders a
  Meta-AI-style rich card from plain markdown: syntax-highlighted code, tables, images,
  inline hyperlinks/citations/LaTeX, and `:::` directives (`product`, `suggest`, `reels`,
  `post`, `tip`, `video`). EXPERIMENTAL — reverse-engineered format.
- **Pluggable storage** — independent `AuthStore` and `MessageStore` interfaces with
  `file` (default), `memory`, `sqlite`, `redis`, `postgres`, and `convex` adapters. Auth and
  message backends can differ.
- **Message-context actions everywhere** — every inbound context exposes `msg.reply(content,
{ rich? })` (quotes the message) and `msg.react(emoji)`, not just command contexts.
- **Command framework** — `client.command(name, handler)`, `client.use(middleware)`,
  configurable `commandPrefix`, argument parsing, and a typed context (`ctx.args`,
  `ctx.reply`, `ctx.react`, `ctx.edit`).
- **Automation utilities** — `client.broadcast(jids, builder, { rateLimitPerSec })` with
  built-in rate limiting and `client.scheduleAt(date, builder)` with store-persisted jobs.
- **Domain modules** — `client.group.*`, `client.privacy.*`, `client.newsletter.*`,
  `client.community.*`, `client.presence.*`.
- New Baileys rc10–rc13 surface: album messages, `mentionAll`, member tags,
  `history-sync` status, 463 reach-out timelock (`on('limited')`), v2 newsletter
  endpoints, username-addressed messages, companion-registration QR format.
- **Dual ESM/CJS** packaging — both `import` and `require` entry points plus `.d.ts` and
  `.d.cts` types. Verified to load on **Node `>=20`, Bun, Deno, and Termux**; all node
  builtins use the `node:` protocol for strict-runtime compatibility.
- Built and type-checked with **TypeScript 7 native** (`tsgo`).

## 3.3.0

### Minor Changes

- af105e0: update sharp and ffmpeg

### Patch Changes

- Updated dependencies [af105e0]
  - @zaileys/media-process@2.5.0

## 3.2.0

### Minor Changes

- chore: fix npm install footprint and git ignores

### Patch Changes

- Updated dependencies
  - @zaileys/media-process@2.4.0

## 3.1.2

### Patch Changes

- chore: fix npm install footprint and git ignores
- Updated dependencies
  - @zaileys/media-process@2.3.1

## 3.1.1

### Patch Changes

- remove unused file for npm

## 3.1.0

### Minor Changes

- 62a34dc: optimize for linux & android

### Patch Changes

- Updated dependencies [62a34dc]
  - @zaileys/media-process@2.3.0
