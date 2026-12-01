
The `Widget node` sends an interactive **widget** to a **Telegram** chat: a small HTML document, with its CSS and JavaScript, that Telegram renders inside the chat bubble. A widget can show some state (a score, a counter, an order status) and, with the `TelegramWidget.request()` JavaScript method, send data to the chatbot. To learn more about Telegram widgets [read here](https://core.telegram.org/bots/widgets).

> In production Telegram allows widgets only in the **private chat with the bot**. Groups, forwards and inline mode work only on the Telegram test server, and widgets can never be posted in channels.

The node has three modes.

## Send a new widget

- **HTML**: one self-contained document with inline CSS and JavaScript, up to 32768 bytes and up to 4096 bytes once compressed (the editor shows both sizes while typing). A widget runs in a sandbox: it can't load anything from the network, no external scripts, stylesheets, fonts or images, so a CSS framework like Tailwind must be inlined

- **Width** and **Height**: in pixels, empty for automatic. Telegram keeps the height between 50 and 600 pixels

- **Widget can send queries to the bot**: allows the widget to call `TelegramWidget.request()`

- **Shared**: the widget gets an id and a single state for all its copies (the message, its forwards and the copies sent again by id). The id is stored in the chat context as `{{widgetId}}`

- **Public data** and **Chat data**: the state of the widget, see below

- **Caption**: an optional caption, up to 1024 characters

A new `Widget node` starts with an example, with queries enabled: a card styled with Tailwind CSS classes (inlined), in light and dark theme, with a button that sends `{"action":"hello","value":42}` to the chatbot and shows the answer.

The HTML is **not templated**, a widget's JavaScript can contain `{{`. The dynamic content goes in the public and chat data, which support chat context templating, for example `{"count": {{count}}}`.

When a widget is sent, the id of its message is stored in the chat context as `{{widgetMessageId}}` (also in `{{outboundMessageId}}`).

## Send a shared widget again

Sends again a shared widget by its **Widget ID** (for example `{{widgetId}}`), with its own **Chat data** and **Caption**. The code, the size and the public data are the ones of the shared widget.

## Update the widget data

Changes the state of a widget without sending a new message (the message is not marked as edited). The code of a widget can't be changed.

- **A widget message**: the public data and the chat data of a message, by **Message ID** (for example `{{widgetMessageId}}`)

- **A shared widget, everywhere**: the public data of a shared widget, by **Widget ID**, in all the messages and forwards that show it. **Refresh** sets how often (from 5 to 3600 seconds, 30 by default) the open copies fetch the new data

When the message id or the widget id are empty, they are taken from `msg.payload` or, in reply to a `widget-query` event, from the widget that sent the query (even if an upstream `Function node` replaced the `msg.payload`).

## Public data and chat data

The state of a widget is text, up to 1024 bytes each, usually JSON. Objects passed in `msg.payload` are sent as JSON.

- **Public data**: the same for everyone who sees the widget. For a shared widget, it's the same in all its copies

- **Chat data**: the state of a single message in a single chat, not carried by forwards

In the widget's JavaScript they are `TelegramWidget.publicData` and `TelegramWidget.chatData` (text or `null`, to be parsed with `JSON.parse`). The widget is notified of a change with the `publicDataChanged` and `chatDataChanged` events.

## Queries

A widget sent with _Widget can send queries to the bot_ can call `TelegramWidget.request(data)` with a text of 1 to 64 bytes:

```html
<button id="like">Like</button>
<script>
  document.querySelector('#like').addEventListener('click', function() {
    TelegramWidget.request('like').then(function(answer) {
      // answer.result is the answer of the Widget Answer node, null if none
    });
  });
</script>
```

The query arrives on the event output of the [Telegram Receiver node](https://app.notion.com/p/4132ce6c78dc4dbbab0fe9eb7e1c3c9b) as a `widget-query` event, with the text in `msg.payload.data`. Every query must be answered within 15 seconds with the `Widget Answer node`.

A typical flow: the [Rules node](https://app.notion.com/p/4113636f565d4ff4af08bc61a644206b) routes the `widget-query` events (rule _Message is event … Widget query_) to a `Function node` that computes the new state, then to a `Widget Answer node` (the answer to the widget that asked) and to a `Widget node` in _Update the widget data_ mode (the new state for everyone).

An example flow, a shared counter, is in the RedBot repository: `docs/examples/telegram-widget-counter.json`.

## Using `msg.payload`

In the upstream `Function node`

```javascript
msg.payload = {
  html: '<div id="count"></div><script>...</script>',
  publicData: { count: 0 },
  caption: 'Counter'
};
return msg;
```

Available parameters for the `msg.payload`, used when the field is empty in the editor

| Name            | Type             | Description                                                                                        |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------------- |
| html            | string           | _Send a new widget_: the HTML of the widget                                                        |
| width           | integer          | _Send a new widget_: the width in pixels, 0 for automatic                                          |
| height          | integer          | _Send a new widget_: the height in pixels, 0 for automatic                                         |
| publicData      | string or object | The public data, up to 1024 bytes                                                                  |
| chatData        | string or object | The chat data, up to 1024 bytes                                                                    |
| caption         | string           | The caption, up to 1024 characters                                                                 |
| widgetId        | string           | _Send a shared widget again_ and _Update the widget data_ of a shared widget: the id of the widget |
| widgetMessageId | integer          | _Update the widget data_ of a widget message: the id of the message                                |
| inlineMessageId | string           | _Update the widget data_ of a widget sent via inline mode                                          |
| cacheTime       | integer          | _Update the widget data_ of a shared widget: the refresh period in seconds, from 5 to 3600         |

The widget supports the Telegram params _Silent_, _Allow paid broadcast_, _Reply to message_, _Message effect_, _Parse Mode_ (for the caption) and _Show caption above media_ of the [Params node](https://app.notion.com/p/d8b27db3949c475184923af913563833). Telegram protects every widget by itself, _Protect content_ doesn't apply.

## Troubleshooting

- `INPUT_MEDIA_WIDGET_TOO_LARGE`: the HTML is over 32768 bytes or over 4096 bytes once compressed. The node checks both before sending

- `INPUT_MEDIA_WIDGET_DATA_TOO_LARGE`: the public or chat data is over 1024 bytes

- `INPUT_MEDIA_WIDGET_NOT_ALLOWED`: Telegram refused the widget. In production widgets can be sent only to the private chat with the bot. Telegram is rolling out widgets in steps: if the chat is private, widgets may not be enabled for the bot yet

- The query of the widget fails with `TIMEOUT`: the flow didn't answer it, wire a `Widget Answer node` to the `widget-query` events
