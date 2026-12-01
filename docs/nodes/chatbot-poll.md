
The `Poll node` sends a **poll** or a **quiz** to a **Telegram** chat. A quiz is a poll with one or more correct options: Telegram shows the user whether the answer is right and, for a wrong answer, the explanation. To learn more about Telegram polls [read here](https://core.telegram.org/bots/api#sendpoll).

All the texts of the `Poll node` support chat context templating, for example the question can be `Pizza for {{firstName}}?`. When the question or the options are empty in the editor, they are taken from `msg.payload` (see below), so the poll can be built dynamically in an upstream `Function node`.

The node has these options:

- **Type**: _Poll_ or _Quiz_

- **Question**: up to 300 characters

- **Options**: up to 12 options, up to 100 characters each. For a quiz, tick the correct answers

- **Explanation** (quiz only): shown after a wrong answer, up to 200 characters

- **Description**: an optional description, up to 1024 characters

- **Anonymous**: Telegram sends the answers of **non-anonymous** polls only, an anonymous poll never reaches the flow

- **Multiple answers**: the user can choose more than one option

- **Users can change their vote** (poll only): a quiz never allows it, it would reveal the answer

- **Users can add options** (non-anonymous polls only, not quizzes)

- **Shuffle options** and **Hide results until the poll closes**

- **Closing**: the poll stays open until stopped, closes after a period (from 5 seconds to 30 days) or at a date (an ISO date, a unix time or a `{{variable}}`, from 5 seconds to 30 days in the future)

The _Parse Mode_ param of the [Params node](https://app.notion.com/p/d8b27db3949c475184923af913563833) applies to the explanation and the description. The poll also supports the Telegram params _Silent_, _Protect content_, _Allow paid broadcast_, _Reply to message_ and _Message effect_.

When a poll is sent, its ids are stored in the chat context: `{{pollId}}` and `{{pollMessageId}}` (the id of the message that contains the poll, also in `{{outboundMessageId}}`).

## Answers

The answers of a non-anonymous poll arrive on the event output of the [Telegram Receiver node](https://app.notion.com/p/4132ce6c78dc4dbbab0fe9eb7e1c3c9b) as events with `payload.eventType = "poll-answer"`. Use the [Rules node](https://app.notion.com/p/4113636f565d4ff4af08bc61a644206b) with the rule _Message is event … Poll answer_ to route them. For a quiz the answer has `correct: true` or `correct: false`:

```javascript
{
  type: 'event',
  eventType: 'poll-answer',
  chatId: -1001234567890, // the chat of the poll, here a group
  messageId: 1000, // the message with the poll
  pollId: '5800293829204',
  pollType: 'quiz',
  optionIds: [1],
  options: ['Rome'],
  correct: true,
  retracted: false,
  voter: { id: 196520947, first_name: 'Guido' }
}
```

The changes of the vote counts and the closing of the poll arrive as `poll-update` events. Both are described in the [Telegram Receiver node](https://app.notion.com/p/4132ce6c78dc4dbbab0fe9eb7e1c3c9b) page.

To get the answer right after the poll, enable **Track** in the `Telegram Sender node`: the next message of the user, the poll answer included, goes to its output. A `poll-update` event never answers a tracked conversation.

## Close a poll

To close a poll before its time, send a message with the `stopPollMessageId` param set to `{{pollMessageId}}` with the [Params node](https://app.notion.com/p/d8b27db3949c475184923af913563833). Telegram then sends a last `poll-update` event with `closed: true`.

## Using `msg.payload`

In the upstream `Function node`

```javascript
msg.payload = {
  question: 'What is the capital of Italy?',
  options: ['Milan', 'Rome', 'Turin'],
  correctOptionIds: [1], // quiz only, 0-based
  explanation: 'Rome is the capital since 1871'
};
return msg;
```

Available parameters for the `msg.payload`, used when the field is empty in the editor

| Name             | Type              | Description                                                                                                             |
| ---------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| question         | string            | The question of the poll, up to 300 characters                                                                          |
| options          | array of string   | The options, from 1 to 12, up to 100 characters each                                                                    |
| correctOptionIds | array of integer  | Quiz only: the indexes of the correct options, starting from 0. When empty, the options ticked in the editor            |
| explanation      | string            | Quiz only: shown after a wrong answer, up to 200 characters                                                             |
| description      | string            | An optional description, up to 1024 characters                                                                          |
| openPeriod       | integer           | Seconds the poll stays open, from 5 to 2628000 (30 days). Don't use it with _closeDate_                                 |
| closeDate        | integer or string | When the poll closes: a unix time or an ISO date, from 5 seconds to 30 days in the future                               |
| membersOnly      | boolean           | Channels only: sent to Telegram as `members_only`, see the [Telegram docs](https://core.telegram.org/bots/api#sendpoll) |
| countryCodes     | array of string   | Channels only: ISO 3166-1 alpha-2 country codes, sent to Telegram as `country_codes`                                    |

## Notes

- RedBot remembers the polls it sent (in memory) to route the answers to the right chat. After a restart of Node-RED, the answers to the polls sent before the restart go to the private chat of the voter, and their `poll-update` events are skipped

- Poll answers and poll updates are not stored in **Mission Control**

- The Telegram Receiver subscribes to the poll updates when it starts polling or sets the webhook: after upgrading RedBot, redeploy the flow to refresh an existing webhook subscription
