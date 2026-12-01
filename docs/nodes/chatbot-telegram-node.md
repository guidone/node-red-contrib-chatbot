
Creating a chatbot in **Telegram** is very easy, since it allows polling in order to to receive messages, it doesn’t required a callback url and a https certificate (like **Facebook Messenger**)

**Telegram** is really coherent and you have to use a chat bot to create a chatbot. Connect to **@BotFather** and type `/newbot`, then in the next two steps give the bot a name and username (this will be the real unique address of your chatbot), you’ll get something like this for **@my_new_chat_bot**

![Telegram create chatbot](./docs/assets/7479ea1e9e9b4e85.png)

Copy and paste the access token. For more information [read here](https://core.telegram.org/bots#6-botfather). Then open your **Node-RED** and add a `Telegram Receiver node` , in the configuration panel, add a new bot and paste the token

![Paste Telegram token](./docs/assets/f03fa824ccdc040b.png)

`Telegram Receiver node` also support the connection with web hook, the URL must be secure (https) and should hit the `/redbot/telegram` endpoint of the **Node-RED** instance, for example

```plain text
https://a.secure.url.com/redbot/telegram
```

Use **ngrok** to test the webhook locally during development.

`Telegram Receiver node` and `Telegram Sender node` have a double bot configuration for _development_ and _production_. By default is used the _development_ configuration. To use _production_ configuration, edit **Node-RED** settings file (_settings.js_) and set the _environment_ global variable to _“production”_. See [Deploying RedBot](https://app.notion.com/p/c0c2de46b48a4def837753c7e284b356)  for more details.

## Reaction events

`Telegram Receiver node` sends reaction updates to its second output (events), in both polling and webhook mode. The bot must be an administrator of the group or channel to receive them. RedBot subscribes to `message_reaction` and `message_reaction_count` when it starts polling or sets the webhook: after upgrading, redeploy the flow to refresh an existing webhook subscription.

When a user changes a reaction, the message has `payload.type = "event"` and `payload.eventType = "reaction"`, with these fields:

- `chatId` and `messageId` (the message that was reacted to)

- `oldReaction` and `newReaction`, the Telegram reaction arrays before and after the change: compare them to tell whether a reaction was added, removed or changed

- `actor`, the user who reacted, or `actorChat` when the reaction was sent anonymously on behalf of a chat

Anonymous reaction totals (for example in channels) produce `payload.eventType = "reaction-count"` with `chatId`, `messageId` and `reactions` (Telegram's array of reaction types and totals). Counts can arrive late and don't say who reacted.

Use `actor` or `actorChat` to know who reacted, not `payload.userId`. A reaction never counts as the answer to a sender node with **Track** enabled, and reactions are not stored in **Mission Control**. Telegram doesn't send updates for reactions set by the bot itself. The raw Telegram update is available in `originalMessage`.

## Poll events

`Telegram Receiver node` sends the answers to the polls sent by the chatbot (with the `Poll node`) and their state changes to its second output (events), in both polling and webhook mode.

When a user votes in a **non-anonymous** poll, the message has `payload.type = "event"` and `payload.eventType = "poll-answer"`, with these fields:

- `pollId` and `messageId`, the poll and the message that contains it

- `pollType`, _regular_ or _quiz_

- `optionIds`, the indexes of the chosen options (starting from 0), `options`, their texts, and `optionPersistentIds`, the ids Telegram keeps for the options even when users add new ones

- `correct`, for a quiz: `true` when the answer selects all and only the correct options

- `retracted`, `true` when the user took back the vote (`optionIds` is empty)

- `voter`, the user who voted, or `voterChat` when a chat voted (i.e. an anonymous group admin)

The answers of anonymous polls are never sent by Telegram.

When the vote counts change or the poll closes, the message has `payload.eventType = "poll-update"`, with these fields:

- `pollId`, `messageId` and `pollType`

- `closed`, `true` when the poll is closed

- `totalVoterCount`, and `results`, an array of `{ text, voterCount }`, one for each option

- `correctOptionIds`, for a quiz

- `poll`, the poll as sent by Telegram

Poll events are routed to the chat of the poll. RedBot remembers the polls it sent in memory: after a restart of Node-RED, the answers to the polls sent before go to the private chat of the voter, and their `poll-update` events are skipped. A `poll-answer` can answer a sender node with **Track** enabled (a poll sent with Track gets the answer), a `poll-update` never does. Poll events are not stored in **Mission Control**.

## Widget events

When a widget sent by the chatbot (with the `Widget node`, and _Widget can send queries to the bot_ enabled) calls `TelegramWidget.request(data)`, the message has `payload.type = "event"` and `payload.eventType = "widget-query"`, with these fields:

- `widgetQueryId`, the id of the query, to answer with the `Widget Answer node` within 15 seconds

- `data`, the text sent by the widget (1 to 64 bytes)

- `messageId`, the message with the widget, or `inlineMessageId` for a widget sent via inline mode

- `widgetId`, for a shared widget

- `shared`, `true` when the query comes from a forwarded copy of a shared widget

- `queryType`, _data_ for a plain query, with `walletCard` when the widget asked for the user's TON wallet (`request(data, { wallet: true })`). TON wallet signatures and transactions have _sign_data_ (with `wallet` and `signData`) or _sent_transaction_ (with `wallet` and `msgHash`, to verify on-chain)

- `chatInstance` and `chatType`, as sent by Telegram

A query from a forwarded shared widget, or from a widget sent via inline mode, has no chat: it goes to the private chat of the user who tapped the widget.

If the flow doesn't answer a query within 12 seconds, RedBot answers it with no data and logs a warning. A `widget-query` never answers a sender node with **Track** enabled, and widget queries are not stored in **Mission Control**.

RedBot subscribes to `widget_query` and `shared_widget_query` when it starts polling or sets the webhook: after upgrading, redeploy the flow to refresh an existing webhook subscription.
