# ADR-0007: Telegram Poll Answers Through a Send-Time Registry

- **Status:** Accepted
- **Date:** 2026-11-30
- **Decision-maker(s):** REDBot maintainers
- **Sponsor:** _[TBD: sponsor]_
- **Related:** [ADR-0006 – Telegram Updates Through a Single Dispatcher](../ADR-0006/README.md)

## Context

The **Poll node** (`chatbot-poll`) sends Telegram polls and quizzes with
`sendPoll`. A flow wants the answers back: who voted, which options, and for a
quiz whether the answer is correct.

Telegram reports them with two update types, both routed by `dispatchUpdate()`
([ADR-0006](../ADR-0006/README.md)):

* **`poll_answer`** — a user changed their vote in a **non-anonymous** poll sent by
  the bot. It carries `poll_id`, the voter (`user`, or `voter_chat` when a chat
  votes) and `option_ids`.
* **`poll`** — the new state of a poll sent by the bot (vote counts, closed).

Neither carries a **chat id**. ChatExpress needs one to build the chat context, and
the flow needs it to answer in the right chat. The only place where poll id and
chat id are seen together is the `Message` returned by `sendPoll`.

## Decision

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
| Registry, `sendPoll`, `stopPoll`, poll events | [`lib/platforms/telegram.js`](../../../../lib/platforms/telegram.js) |
| Tracking exclusion | [`lib/sender-factory/index.js`](../../../../lib/sender-factory/index.js) |
| Poll node | [`nodes/chatbot-poll.js`](../../../../nodes/chatbot-poll.js) |
| Tests | [`__tests__/telegram-polls.js`](../../../../__tests__/telegram-polls.js), [`__tests__/poll-node.js`](../../../../__tests__/poll-node.js) |

## Rationale

The `sendPoll` response is the only place where the poll id and chat id are
observed together, so recording that association at send time is the direct way
to route later answers back to the right conversation. An in-memory, per-bot
registry solves group polls without introducing a new global database or
changing context-provider semantics.

Routing every answer to the voter would be stateless but wrong for groups, and
dropping the updates would make quizzes unusable. Persistence could improve
restart behavior, but it needs a global poll-id index and cleanup policy. The
bounded in-memory registry accepts that restart weakness in exchange for a small
implementation; the private-chat fallback still handles the common private-poll
case.

## Alternatives considered

- **A — Persist the registry in the context provider or SQLite**
  - **Pros:** Survives restarts.
  - **Cons:** Context providers are keyed by chat, a reverse lookup by poll id needs a new global store and its cleanup.
  - **Not chosen because:** More code for an edge case; can be added behind the same `registerPoll` / `getRegisteredPoll` helpers.
- **B — Route every answer to the voter's chat**
  - **Pros:** No state at all.
  - **Cons:** Wrong chat for every group poll.
  - **Not chosen because:** Groups are a main use case for polls.
- **C — Drop `poll` / `poll_answer`**
  - **Pros:** Nothing to build.
  - **Cons:** Quizzes are useless without answers.
  - **Not chosen because:** Defeats the feature.

## Consequences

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

**Standard:** This ADR sets the standard for Telegram poll correlation: retain a
bounded, in-memory registry when the bot sends a poll, and use it to resolve the
chat and enrich `poll_answer` and `poll` events.

## Reversibility

Two-way door. The registry is hidden behind `registerPoll` / `getRegisteredPoll`
helpers, so it can be replaced with a persistent global store without changing
the event model or the Poll node's contract. That would require adding storage,
expiry, and cleanup, and deciding whether to migrate any live in-memory entries
(normally none survive a restart). Reverting to stateless routing would remove
that work but would misroute group-poll answers.
