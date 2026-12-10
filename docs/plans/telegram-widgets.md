# Plan: Telegram widgets (`sendWidget`) in RedBot

Status: steps 1–6 implemented; step 7 partly done (Notion pages pending); step 8 (real bot) pending · 2026-11-30
Decisions 1–4 below: accepted as recommended.
Scope: **Telegram only.** Deep Chat and the other platforms are not part of this work.

## What we are building

Telegram Bot API **10.4** (9 Nov 2026) added *widgets*: a message that carries a
self-contained HTML document (inline CSS + JS) rendered inside the chat bubble.
`node-telegram-bot-api@2.5.0`, already our dependency, exposes all of it on `Api`.

| Bot API | What it does | RedBot needs it for |
| --- | --- | --- |
| `sendWidget` | send a new widget (`html`, `width`, `height`, `public_data`, `chat_data`, `caption`, `allow_queries`, `is_shared`, usual message options) | Widget node, *Send* |
| `sendSharedWidget` | send an existing shared widget again by `widget_id` (+ own `chat_data`, `caption`) | Widget node, *Send shared* |
| `editMessageWidgetData` | change `public_data` / `chat_data` of one message (`chat_id`+`message_id` or `inline_message_id`) | Widget node, *Update data* |
| `editSharedWidgetData` | change `public_data` (+ `cache_time`) of a shared widget everywhere, by `widget_id` | Widget node, *Update data* |
| `widget_query` / `shared_widget_query` updates | the widget called `TelegramWidget.request(data)` (from the original / from a forward) | Telegram Receiver, `widget-query` event |
| `answerWidgetQuery` | reply to a query (`data` ≤ 1024 bytes), **mandatory within 15 s** | Widget Answer node |

Constraints that shape the design (from the API page and the widgets guide):

- `html` ≤ 32768 bytes UTF-8 **and** ≤ 4096 bytes after zlib level 9, no NUL. Runs in
  QuickJS: no network, no external assets. The widget's state lives in `public_data`
  / `chat_data` (each ≤ 1024 bytes, opaque strings, usually JSON). The code can't be
  changed after sending.
- `request(data)`: 1–64 bytes, max 5 queries per 5 s per user. Every query must be
  answered within 15 s or the widget's promise rejects with `TIMEOUT`.
- `shared_widget_query` has no chat, no message: only `from`, `widget_id`, `data`.
- `widget_query` may lack `chat` (message sent via inline mode → `inline_message_id`).
- Production: widgets work only in the **private chat with the bot**. Groups,
  forwards and inline mode are test-server only for now.
- Shared-widget edits: max 1/s. A no-op edit fails with `message is not modified`,
  which should be treated as success.

## Design

### 1. Platform — `lib/platforms/telegram.js`

**Outbound**

- `Telegram.out('widget')`: with `payload.widgetId` → `sendSharedWidget`, otherwise
  `sendWidget`. Map `silent`, `protectContent`, `allowPaidBroadcast`,
  `messageEffectId`, `replyToMessage`, `parseMode` (caption) and
  `showCaptionAboveMedia` from the existing registered params (ADR-0002). No new
  params needed. After sending, store in chat context `messageId`,
  `outboundMessageId`, `widgetMessageId` and, when shared, `widgetId`
  (`result.widget.id`). Return it with `setMessageId()`, like `out('poll')`.
- `Telegram.out('widget-data')`: with `widgetId` and no message id →
  `editSharedWidgetData` (`public_data`, `cache_time`). Otherwise
  `editMessageWidgetData` with `chat_id` + `message_id`, or `inline_message_id`.
  Catch `message is not modified` and treat it as success.
- `Telegram.out('widget-answer')`: `answerWidgetQuery`, then drop the query from the
  pending registry (below). If it is no longer pending (already answered or
  expired), warn and don't throw.
- `registerMessageType('widget' | 'widget-data' | 'widget-answer', …)` so that
  `ChatExpress.isSupported('telegram', 'widget')` passes in the nodes.

**Inbound**

- Add `'widget_query'` and `'shared_widget_query'` to `ALLOWED_UPDATES`. Webhook
  and polling both use the list, and `setWebhook` re-sends it on every start, so
  redeploying is enough.
- `dispatchUpdate()` (ADR-0006): route both updates to
  `handleWidgetQuery(query, shared)`. It builds a synthetic message the same way
  `handlePollAnswer` does. The chat id is `query.chat?.id`, falling back to
  `query.from.id`. That is correct in production (private chats only) and gives a
  shared/forwarded query the user's own chat context. It sets
  `widgetQueryId: query.id`, so the id reaches `msg.originalMessage` exactly like
  `inlineQueryId`, plus `_widgetQuery: { query, shared }`.
- A `Telegram.in` middleware turns `_widgetQuery` into an event on the receiver's
  event output:
  ```js
  payload = {
    type: 'event', eventType: 'widget-query',
    widgetQueryId, data,                 // data: the 1–64 byte string from request()
    shared,                              // true for shared_widget_query (a forward)
    widgetId, messageId, inlineMessageId, chatInstance,
    queryType,                           // 'data' | 'sign_data' | 'sent_transaction' ('data' if absent)
    wallet, walletCard, signData, msgHash // TON wallet variants only
  }
  ```
  Register it with `registerEvent('widget-query', 'Widget query')`.
- Message with `widget` (a widget forwarded to the bot, test server for now): a
  small `in` middleware sets `payload.type = 'widget'` and `payload.widget`, so it
  doesn't arrive as an empty message.

**Query deadline safety net** — new ADR-0008

Telegram rejects an unanswered query after 15 s, and a widget can't send another
request while one is pending. A flow that forgets the Widget Answer node, or that
throws before reaching it, would leave the widget hanging. To prevent that,
`handleWidgetQuery` registers the query in a per-bot `pendingWidgetQueries` Map
(`queryId → timer`). If the flow hasn't answered after **12 s**, the platform
calls `answerWidgetQuery` with no data, so the widget's promise resolves with
`result: null` instead of timing out, and logs a warning. The explicit answer
clears the timer. `onStop` clears all timers. The Map can't grow: entries live
12 s at most.

Alternatives to record in the ADR: strict (no fallback, the widget gets
`TIMEOUT`); answer immediately with no data, like `callbackQuery` (loses
request/response, which is the point of `request()`); "acknowledge on the first
outbound reply" (implicit, surprising).

**Conversation tracking and message log**

- `lib/sender-factory/index.js`: add `'widget-query'` to the `isNotAnAnswer` list.
  Queries are repeated, have a deadline and may come from forwards, so they
  shouldn't consume a tracked conversation.
- `lib/sender-factory/store-messages.js`: skip `widget-query` events in
  `storeInboundMessage`, like reactions and poll events. Outbound widgets are
  stored with `content = caption || '<widget>'`, not the raw HTML.

### 2. Validators — `lib/helpers/validators.js`

`widgetErrors`, `widgetDataErrors`, `widgetAnswerErrors`, in the same shape as
`pollErrors` (for `lcd.node` + `flattenValidationErrors`):

- `html` non-empty, `Buffer.byteLength ≤ 32768`, no `\0`, and
  `zlib.deflateSync(html, { level: 9 }).length ≤ 4096`. This mirrors the server
  check, so the user sees "compressed size 5.2 KB > 4 KB" in the editor/debug
  instead of `INPUT_MEDIA_WIDGET_TOO_LARGE`.
- `width` / `height`: integers ≥ 0 (0 = auto). Telegram clamps the rest, so
  out-of-range values aren't errors.
- `publicData`, `chatData`, answer `data`: ≤ 1024 bytes UTF-8. Objects coming from
  `msg.payload` are `JSON.stringify`-ed before measuring.
- `widgetId` required for *Send shared* and shared updates. `cacheTime` 5–3600.

### 3. Nodes

**`chatbot-widget` — "Widget"** (`nodes/chatbot-widget.{js,html}`, icon, `package.json`)

Built like `chatbot-poll`: `isValidMessage`, `getChatId`, `getMessageId`,
`isSupported(transport, 'widget')`, `extractValue` so every field can come from
`msg.payload` when the editor field is empty, validate, then `sendPayload`.

| Mode | Editor fields | Emits |
| --- | --- | --- |
| Send widget | HTML (Ace `ace/mode/html` editor, as in `chatbot-slack-blocks`, with a live byte counter), Width, Height, Public data, Chat data, Caption, Allow queries, Shared | `{ type: 'widget', html, … }` |
| Send shared widget | Widget ID (suggest `{{widgetId}}`), Chat data, Caption | `{ type: 'widget', widgetId, … }` |
| Update data | Message ID (suggest `{{widgetMessageId}}`) **or** Widget ID, Public data, Chat data, Cache time (shared only) | `{ type: 'widget-data', … }` |

Templating: caption, public/chat data, widget id and message id go through
`MessageTemplate`. **The HTML does not**. Widget JS can legitimately contain
`{{`, and per-chat values belong in `public_data` / `chat_data`, which is what
the platform is designed for.

**`chatbot-widget-answer` — "Widget Answer"**

Wired from the receiver's `widget-query` event, like `chatbot-invoice-shipping`
answers a shipping query. Field: Data (template, string or JSON, may be empty).
`widgetQueryId` comes from `msg.payload.widgetQueryId` or
`msg.originalMessage.widgetQueryId`. If it's missing, the node errors with "use
Widget Answer in reply to a widget-query event". Emits `{ type: 'widget-answer',
widgetQueryId, data }`.

Typical flow (live counter shared to friends):

```
Telegram Receiver ──(message /counter)──▶ Widget [Send, shared, allow queries] ──▶ Telegram Sender
                  └─(event widget-query)─┬▶ Widget Answer [data: {{count}}] ──────▶ Telegram Sender
                                         └▶ function: count++ ▶ Widget [Update data, widgetId] ▶ Telegram Sender
```

### 4. Documentation

- **ADR-0008** – *Telegram Widget Queries Answered by the Flow with a Deadline
  Safety Net*. Add a row to the ADR index and a bullet to the ADR list in
  `CLAUDE.md`.
- **Notion** (source of truth, ADR-0005): new pages "Widget" and "Widget Answer",
  and the `widget-query` event added to the Telegram Receiver page. Then run
  `npm run build-docs` to regenerate `docs/nodes/*.md`, `docs/nodes.md` and the
  `data-help-name` blocks. Don't hand-edit those.
- Example flow under `docs/examples/` with a counter widget.

### 5. Tests

- `__tests__/telegram-widgets.js` (same harness as `telegram-polls.js`: `fakeApi`,
  `send`, `webhook`):
  - `sendWidget` / `sendSharedWidget` parameter mapping
  - `widgetId` and `widgetMessageId` stored in the chat context
  - both edit methods, with `not modified` swallowed
  - `widget_query` → event payload, including the `chat` → `from` fallback and
    `inline_message_id`
  - `shared_widget_query` routed to `from.id`
  - `ALLOWED_UPDATES` includes both update types
  - safety net with jest fake timers: auto-answer fires once at 12 s; an explicit
    answer cancels it; a late answer warns and doesn't throw; `onStop` clears
    the timers
- `__tests__/widget-node.js`, `__tests__/widget-answer-node.js`: each mode,
  `msg.payload` precedence, HTML not templated, validation errors.
- `__tests__/validators.js`: byte limits, the compressed limit, NUL, `cacheTime`
  range.
- `sender-factory`: a `widget-query` event never hits a tracked conversation and
  is not stored.

## Implementation order

Each step ends green on `npm test` and can be committed on its own:

1. Validators + tests.
2. `out('widget')` send and send shared, `registerMessageType`, tests.
3. Widget node, Send / Send shared modes (`.js`, `.html`, icon, `package.json`).
4. Inbound: `ALLOWED_UPDATES`, dispatcher, `handleWidgetQuery`, the `widget-query`
   event, sender-factory and store-messages exclusions, tests.
5. `out('widget-answer')` + pending-query safety net + Widget Answer node +
   ADR-0008, tests.
6. `out('widget-data')` + Widget node *Update data* mode, tests.
7. Docs: Notion pages → `npm run build-docs`, `CLAUDE.md`, example flow.
8. Manual end-to-end with a real bot in a private chat (polling mode):
   - send a shared counter widget with queries allowed
   - tap it: check the `widget-query` event, the answer and the shared update
   - stop answering: check the 12 s fallback and its warning
   - oversized HTML: check the validator message

## Out of scope (v1)

- Inline-mode widgets (`InputWidgetMessageContent`): test server only. The
  existing Inline Query node passes raw results, so it can already send one by
  hand.
- TON wallet flows beyond exposing `queryType` / `wallet` / `signData` /
  `msgHash` on the event (no on-chain verification).
- Rendering widgets in the Mission Control simulator and message log: a
  placeholder at most.
- Any platform other than Telegram. Both nodes declare `transports = ['telegram']`,
  and no code under `lib/platforms/deepchat/` changes.

## Decisions to confirm

1. **Two nodes** (Widget + Widget Answer), recommended, or one Widget node with a
   4th *Answer query* mode.
2. **12 s auto-answer safety net**, recommended, or strict explicit answers.
3. `widget-query` **never feeds a tracked conversation**, recommended.
4. **HTML not templated**, recommended. Dynamic content goes through `public_data`
   / `chat_data`.
