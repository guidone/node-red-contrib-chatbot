# **ADR 008 – Telegram Widget Queries Answered by the Flow with a Deadline Safety Net**

**Status:** Accepted
**Date:** 2026-11-30
**Authors:** REDBot maintainers

---

## **Context**

Telegram Bot API 10.4 added **widgets**: a message carrying a self-contained HTML
document, rendered in the chat bubble. The **Widget node** (`chatbot-widget`) sends
them with `sendWidget` / `sendSharedWidget` and updates their state with
`editMessageWidgetData` / `editSharedWidgetData`.

A widget sent with `allow_queries` can talk to the bot:
`TelegramWidget.request(data)` returns a Promise. Telegram delivers the request as a
**`widget_query`** update (or **`shared_widget_query`** from a forwarded shared
widget), routed by `dispatchUpdate()`
([ADR 006](ADR%20006%20%E2%80%93%20Telegram%20Updates%20Through%20a%20Single%20Dispatcher.md)).
The bot replies with `answerWidgetQuery(widget_query_id, data)`, and `data`
becomes the result of the widget's Promise.

Telegram sets two constraints:

* **Every query must be answered within 15 seconds.** Otherwise the Promise is
  rejected with `TIMEOUT`.
* **A widget can't send a new request while one is pending.** If a query is never
  answered, the widget is blocked until it times out.

RedBot already answers **callback queries** (inline buttons) at once, inside the
platform, with a text known when the buttons were sent. That doesn't work for
widgets: the answer is computed by the flow (e.g. the new score), and request /
response is the point of `request()`.

A flow can also fail to answer: the Widget Answer node isn't wired, a node in
between throws, or the flow only updates the widget state and never answers.

## **Decision**

The **flow answers** each query with the **Widget Answer node**
(`chatbot-widget-answer`). The **platform** keeps a **safety net** that answers
with no data just before Telegram's deadline.

```
widget_query ──► dispatchUpdate() ──► handleWidgetQuery
                                         ├─► options.widgetQueries.set(queryId, timer 12 s)
                                         └─► receive({ widgetQueryId, _widgetQuery }) ──► event "widget-query"

Widget Answer ──► out('widget-answer') ──► takePendingWidgetQuery(queryId)
                                             ├─ pending: clear timer, answerWidgetQuery(data)
                                             └─ not pending: warn, skip

timer fires (12 s) ──► answerWidgetQuery(no data) + warning
```

* **Pending registry, in memory, per bot**: `options.widgetQueries` is a
  `Map<queryId, timer>` on the platform instance, like `options.polls`
  ([ADR 007](ADR%20007%20%E2%80%93%20Telegram%20Poll%20Answers%20Through%20a%20Send-Time%20Registry.md)).
  It is bounded by time: an entry lives 12 seconds at most. `onStop` clears every
  timer. The timers are `unref()`-ed, so they don't keep the process alive.
* **Explicit answer**: `out('widget-answer')` answers only a pending query, so a
  query is never answered twice. A late answer, or one for a query received before
  a restart, is skipped with a warning instead of failing the Sender node.
* **Safety net at 12 s**: this leaves 3 seconds of margin for the HTTP round-trip
  to Telegram. The widget's Promise resolves with `result: null` instead of
  rejecting with `TIMEOUT`. The warning tells the user to wire the Widget Answer
  node.
* **Routing without a registry**: `shared_widget_query` has no chat and no
  message, and a `widget_query` of a message sent via inline mode has no chat.
  Both are routed to the **private chat of the user** (`from.id`). That is correct
  in production, where widgets work only in the private chat with the bot.
* **Events, not messages**: queries arrive on the receiver's event output as
  `widget-query` (`registerEvent`). They never answer a tracked conversation (a
  widget can send many queries, each with a deadline) and are not stored in the
  message log. Outbound `widget-answer` and `widget-data` messages aren't stored
  either.
* **Query context on `originalMessage`**: `widgetQueryId`, `widgetId` and
  `inlineMessageId` are set on the received message, so they reach
  `msg.originalMessage` like `inlineQueryId`. The Widget Answer node and the
  Widget node in *Update the widget data* mode find the query and its widget even
  after the flow replaced `msg.payload`.

| Concern | File |
| --- | --- |
| Widget send/update/answer, pending registry, `widget-query` event | [`lib/platforms/telegram.js`](../../../lib/platforms/telegram.js) |
| Tracking and message log exclusions | [`lib/sender-factory/index.js`](../../../lib/sender-factory/index.js), [`lib/sender-factory/store-messages.js`](../../../lib/sender-factory/store-messages.js) |
| Payload validation | [`lib/helpers/validators.js`](../../../lib/helpers/validators.js) |
| Nodes | [`nodes/chatbot-widget.js`](../../../nodes/chatbot-widget.js), [`nodes/chatbot-widget-answer.js`](../../../nodes/chatbot-widget-answer.js) |
| Tests | [`__tests__/telegram-widgets.js`](../../../__tests__/telegram-widgets.js), [`__tests__/widget-node.js`](../../../__tests__/widget-node.js) |

## **Consequences**

### Positive

* **Request / response in the flow**: the answer can come from the database, an
  API or the chat context. It is computed by the flow, not fixed at send time.
* **A broken flow doesn't block the widget**: after 12 seconds, the widget gets a
  `null` result and can send the next request.
* **No double answers**: the registry makes an answer idempotent per query.

### Trade-offs

* **A flow that never answers waits 12 seconds per query.** A widget that only
  sends commands, and gets its new state through public or chat data, still
  needs a Widget Answer node (possibly empty) to get an immediate reply. Without
  it, each query costs 12 seconds and a warning.
* **Lost on restart**: queries pending during a redeploy are neither answered nor
  remembered. The widget gets `TIMEOUT`.
* **The deadline is a constant**: if Telegram changes its 15 seconds, the constant
  `WIDGET_QUERY_DEADLINE` must follow.

## **Alternatives Considered**

| Option | Pros | Cons | Reason Not Chosen |
| --- | --- | --- | --- |
| Answer at once with no data, like callback queries | No wiring, no timers | The flow can't return a result to `request()` | Request / response is the reason widgets have `request()` |
| Strict: only the flow answers, no safety net | Simplest, no timers | A missing or failing Widget Answer node blocks the widget for 15 s per request, with no hint for the user | Too easy to get wrong, and silent |
| Acknowledge on the first outbound message in reply to the query | No Widget Answer node for flows that only update the state | Implicit: any message sent in reply (even an unrelated text) consumes the answer, and the result is always empty | Surprising behaviour, hard to document |
| Configurable deadline / fallback answer on the receiver | Flexible | One more setting for an edge case | Can be added later on top of the same registry |
