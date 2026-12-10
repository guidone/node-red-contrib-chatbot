# ADR-0006: Telegram Updates Through a Single Dispatcher

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision-maker(s):** REDBot maintainers
- **Sponsor:** _[TBD: sponsor]_
- **Related:** [ADR-0001 – ChatExpress Middleware Engine for Platform Integrations](../ADR-0001/README.md)

## Context

The Telegram platform is built on `node-telegram-bot-api`. Up to 1.x the library
exposed a `TelegramBot` class that was also an `EventEmitter`: in polling mode it
emitted one event per update type (`message`, `callback_query`, ...) with the raw
payload as argument. That shape fitted
[ADR-0001 – ChatExpress Middleware Engine for Platform Integrations](../ADR-0001/README.md)
exactly: ChatExpress listens to `connector.on(inboundMessageEvent, ...)` and mounts
every entry of the platform `events` table with `connector.on(eventName, ...)`.

Webhook mode never used the library: the `/redbot/telegram` route receives the raw
update and routes it with its own `if/else` on the update type. So the platform had
**two routing tables** for the same updates — the `events` table for polling and
the route for webhooks — that had to be kept in sync by hand (a test existed only
to check that both produced the same inbound message for reactions).

Version 2.0 of the library is a from-scratch rewrite with no compatibility layer:

* the client is a generated `Api` class, one method per Bot API method, each taking
  a single params object;
* dispatch is a koa-style middleware router (`bot.on('message', ctx => ...)`) over
  a per-update `Context` — no longer an `EventEmitter`, and the handler gets a
  `Context`, not the raw payload;
* polling is an async generator, `longPoll(api, options, signal)`, stopped with an
  `AbortSignal`. On abort it confirms the updates already handled, so they are not
  delivered again on the next start, and it retries `409 Conflict` instead of
  dying.

Wiring a v2 `Bot` into ChatExpress as before would hand every inbound handler a
`Context` where it expects a Telegram message.

## Decision

Use the library only as a **client and an update source**, and route every update
— webhook or polling — through **one dispatcher owned by RedBot**.

```
Telegram ──► POST /redbot/telegram ──┐
                                     ├──► dispatchUpdate(update) ──► receive() / callbackQuery() / ...
Telegram ◄── getUpdates ◄── longPoll ┘
                              (AbortController, owned by onStart/onStop)
```

* **The connector is an `Api` instance** (`options.connector`). It has no `.on`, so
  ChatExpress mounts no events; the platform defines neither `events` nor
  `inboundMessageEvent`. Outbound middlewares and nodes (e.g. Telegram Menu) call
  `connector.<method>({ ... })` with Bot API parameter names.
* **`dispatchUpdate(update)`** holds the only routing table. The webhook route calls
  it with the request body; the polling loop calls it for every update yielded by
  `longPoll`.
* **`onStart` (polling)** deletes any webhook (getUpdates fails while one is set),
  then starts the loop in the background with its own `AbortController`
  (`options.pollingLoop`). Transient errors are reported with `chatServer.warn`
  and the loop resumes; a fatal error (e.g. `401` for a revoked token) ends the
  loop and is reported with `chatServer.error`.
* **`onStop` (polling)** aborts the loop and **awaits** it, so the handled updates
  are confirmed to Telegram before the next `onStart` — on a Node-RED redeploy two
  pollers never overlap.
* **Files** go through `toInputFile()`: a `Buffer` becomes an `InputFile` with
  filename and content type (v2 neither detects a `Buffer` — it would JSON-serialize
  it — nor sniffs its type); a string is passed through as a `file_id` or URL.
* **Inline-button state** (`lastInlineButtons`) lives in the platform options, not
  on the client.

| Concern | File |
| --- | --- |
| Dispatcher, polling loop, outbound calls | [`lib/platforms/telegram.js`](../../../../lib/platforms/telegram.js) |
| Telegram Menu node (`setMyCommands`) | [`nodes/chatbot-telegram-menu.js`](../../../../nodes/chatbot-telegram-menu.js) |
| Tests | [`__tests__/telegram-platform.js`](../../../../__tests__/telegram-platform.js), [`__tests__/telegram-reactions.js`](../../../../__tests__/telegram-reactions.js) |

## Rationale

Using v2 only as an `Api` client and a `longPoll` update source keeps the
stable, generated parts of the library and avoids coupling ChatExpress handlers
to v2 `Context` objects. One RedBot-owned `dispatchUpdate()` removes the
duplicate webhook and polling routing tables, so every update type behaves
identically in both connection modes.

Staying on 1.x would avoid migration work but would lose current Bot API
features. Adapting ChatExpress to the v2 `Bot` would change the shared engine
for one platform, while an EventEmitter shim would preserve the duplicate
routing problem. Another library would introduce the same dispatcher mismatch
plus a new dependency. The accepted costs are ownership of polling lifecycle,
Bot API-style call sites, and explicit upload metadata.

## Alternatives considered

- **A — Stay on `node-telegram-bot-api` 1.x**
  - **Pros:** No code changes.
  - **Cons:** 1.x is a maintenance line: Bot API 10.2+ features (ephemeral messages, rich-message builders, widgets) land only in 2.x.
  - **Not chosen because:** Falls behind the Bot API.
- **B — Use the v2 `Bot` and adapt ChatExpress to `Context` handlers**
  - **Pros:** Uses the library as intended.
  - **Cons:** Changes the engine (`chat-platform`) for a single platform; webhook mode would need `bot.handleUpdate` and the library's ideas of routing, sessions and error boundaries.
  - **Not chosen because:** Two dispatch models in one platform for no gain.
- **C — Wrap the v2 `Bot` in an `EventEmitter` shim**
  - **Pros:** ChatExpress unchanged, `events` table kept.
  - **Cons:** Keeps the duplicated routing tables and adds a translation layer to maintain.
  - **Not chosen because:** Solves the symptom, keeps the cause.
- **D — Switch to another library (grammY, telegraf)**
  - **Pros:** Mature dispatchers.
  - **Cons:** Same mismatch with ChatExpress, plus a new dependency and API to learn.
  - **Not chosen because:** `node-telegram-bot-api` v2 already gives a typed client and a correct polling loop.

## Consequences

### Positive

* **One routing table.** A new update type is handled in one place and behaves the
  same in both connection modes.
* **Clean restarts.** Stopping the bot confirms handled updates, so a redeploy no
  longer replays the last batch to non-idempotent flows, and a short overlap of two
  pollers heals instead of failing.
* **No dependency on the library dispatcher.** Only `Api`, `longPoll` and
  `InputFile` are used — the stable, generated part of v2 — so future changes to
  the middleware layer do not reach RedBot.
* **Plain `require`.** v2 ships a CommonJS build, so the dynamic `import()`
  workaround needed by 1.x is gone, and tests run in Jest without a subprocess.

### Trade-offs

* **RedBot owns the polling lifecycle** (start, abort, await, error reporting)
  instead of delegating it to the library.
* **No polling interval.** `longPoll` keeps one long-poll request open
  (`timeout: 10s`); the old interval between requests does not exist anymore. The
  "Polling" field of the Telegram configuration node is kept in saved flows but no
  longer editable nor used.
* **No type-sniffing of uploads.** Filename and content type come from the payload
  (the media nodes fill them); a `Buffer` without a filename is sent as
  `application/octet-stream` named after the field.
* **Every call site uses Bot API names** (`chat_id`, `reply_markup`, ...) — closer to
  the Telegram docs, but different from the 1.x positional style found in older
  examples.

**Standard:** This ADR changes the Telegram integration standard:
`node-telegram-bot-api` v2 is used as an `Api` client and update source, and
every webhook or polling update passes through the single RedBot-owned
`dispatchUpdate()` routing table.

## Reversibility

Two-way door. The dispatcher and polling lifecycle are localized to the Telegram
platform, so another client or dispatcher can replace them while preserving the
rest of ChatExpress. Reversal would require rewriting the Telegram call sites
and tests, revalidating webhook and polling parity, and deciding how to handle
the v2-only Bot API features. Rolling back to the 1.x library is possible
technically but would reintroduce the old feature ceiling.
