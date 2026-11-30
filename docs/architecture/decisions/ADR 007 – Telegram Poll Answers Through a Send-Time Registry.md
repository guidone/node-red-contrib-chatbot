# **ADR 007 – Telegram Poll Answers Through a Send-Time Registry**

**Status:** Accepted
**Date:** 2026-11-30
**Authors:** REDBot maintainers

---

## **Context**

The **Poll node** (`chatbot-poll`) sends Telegram polls and quizzes with
`sendPoll`. A flow wants the answers back: who voted, which options, and for a
quiz whether the answer is correct.

Telegram reports them with two update types, both routed by `dispatchUpdate()`
([ADR 006](ADR%20006%20%E2%80%93%20Telegram%20Updates%20Through%20a%20Single%20Dispatcher.md)):

* **`poll_answer`** — a user changed their vote in a **non-anonymous** poll sent by
  the bot. It carries `poll_id`, the voter (`user`, or `voter_chat` when a chat
  votes) and `option_ids`.
* **`poll`** — the new state of a poll sent by the bot (vote counts, closed).

Neither carries a **chat id**. ChatExpress needs one to build the chat context, and
the flow needs it to answer in the right chat. The only place where poll id and
chat id are seen together is the `Message` returned by `sendPoll`.

## **Decision**

Keep a **registry of the polls sent by the bot**, filled at send time and read
when an answer or a state change arrives.

```
Poll node ──► out('poll') ──► sendPoll ──► Message { chat.id, message_id, poll.id }
                                   │
                                   ▼
                    options.polls: Map<pollId, { chatId, messageId, pollType,
                                                 options, correctOptionIds, expiresAt }>
                                   ▲
poll_answer / poll ──► dispatchUpdate() ──► handlePollAnswer / handlePollUpdate
                                              └─► receive({ chat: { id: chatId }, _pollEvent })
```

* **In memory, per bot** — `options.polls` on the platform instance, like
  `lastInlineButtons`. No database, no context provider.
* **Bounded** — at most 5000 polls; the oldest are evicted first. A poll that
  closes by itself (`openPeriod`, `closeDate`) expires one hour after its closing
  time; a closed `poll` update removes it at once.
* **Fallback for unknown polls** (sent before a restart, or evicted): a
  `poll_answer` is routed to the **private chat of the voter** (`user.id`), which is
  the right chat for polls sent in private chats. An answer given by a chat
  (`voter_chat`) and a `poll` update of an unknown poll are skipped.
* **Events, not messages** — both arrive on the receiver's event output as
  `poll-answer` and `poll-update` (registered with `registerEvent`). The registry
  also enriches them: chosen option texts, and `correct` for quizzes.
* **Tracking** — a `poll-answer` can answer a tracked conversation (a poll sent with
  *Track* gets the answer); a `poll-update` never does, like reactions.

| Concern | File |
| --- | --- |
| Registry, `sendPoll`, `stopPoll`, poll events | [`lib/platforms/telegram.js`](../../../lib/platforms/telegram.js) |
| Tracking exclusion | [`lib/sender-factory/index.js`](../../../lib/sender-factory/index.js) |
| Poll node | [`nodes/chatbot-poll.js`](../../../nodes/chatbot-poll.js) |
| Tests | [`__tests__/telegram-polls.js`](../../../__tests__/telegram-polls.js), [`__tests__/poll-node.js`](../../../__tests__/poll-node.js) |

## **Consequences**

### Positive

* **Answers land in the right chat**, including groups, with the chat context of the
  poll.
* **Quiz results without flow logic** — `correct: true|false` comes with the answer.
* **No new storage** — nothing to migrate, nothing to clean up in Mission Control.

### Trade-offs

* **Lost on restart.** After a redeploy, answers to polls sent in groups go to the
  voter's private chat (where the bot may not be allowed to write), and their state
  changes are skipped. Polls that stay open for days in groups are the weak spot.
* **Memory grows with open polls**, capped at 5000 entries per bot.
* **Anonymous polls give no answers** — a Telegram limit, not a registry one; the
  Poll node defaults to non-anonymous for this reason.

## **Alternatives Considered**

| Option | Pros | Cons | Reason Not Chosen |
| --- | --- | --- | --- |
| Persist the registry in the context provider or SQLite | Survives restarts | Context providers are keyed by chat, a reverse lookup by poll id needs a new global store and its cleanup | More code for an edge case; can be added behind the same `registerPoll` / `getRegisteredPoll` helpers |
| Route every answer to the voter's chat | No state at all | Wrong chat for every group poll | Groups are a main use case for polls |
| Drop `poll` / `poll_answer` | Nothing to build | Quizzes are useless without answers | Defeats the feature |
