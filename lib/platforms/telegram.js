const _ = require('lodash');
const validators = require('../helpers/validators');
const dayjs = require('dayjs');

const mime = require('mime-types');

const { ChatExpress } = require('chat-platform');

// node-telegram-bot-api v2: `Api` is the raw Bot API client (one method per Bot API method, a single
// params object each), `longPoll` the getUpdates generator. RedBot does not use the library `Bot`
// dispatcher: updates are routed by dispatchUpdate(), shared by the webhook route and the polling loop
const { Api, InputFile, longPoll } = require('node-telegram-bot-api');
const fetch = require('node-fetch');
const utils = require('../../lib/helpers/utils');
const helpers = require('../../lib/helpers/regexps');

const {
  getMessageId,
  when,
  params
} = require('../../lib/helpers/utils');

// set the messageId in a returning payload
const setMessageId = (message, messageId) => ({
  ...message,
  payload: {
    ...message.payload,
    messageId
  }
});

const TELEGRAM_API_ROOT = 'https://api.telegram.org';
const SHIPPING_NOT_AVAILABLE = 'Sorry, shipping to this address is not available';
// currency code of Telegram Stars
const STARS_CURRENCY = 'XTR';
// Telegram wants amounts as integers in the currency's smallest unit; these are the currencies that
// don't have two decimals (https://core.telegram.org/bots/payments/currencies.json), Stars are whole
const CURRENCY_EXPONENTS = {
  [STARS_CURRENCY]: 0,
  CLP: 0, ISK: 0, JPY: 0, KRW: 0, PYG: 0, UGX: 0, VND: 0,
  BHD: 3, IQD: 3, JOD: 3
};
// round, don't truncate: 19.99 * 100 is 1998.9999999999998 in floating point
const toMinorUnits = (amount, currency) => {
  const exponent = CURRENCY_EXPONENTS[currency] != null ? CURRENCY_EXPONENTS[currency] : 2;
  return Math.round(parseFloat(amount) * Math.pow(10, exponent));
};
// long polling timeout, in seconds
const POLLING_TIMEOUT = 10;

// Polls sent by the bot, by poll id. A poll_answer or a poll update carries only the poll id, the chat the
// poll was sent to is recovered from here (see ADR-0007). In memory and per bot: lost on restart
const POLL_REGISTRY_MAX_SIZE = 5000;
// keep a closing poll a bit longer, the closing poll update arrives at (or slightly after) the closing time
const POLL_CLOSING_GRACE = 60 * 60 * 1000;

const pollRegistry = options => {
  if (options.polls == null) {
    options.polls = new Map();
  }
  return options.polls;
};

const registerPoll = (options, poll) => {
  const polls = pollRegistry(options);
  const now = Date.now();
  polls.forEach((entry, pollId) => {
    if (entry.expiresAt <= now) {
      polls.delete(pollId);
    }
  });
  // a Map iterates in insertion order: evict the oldest polls first
  while (polls.size >= POLL_REGISTRY_MAX_SIZE) {
    polls.delete(polls.keys().next().value);
  }
  polls.set(poll.pollId, poll);
};

const getRegisteredPoll = (options, pollId) => {
  const polls = pollRegistry(options);
  const entry = polls.get(pollId);
  if (entry != null && entry.expiresAt <= Date.now()) {
    polls.delete(pollId);
    return null;
  }
  return entry;
};

// when the poll closes by itself, Infinity if it stays open until stopped
const pollExpiresAt = payload => {
  if (_.isNumber(payload.openPeriod)) {
    return Date.now() + payload.openPeriod * 1000 + POLL_CLOSING_GRACE;
  } else if (_.isNumber(payload.closeDate)) {
    return payload.closeDate * 1000 + POLL_CLOSING_GRACE;
  }
  return Infinity;
};

// A widget query must be answered within 15 seconds, otherwise the widget's request() is rejected and the
// widget can't send another one meanwhile. When the flow doesn't answer in time (no Widget Answer node, an
// error in the flow) the platform answers with no data (see ADR-0008)
const WIDGET_QUERY_DEADLINE = 12 * 1000;

// widget queries received and not answered yet, by query id (the value is the deadline timer)
const pendingWidgetQueries = options => {
  if (options.widgetQueries == null) {
    options.widgetQueries = new Map();
  }
  return options.widgetQueries;
};

// true if the query was pending: it's not anymore and its deadline timer is cancelled
const takePendingWidgetQuery = (options, queryId) => {
  const queries = pendingWidgetQueries(options);
  if (!queries.has(queryId)) {
    return false;
  }
  clearTimeout(queries.get(queryId));
  queries.delete(queryId);
  return true;
};

const clearPendingWidgetQueries = options => {
  if (options.widgetQueries != null) {
    options.widgetQueries.forEach(timer => clearTimeout(timer));
    options.widgetQueries.clear();
  }
};

// editing a widget with the data it already has fails, nothing changed: not an error
const isNotModifiedError = error => error != null
  && /message is not modified/i.test(error.description || error.message || String(error));

// INPUT_MEDIA_WIDGET_NOT_ALLOWED says nothing about why: add where widgets can be sent (Bot API 10.4).
// Other errors are returned as they are
const widgetNotAllowedError = (error, chatId) => {
  const description = error != null ? (error.description || error.message || String(error)) : '';
  if (!/INPUT_MEDIA_WIDGET_NOT_ALLOWED/.test(description)) {
    return error;
  }
  // private chats have the positive id of the user, groups and channels a negative one
  const chat = Number(chatId) < 0
    ? `chat ${chatId} is a group or a channel`
    : `chat ${chatId} looks like a private chat, so Telegram may not have enabled widgets for this bot or user yet`;
  return new Error(`Telegram refused the widget (${description}): in production widgets can be sent only to`
    + ` the private chat with the bot, ${chat}`);
};

// a bare string is a file_id or a URL; bytes must be wrapped in an InputFile, the library does not
// detect a Buffer (it would JSON-serialize it) nor sniff its type, so pass filename and content type
const toInputFile = (content, filename, contentType) => {
  if (!(content instanceof Uint8Array)) {
    return content;
  }
  const meta = {};
  if (!_.isEmpty(filename)) {
    meta.filename = filename;
  }
  const type = !_.isEmpty(contentType) ? contentType : (!_.isEmpty(filename) ? mime.lookup(filename) : null);
  if (_.isString(type)) {
    meta.contentType = type;
  }
  return new InputFile(content, meta);
};

// the reply_parameters of a message, if the "reply to message" param is set
const replyParameters = (message, param) =>
  param('replyToMessage', false) ? { message_id: getMessageId(message) } : undefined;

// link_preview_options replaced disable_web_page_preview in Bot API 7.0
const linkPreviewOptions = param =>
  param('disableWebPagePreview', false) ? { is_disabled: true } : undefined;

const MESSAGE_MAX_SIZE = 4096;
// rich messages support a much larger payload than regular messages
// (up to 32768 UTF-8 bytes / 500 top-level blocks)
const MESSAGE_RICH_MAX_SIZE = 32768;

// Telegram's default subscription omits reactions; retain every other default update.
const ALLOWED_UPDATES = [
  'message', 'edited_message', 'channel_post', 'edited_channel_post',
  'business_connection', 'business_message', 'edited_business_message',
  'deleted_business_messages', 'guest_message',
  'message_reaction', 'message_reaction_count',
  'inline_query', 'chosen_inline_result', 'callback_query',
  'shipping_query', 'pre_checkout_query', 'purchased_paid_media',
  'widget_query', 'shared_widget_query',
  'poll', 'poll_answer', 'my_chat_member', 'chat_join_request',
  'chat_boost', 'removed_chat_boost', 'managed_bot', 'subscription',
  'stopped_message_generation'
];

const Telegram = new ChatExpress({
  color: '#336699',
  transport: 'telegram',
  transportDescription: 'Telegram',
  relaxChatId: true, // sometimes chatId is not necessary (for example inline_query_id)
  chatIdKey: function(payload) {
    return payload.chat != null ? payload.chat.id : null;
  },
  userIdKey: function(payload) {
    if (payload.from != null) {
      return payload.from.id;
    }
    if (payload._reactionEventType != null) {
      // anonymous reactions fall back to the chat's regular userId
      return payload.user != null ? payload.user.id : null;
    }
    return null;
  },
  messageIdKey: function(payload) {
    return payload.message_id;
  },
  tsKey: function(payload) {
    return dayjs.unix(payload.date).toISOString();
  },
  type: function() {
    // todo remove this
  },
  language: function(payload) {
    if (payload == null) {
      return null;
    }
    // reactions carry the reactor in `user` instead of `from`
    const sender = payload.from != null ? payload.from : payload.user;
    return sender != null ? sender.language_code : null;
  },
  onStop: async function() {
    const options = this.getOptions();
    const connector = options.connector;
    // the pending widget queries are left to expire, a stopped bot can't answer them
    clearPendingWidgetQueries(options);
    if (connector == null) {
      return;
    }
    if (options.connectMode === 'webHook') {
      // cancel the web hook on stop
      try {
        await connector.deleteWebhook();
      } catch(e) {
        // nothing to do, the bot is stopping anyway
      }
    } else if (options.pollingLoop != null) {
      // stop polling and wait for the loop to confirm the handled updates, so they are not
      // delivered again on the next start (and two pollers never overlap on redeploy)
      options.pollingLoop.controller.abort();
      await options.pollingLoop.done;
      options.pollingLoop = null;
    }
    options.connector = null;
  },
  onStart: async function() {
    const options = this.getOptions();
    if (options.connectMode === 'webHook') {
      options.connector = new Api(options.token);
      return options.connector.setWebhook({ url: options.webHook, allowed_updates: ALLOWED_UPDATES });
    } else if (options.connectMode === 'polling') {
      options.connector = new Api(options.token);
      // getUpdates does not work while a webhook is set (i.e. switching from webhook to polling). Not fatal:
      // if Telegram is not reachable yet, the polling loop keeps retrying (and reports a webhook still set)
      try {
        await options.connector.deleteWebhook();
      } catch(error) {
        this.warn('Unable to remove the Telegram webhook: ' + errorMessage(error));
      }
      options.pollingLoop = startPolling(this, options.connector);
      return true;
    } else {
      throw 'Unkown connection mode';
    }
  },
  routes: {
    '/redbot/telegram/test': function(req, res) {
      res.send('ok');
    },
    '/redbot/telegram': function(req, res) {
      if (req.body != null) {
        dispatchUpdate.call(this, req.body);
      }
      res.send({ status: 'ok' });
    }
  },
  multiWebHook: true,
  webHookScheme: function() {
    const { connectMode, webHook } = this.getOptions();
    // if polling return the base link, if not extract the subpath after /redbot/telegram/
    if (connectMode === 'webHook') {
      const match = (webHook || '').match(/\/redbot\/telegram\/(.*)$/);
      return match != null ? match[1] : '';
    }
    return '';
  }
});

// Route a raw Telegram update to the chat server, shared by the webhook route and the polling loop
function dispatchUpdate(update) {
  if (update.message != null) {
    this.receive(update.message);
  } else if (update.edited_message != null) {
    update.edited_message._edited = true;
    this.receive(update.edited_message);
  } else if (update.channel_post != null) {
    this.receive(update.channel_post);
  } else if (update.edited_channel_post != null) {
    update.edited_channel_post._edited = true;
    this.receive(update.edited_channel_post);
  } else if (update.message_reaction != null) {
    handleReaction.call(this, update.message_reaction, 'reaction');
  } else if (update.message_reaction_count != null) {
    handleReaction.call(this, update.message_reaction_count, 'reaction-count');
  } else if (update.callback_query != null) {
    handleCallbackQuery.call(this, update.callback_query);
  } else if (update.inline_query != null) {
    handleInlineQuery.call(this, update.inline_query);
  } else if (update.pre_checkout_query != null) {
    handlePreCheckoutQuery.call(this, update.pre_checkout_query);
  } else if (update.shipping_query != null) {
    handleShippingQuery.call(this, update.shipping_query);
  } else if (update.poll_answer != null) {
    handlePollAnswer.call(this, update.poll_answer);
  } else if (update.poll != null) {
    handlePollUpdate.call(this, update.poll);
  } else if (update.widget_query != null) {
    handleWidgetQuery.call(this, update.widget_query, false);
  } else if (update.shared_widget_query != null) {
    handleWidgetQuery.call(this, update.shared_widget_query, true);
  }
}

const errorMessage = error => error != null && error.message != null ? error.message : String(error);

// Long-poll getUpdates in the background until the returned controller is aborted, `done` resolves
// once the loop has exited (after confirming the handled updates to Telegram)
function startPolling(chatServer, api) {
  const controller = new AbortController();
  const done = (async () => {
    try {
      const updates = longPoll(
        api,
        {
          timeout: POLLING_TIMEOUT,
          allowedUpdates: ALLOWED_UPDATES,
          // transient errors (network, 5xx, 429, 409 conflicts): the loop waits and resumes
          onError: error => chatServer.warn('Telegram polling error: ' + errorMessage(error))
        },
        controller.signal
      );
      for await (const update of updates) {
        try {
          dispatchUpdate.call(chatServer, update);
        } catch(e) {
          chatServer.error(e);
        }
      }
    } catch(error) {
      if (!controller.signal.aborted) {
        chatServer.error('Telegram polling stopped: ' + errorMessage(error));
      }
    }
  })();
  return { controller, done };
}

function handleReaction(botMsg, eventType) {
  this.receive({ ...botMsg, _reactionEventType: eventType });
}

function handleInlineQuery(botMsg) {
  botMsg.inlineQueryId = botMsg.id;
  delete botMsg.id;
  this.receive(botMsg);
}

function handleCallbackQuery(botMsg) {
  this.callbackQuery(botMsg);
}

function handlePreCheckoutQuery(botMsg) {
  const chatServer = this;
  const connector = this.getOptions().connector;
  connector.answerPreCheckoutQuery({ pre_checkout_query_id: botMsg.id, ok: true })
    .then(
      function() {},
      function() {
        chatServer.error('Error on .answerPreCheckoutQuery(), checkout: ' + botMsg.id);
      }
    );
}

function handleShippingQuery(botMsg) {
  this.receive({
    from: botMsg.from,
    shipping_query_id: botMsg.id,
    invoice_payload: botMsg.invoice_payload,
    shipping_address: botMsg.shipping_address
  });
}

// Telegram sends answers only for non-anonymous polls sent by the bot, the answer has no chat: take it
// from the registry. If the poll is unknown (i.e. sent before a restart) fall back to the voter, which is
// the right chat for a poll sent in a private chat. The poll event is kept in `_pollEvent` and not in
// `poll`, which is how a poll message is detected
function handlePollAnswer(answer) {
  const registered = getRegisteredPoll(this.getOptions(), answer.poll_id);
  // when a chat votes (i.e. an anonymous admin) `user` is a placeholder, not the voter
  const voter = answer.voter_chat == null ? answer.user : null;
  let chatId = null;
  if (registered != null) {
    chatId = registered.chatId;
  } else if (voter != null) {
    chatId = voter.id;
  }
  if (chatId == null) {
    this.warn('Unable to find the chat of the answer to poll ' + answer.poll_id + ', the answer is skipped');
    return;
  }
  this.receive({
    chat: { id: chatId },
    from: voter,
    message_id: registered != null ? registered.messageId : null,
    date: dayjs().unix(),
    _pollEvent: { type: 'poll-answer', answer, registered }
  });
}

// Telegram sends the new state of the polls sent by the bot (and of manually stopped polls), without
// the chat: polls not in the registry can't be routed to a chat and are skipped
function handlePollUpdate(poll) {
  const options = this.getOptions();
  const registered = getRegisteredPoll(options, poll.id);
  if (registered == null) {
    return;
  }
  // options can be added by users after the poll is sent
  registered.options = _.map(poll.options, 'text');
  if (poll.is_closed) {
    pollRegistry(options).delete(poll.id);
  }
  this.receive({
    chat: { id: registered.chatId },
    message_id: registered.messageId,
    date: dayjs().unix(),
    _pollEvent: { type: 'poll-update', poll, registered }
  });
}

// A widget called TelegramWidget.request(). The query of an original message carries the chat (unless the
// message was sent via inline mode), the query of a forwarded shared widget only the user: without a chat
// the query goes to the private chat with the user, the only chat widgets work in, in production.
// The query must be answered by the flow (Widget Answer node), if not the platform answers it with no data
// before Telegram's deadline (see ADR-0008)
function handleWidgetQuery(query, shared) {
  const chatServer = this;
  const queries = pendingWidgetQueries(this.getOptions());
  const timer = setTimeout(async () => {
    queries.delete(query.id);
    const connector = chatServer.getOptions().connector;
    if (connector == null) {
      return;
    }
    chatServer.warn(`Widget query ${query.id} not answered in ${WIDGET_QUERY_DEADLINE / 1000}s, answered with`
      + ' no data: answer the "widget-query" event with the Widget Answer node');
    try {
      await connector.answerWidgetQuery({ widget_query_id: query.id });
    } catch(error) {
      chatServer.warn(`Unable to answer widget query ${query.id}: ${errorMessage(error)}`);
    }
  }, WIDGET_QUERY_DEADLINE);
  // a pending query must not keep the process alive
  if (_.isFunction(timer.unref)) {
    timer.unref();
  }
  queries.set(query.id, timer);

  this.receive({
    chat: { id: query.chat != null ? query.chat.id : query.from.id },
    from: query.from,
    message_id: query.message_id,
    date: dayjs().unix(),
    // like inlineQueryId these reach msg.originalMessage, where the Widget Answer node and the Widget node
    // (to update the widget data) find them even if the flow replaced msg.payload
    widgetQueryId: query.id,
    widgetId: query.widget_id,
    inlineMessageId: query.inline_message_id,
    _widgetQuery: { query, shared }
  });
}

// mark edited messages so downstream nodes can distinguish them
Telegram.in(function(message) {
  if (message.originalMessage._edited === true) {
    message.payload.edited = true;
  }
  return Promise.resolve(message);
});

// propagate generic Telegram metadata fields (reply, forwarding, topics, business)
Telegram.in(function(message) {
  const botMsg = message.originalMessage;
  if (botMsg.reply_to_message != null) {
    message.payload.replyToMessage = botMsg.reply_to_message;
  }
  if (botMsg.forward_origin != null) {
    message.payload.forwardOrigin = botMsg.forward_origin;
  }
  if (botMsg.message_thread_id != null) {
    message.payload.messageThreadId = botMsg.message_thread_id;
  }
  if (botMsg.business_connection_id != null) {
    message.payload.businessConnectionId = botMsg.business_connection_id;
  }
  return Promise.resolve(message);
});

// expose Telegram reactions on the receiver's event output
Telegram.in(function(message) {
  const botMsg = message.originalMessage;
  if (botMsg._reactionEventType === 'reaction') {
    message.payload.type = 'event';
    message.payload.eventType = 'reaction';
    message.payload.messageId = botMsg.message_id;
    message.payload.oldReaction = botMsg.old_reaction;
    message.payload.newReaction = botMsg.new_reaction;
    if (botMsg.user != null) {
      message.payload.actor = botMsg.user;
    } else if (botMsg.actor_chat != null) {
      message.payload.actorChat = botMsg.actor_chat;
    }
  } else if (botMsg._reactionEventType === 'reaction-count') {
    message.payload.type = 'event';
    message.payload.eventType = 'reaction-count';
    message.payload.messageId = botMsg.message_id;
    message.payload.reactions = botMsg.reactions;
  }
  return Promise.resolve(message);
});

// expose poll answers and poll state changes on the receiver's event output
Telegram.in(function(message) {
  const pollEvent = message.originalMessage._pollEvent;
  if (pollEvent == null) {
    return Promise.resolve(message);
  }
  const { registered } = pollEvent;
  message.payload.type = 'event';
  message.payload.eventType = pollEvent.type;
  if (registered != null) {
    message.payload.messageId = registered.messageId;
  }

  if (pollEvent.type === 'poll-answer') {
    const { answer } = pollEvent;
    const optionIds = _.isArray(answer.option_ids) ? answer.option_ids : [];
    message.payload.pollId = answer.poll_id;
    message.payload.optionIds = optionIds;
    message.payload.optionPersistentIds = answer.option_persistent_ids;
    // the user retracted the vote
    message.payload.retracted = _.isEmpty(optionIds);
    if (answer.voter_chat != null) {
      message.payload.voterChat = answer.voter_chat;
    } else {
      message.payload.voter = answer.user;
    }
    if (registered != null) {
      message.payload.pollType = registered.pollType;
      message.payload.options = optionIds.map(optionId => registered.options[optionId]);
      // a quiz answer is correct when it selects all and only the correct options
      if (registered.pollType === 'quiz' && !_.isEmpty(registered.correctOptionIds) && !_.isEmpty(optionIds)) {
        message.payload.correct = _.isEqual(_.sortBy(optionIds), _.sortBy(registered.correctOptionIds));
      }
    }
  } else if (pollEvent.type === 'poll-update') {
    const { poll } = pollEvent;
    message.payload.pollId = poll.id;
    message.payload.pollType = poll.type;
    message.payload.closed = poll.is_closed === true;
    message.payload.totalVoterCount = poll.total_voter_count;
    message.payload.results = _.map(poll.options, option => ({ text: option.text, voterCount: option.voter_count }));
    if (poll.correct_option_ids != null) {
      message.payload.correctOptionIds = poll.correct_option_ids;
    }
    message.payload.poll = poll;
  }
  return Promise.resolve(message);
});

// expose the widget queries on the receiver's event output
Telegram.in(function(message) {
  const widgetQuery = message.originalMessage._widgetQuery;
  if (widgetQuery == null) {
    return Promise.resolve(message);
  }
  const { query, shared } = widgetQuery;
  // plain requests may come without a type
  const queryType = query.type != null ? query.type : {};
  message.payload.type = 'event';
  message.payload.eventType = 'widget-query';
  message.payload.widgetQueryId = query.id;
  message.payload.data = query.data;
  // true when the query comes from a forwarded copy of a shared widget
  message.payload.shared = shared;
  message.payload.queryType = queryType.type != null ? queryType.type : 'data';
  message.payload.widgetId = query.widget_id != null ? query.widget_id : null;
  if (query.message_id != null) {
    message.payload.messageId = query.message_id;
  }
  if (query.inline_message_id != null) {
    message.payload.inlineMessageId = query.inline_message_id;
  }
  if (query.chat_instance != null) {
    message.payload.chatInstance = query.chat_instance;
  }
  if (query.chat_type != null) {
    message.payload.chatType = query.chat_type;
  }
  // TON wallet requests (TelegramWidget.request(data, { wallet: true }), signed data, sent transactions)
  if (queryType.wallet_card != null) {
    message.payload.walletCard = queryType.wallet_card;
  }
  if (queryType.wallet != null) {
    message.payload.wallet = queryType.wallet;
  }
  if (queryType.sign_data != null) {
    message.payload.signData = queryType.sign_data;
  }
  if (queryType.msg_hash != null) {
    message.payload.msgHash = queryType.msg_hash;
  }
  return Promise.resolve(message);
});

// a message with a widget, i.e. a widget forwarded to the bot
Telegram.in(function(message) {
  const botMsg = message.originalMessage;
  if (botMsg.widget != null) {
    message.payload.type = 'widget';
    message.payload.content = botMsg.widget;
    if (botMsg.caption != null) {
      message.payload.caption = botMsg.caption;
    }
  }
  return Promise.resolve(message);
});

// detect new user in group
Telegram.in(function(message) {
  var botMsg = message.originalMessage;
  return new Promise(function(resolve) {
    if (_.isArray(botMsg.new_chat_members) && !_.isEmpty(botMsg.new_chat_members)) {
      message.payload.newUsers = botMsg.new_chat_members;
      message.payload.type = 'event';
      message.payload.eventType = 'new-user';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

// detect user leaving group
Telegram.in(function(message) {
  var botMsg = message.originalMessage;
  return new Promise(function(resolve) {
    if (botMsg.left_chat_member != null) {
      message.payload.leftUser = botMsg.left_chat_member;
      message.payload.type = 'event';
      message.payload.eventType = 'user-left';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

// detect dice
Telegram.in(function(message) {
  var botMsg = message.originalMessage;
  return new Promise(function(resolve) {
    if (botMsg.dice != null) {
      message.payload.content = botMsg.dice;
      message.payload.type = 'dice';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

// detect poll
Telegram.in(function(message) {
  var botMsg = message.originalMessage;
  return new Promise(function(resolve) {
    if (botMsg.poll != null) {
      message.payload.content = botMsg.poll;
      message.payload.type = 'poll';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

// detect venue (location with title/address)
Telegram.in(function(message) {
  var botMsg = message.originalMessage;
  return new Promise(function(resolve) {
    if (botMsg.venue != null) {
      message.payload.content = botMsg.venue;
      message.payload.type = 'venue';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

// detect inline query
Telegram.in(function(message) {
  return new Promise(function(resolve) {
    if (message.originalMessage.query != null) {
      message.payload.content = message.originalMessage.query;
      message.payload.type = 'inline-query';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

Telegram.in(function(message) {
  var chatServer = this;
  return new Promise(function(resolve, reject) {
    if (message.originalMessage.sticker != null) {
      chatServer.getFileUrl(message.originalMessage.sticker.file_id)
        .then(function(imageUrl) {
          return chatServer.request({ url: imageUrl });
        })
        .then(
          function(image) {
            message.payload.type = 'photo';
            message.payload.content = image;
            resolve(message);
          },
          function(err) {
            reject(err);
          }
        );
    } else {
      resolve(message);
    }
  });
});

Telegram.in(function(message) {
  return new Promise(function(resolve) {
    if (_.isString(message.originalMessage.text) && !_.isEmpty(message.originalMessage.text)) {
      message.payload.content = message.originalMessage.text;
      message.payload.type = 'message';
      if (helpers.isCommand(message.originalMessage.text)) {
        message.payload.arguments = message.originalMessage.text.split(' ').slice(1);
      }
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

Telegram.in(function(message) {
  var botMsg = message.originalMessage;
  return new Promise(function(resolve) {
    if (botMsg.location != null) {
      message.payload.content = botMsg.location;
      message.payload.type = 'location';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

Telegram.in(function(message) {
  var botMsg = message.originalMessage;
  return new Promise(function(resolve) {
    if (botMsg.contact != null) {
      message.payload.content = botMsg.contact;
      message.payload.type = 'contact';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

Telegram.in(function(message) {
  var botMsg = message.originalMessage;
  return new Promise(function(resolve) {
    if (botMsg.successful_payment != null) {
      message.payload.content = botMsg.successful_payment;
      message.payload.type = 'payment';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

Telegram.in(function(message) {

  var botMsg = message.originalMessage;
  return new Promise(function(resolve) {

    if (botMsg.shipping_query_id != null) {
      message.payload.shippingQueryId = botMsg.shipping_query_id;
      message.payload.payload = botMsg.payload;
      message.payload.shippingAddress = botMsg.shipping_address;
      message.payload.type = 'invoice-shipping';
      resolve(message);
    } else {
      resolve(message);
    }
  });
});

Telegram.in(async function(message) {
  const context = message.chat();
  const vars = {};

  const { firstName, lastName, username } =  await when(context.get('firstName', 'lastName', 'username')) || {};
  const from = message.originalMessage.from;
  if (from == null) {
    return message;
  }
  // only change if not defined
  if (_.isEmpty(firstName) && !_.isEmpty(from.first_name)) {
    vars.firstName = from.first_name;
  }
  if (_.isEmpty(lastName) && !_.isEmpty(from.last_name)) {
    vars.lastName = from.last_name;
  }
  if (_.isEmpty(username) && !_.isEmpty(from.username)) {
    vars.username = from.username;
  }
  // store back
  if (!_.isEmpty(vars)) {
    await when(context.set(vars))
  }

  return message;
});

Telegram.in(async function(message) {
  const options = this.getOptions();
  const skipMediaFiles = options.skipMediaFiles === true;
  const botMsg = message.originalMessage;
  const chatServer = this;

  let type = null;
  let fileId = null;
  let duration = null;
  // download one of these binary types
  // note: order matters — animation arrives with a `document` sibling, so test it first
  if (botMsg.animation != null) {
    type = 'animation';
    fileId = botMsg.animation.file_id;
    duration = botMsg.animation.duration;
  } else if (botMsg.photo != null) {
    type = 'photo';
    fileId = _.last(botMsg.photo).file_id;
  } else if (botMsg.video != null) {
    type = 'video';
    fileId = botMsg.video.file_id;
  } else if (botMsg.voice != null) {
    type = 'audio';
    fileId = botMsg.voice.file_id;
    duration = botMsg.voice.duration;
  } else if (botMsg.audio != null) {
    type = 'audio-file';
    fileId = botMsg.audio.file_id;
    duration = botMsg.audio.duration;
  } else if (botMsg.document != null) {
    type = 'document';
    fileId = botMsg.document.file_id;
  } else if (botMsg.video_note != null) {
    type = 'video_note';
    fileId = botMsg.video_note.file_id;
    duration = botMsg.video_note.duration;
  }
  // if not one of these pass thru
  if (type != null) {
    // skip media files (for example for performance reason)
    if (skipMediaFiles) {
      // eslint-disable-next-line no-console
      console.log(`Skipped download file id (${fileId})`);
      return message;
    }
    message.payload.type = type;
    try {
      const path = await chatServer.getFileUrl(fileId);
      const buffer = await chatServer.downloadFile(path);
      message.payload.content = buffer;
      message.payload.caption = botMsg.caption;
      if (botMsg.caption_entities != null) {
        message.payload.captionEntities = botMsg.caption_entities;
      }
      message.payload.duration = duration;
      return message;
    } catch(e) {
      throw 'Error downloading photo.' + e;
    }
  }

  return message;
});

Telegram.out('photo', async function(message) {
  const connector = this.getOptions().connector;
  const param = params(message);
  const result = await connector.sendPhoto({
    chat_id: message.payload.chatId,
    photo: toInputFile(message.payload.content, message.payload.filename, message.payload.mimeType),
    caption: message.payload.caption,
    disable_notification: param('silent', false),
    parse_mode: param('parseMode', null),
    has_spoiler: param('hasSpoiler', false),
    protect_content: param('protectContent', false),
    show_caption_above_media: param('showCaptionAboveMedia', false),
    reply_parameters: replyParameters(message, param),
    message_effect_id: param('messageEffectId', null),
  });
  return setMessageId(message, result.message_id);
});

Telegram.out('video', async function(message) {
  const connector = this.getOptions().connector;
  const param = params(message);

  const result = await connector.sendVideo({
    chat_id: message.payload.chatId,
    video: toInputFile(message.payload.content, message.payload.filename, message.payload.mimeType),
    caption: message.payload.caption,
    disable_notification: param('silent', false),
    parse_mode: param('parseMode', null),
    has_spoiler: param('hasSpoiler', false),
    protect_content: param('protectContent', false),
    reply_parameters: replyParameters(message, param),
    message_effect_id: param('messageEffectId', null),
  });

  return setMessageId(message, result.message_id);
});

Telegram.out('document', async function(message) {
  const connector = this.getOptions().connector;
  const param = params(message);

  const result = await connector.sendDocument({
    chat_id: message.payload.chatId,
    // the filename is sent as is (with its extension), v2 does not sniff the type nor append an extension
    document: toInputFile(message.payload.content, message.payload.filename, message.payload.mimeType),
    caption: message.payload.caption,
    parse_mode: param('parseMode', null),
    disable_notification: param('silent', false),
    protect_content: param('protectContent', false),
    reply_parameters: replyParameters(message, param),
    message_effect_id: param('messageEffectId', null),
  });
  return setMessageId(message, result.message_id);
});

Telegram.out('audio', async function(message) {
  const connector = this.getOptions().connector;
  const param = params(message);

  const result = await connector.sendVoice({
    chat_id: message.payload.chatId,
    voice: toInputFile(message.payload.content, message.payload.filename, message.payload.mimeType),
    caption: message.payload.caption,
    parse_mode: param('parseMode', null),
    duration: message.payload.duration,
    disable_notification: param('silent', false),
    protect_content: param('protectContent', false),
    reply_parameters: replyParameters(message, param),
    message_effect_id: param('messageEffectId', null),
  });
  return setMessageId(message, result.message_id);
});

Telegram.out('telegram-reset-buttons', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const param = params(message);

  await connector.sendMessage({
    chat_id: message.payload.chatId,
    text: message.payload.content,
    reply_markup: { remove_keyboard: true },
    parse_mode: param('parseMode', null),
    link_preview_options: linkPreviewOptions(param),
    disable_notification: param('silent', false),
    reply_parameters: replyParameters(message, param),
    allow_paid_broadcast: param('allowPaidBroadcast', false),
    message_effect_id: param('messageEffectId', null),
  });
  return message;
});

Telegram.out('telegram-buttons', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const param = params(message);
  const chatServer = this;

  if (_.isEmpty(message.payload.content)) {
    throw 'Buttons node needs a non-empty message';
  }
  const keyboard = [[]];
  _.each(message.payload.buttons, button => {
    let json = null;
    switch(button.type) {
      case 'keyboardButton':
        json = { text: button.label };
        break;
      case 'newline':
        keyboard.push([]);
        break;
      default:
        chatServer.warn('Telegram is not able to handle this button type "' + button.type + '"');
    }
    if (json != null) {
      // add the button to the last row, if any
      keyboard[keyboard.length - 1].push(json);
    }
  });

  // finally send
  const result = await connector.sendMessage({
    chat_id: message.payload.chatId,
    text: message.payload.content,
    reply_markup: {
      keyboard: keyboard,
      resize_keyboard: true,
      one_time_keyboard: _.isBoolean(message.payload.oneTimeKeyboard) ? message.payload.oneTimeKeyboard : false,
      is_persistent: _.isBoolean(message.payload.isPersistent) ? message.payload.isPersistent : false,
      input_field_placeholder: !_.isEmpty(message.payload.placeholder) ? message.payload.placeholder : undefined
    },
    parse_mode: param('parseMode', null),
    link_preview_options: linkPreviewOptions(param),
    disable_notification: param('silent', false),
    reply_parameters: replyParameters(message, param),
    allow_paid_broadcast: param('allowPaidBroadcast', false),
    message_effect_id: param('messageEffectId', null),
  });
  return setMessageId(message, result.message_id);
});

Telegram.out('request', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const param = params(message);

  let keyboard = null;
  let defaultContent = null;
  if (message.payload.requestType === 'location') {
    defaultContent = 'Please share your position';
    keyboard = [
      [{
        text: !_.isEmpty(message.payload.label) ? message.payload.label : 'Send your position',
        request_location: true
      }]
    ];
  } else if (message.payload.requestType === 'phone-number') {
    defaultContent = 'Please share your phone number';
    keyboard = [
      [{
        text: !_.isEmpty(message.payload.label) ? message.payload.label : 'Send your phone number',
        request_contact: true
      }]
    ];
  }
  if (keyboard != null) {
    // Telegram rejects a message with an empty text
    const content = !_.isEmpty(message.payload.content) ? message.payload.content : defaultContent;
    const result = await connector.sendMessage({
      chat_id: message.payload.chatId,
      text: content,
      reply_markup: {
        keyboard: keyboard,
        resize_keyboard: true,
        one_time_keyboard: true
      },
      parse_mode: param('parseMode', null),
      link_preview_options: linkPreviewOptions(param),
      disable_notification: param('silent', false),
      reply_parameters: replyParameters(message, param),
      allow_paid_broadcast: param('allowPaidBroadcast', false),
      message_effect_id: param('messageEffectId', null),
    });
      return setMessageId(message, result.message_id);
  } else {
    throw 'Request type not supported';
  }
});

Telegram.out('inline-buttons', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const chatServer = this;
  const context = message.chat();
  const param = params(message);
  const modifyMessageId = param('modifyMessageId') || message.originalMessage.modifyMessageId; // for retro compatibility

  // create inline buttons, docs for this is https://core.telegram.org/bots/api#inlinekeyboardmarkup
  // create the first array of array
  const inlineKeyboard = [[]];
  const chatId = message.payload.chatId;
  // cycle through buttons, add new line at the end if flag
  message.payload.buttons.forEach(button => {
    let json = null;
    switch(button.type) {
      case 'url':
        json = {
          text: button.label,
          url: button.url
        };
        break;
      case 'postback':
        json = {
          text: button.label,
          callback_data: !_.isEmpty(button.value) ? button.value : button.label
        };
        break;
      case 'newline':
        inlineKeyboard.push([]);
        break;
      default:
        chatServer.warn('Telegram is not able to handle this button type "' + button.type + '"');
    }
    if (json != null) {
      // add the button to the last row, if any
      inlineKeyboard[inlineKeyboard.length - 1].push(json);
    }
  });

  // store the last buttons, this will be handled by the receiver
  if (options.lastInlineButtons == null) {
    options.lastInlineButtons = {};
  }
  options.lastInlineButtons[chatId] = message.payload.buttons;

  // send buttons or edit
  let result;
  if (modifyMessageId != null) {
    // change content of message
    await connector.editMessageText({
      chat_id: chatId,
      message_id: modifyMessageId,
      text: message.payload.content
    });
    // change buttons of message
    result = await connector.editMessageReplyMarkup({
      chat_id: chatId,
      message_id: modifyMessageId,
      reply_markup: { inline_keyboard: inlineKeyboard }
    });
  } else {
    // finally send
    result = await connector.sendMessage({
      chat_id: chatId,
      text: message.payload.content,
      reply_markup: { inline_keyboard: inlineKeyboard },
      parse_mode: param('parseMode', null),
      link_preview_options: linkPreviewOptions(param),
      disable_notification: param('silent', false),
      reply_parameters: replyParameters(message, param),
      allow_paid_broadcast: param('allowPaidBroadcast', false),
      message_effect_id: param('messageEffectId', null),
    });
  }
  // store message id
  await when(context.set({
    messageId: result.message_id,
    outboundMessageId: result.message_id
  }));

  return setMessageId(message, result.message_id);
});

Telegram.out(async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const param = params(message);
  const deleteMessageId = param('deleteMessageId');
  const stopPollMessageId = param('stopPollMessageId');

  if (stopPollMessageId) {
    // the closing poll update is routed by dispatchUpdate() and removes the poll from the registry
    await connector.stopPoll({
      chat_id: message.originalMessage.chatId,
      message_id: stopPollMessageId
    });
    message.payload = {};
  }
  if (deleteMessageId) {
    await connector.deleteMessage({
      chat_id: message.originalMessage.chatId,
      message_id: deleteMessageId
    });
    message.payload = {};
  }
  return message;
});

Telegram.out('message', async function(message) {
  const options = this.getOptions();
  const connector = options.connector ;
  const context = message.chat();
  const param = params(message);
  const modifyMessageId = param('modifyMessageId') || message.originalMessage.modifyMessageId; // for retro compatibility

  let content = message.payload.content;
  const richMessaging = param('richMessaging', false);

  let result = null;
  if (modifyMessageId != null) {
    result = await connector.editMessageText({
      chat_id: message.payload.chatId,
      message_id: modifyMessageId,
      text: content
    });
  } else if (richMessaging) {
    // rich messages allow a much larger payload, so chunk accordingly
    const chunks = utils.split(content, MESSAGE_RICH_MAX_SIZE);
    const parseMode = param('parseMode', null);
    for(let idx = 0; idx < chunks.length; idx++) {
      // InputRichMessage carries the formatting flavour: HTML or markdown
      const richMessage = parseMode === 'HTML'
        ? { html: chunks[idx] }
        : { markdown: chunks[idx] };
      result = await connector.sendRichMessage({
        chat_id: message.payload.chatId,
        rich_message: richMessage,
        disable_notification: param('silent', false),
        reply_parameters: replyParameters(message, param),
        protect_content: param('protectContent', false),
        allow_paid_broadcast: param('allowPaidBroadcast', false),
        message_effect_id: param('messageEffectId', null)
      });
    }
  } else {
    const chunks = utils.split(content, MESSAGE_MAX_SIZE);
    const hasSpoiler = param('hasSpoiler', false);
    for(let idx = 0; idx < chunks.length; idx++) {
      // simulate spoiler with entities — Telegram ignores parse_mode when entities are set,
      // so we drop it here to avoid the surprise of silently-stripped formatting
      let entities = undefined;
      if (hasSpoiler) {
        entities = [
          {
            offset: 0,
            length: chunks[idx].length,
            type: 'spoiler'
          }
        ];
      }
      result = await connector.sendMessage({
        chat_id: message.payload.chatId,
        text: chunks[idx],
        parse_mode: hasSpoiler ? undefined : param('parseMode', null),
        link_preview_options: linkPreviewOptions(param),
        disable_notification: param('silent', false),
        reply_parameters: replyParameters(message, param),
        protect_content: param('protectContent', false),
        allow_paid_broadcast: param('allowPaidBroadcast', false),
        message_effect_id: param('messageEffectId', null),
        entities
      });
    }
  }
  // store message id
  await when(context.set({
    messageId: result.message_id,
    outboundMessageId: result.message_id
  }));

  return setMessageId(message, result.message_id);
});

Telegram.out('action', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;

  await connector.sendChatAction({
    chat_id: message.payload.chatId,
    action: message.payload.waitingType != null ? message.payload.waitingType : 'typing'
  });
  return message;
});

Telegram.out('location', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const param = params(message);

  const result = await connector.sendLocation({
    ...message.payload.options,
    chat_id: message.payload.chatId,
    latitude: message.payload.content.latitude,
    longitude: message.payload.content.longitude,
    protect_content: param('protectContent', false),
    allow_paid_broadcast: param('allowPaidBroadcast', false),
    disable_notification: param('silent', false),
    message_effect_id: param('messageEffectId', null),
  });

  return setMessageId(message, result.message_id);
});

Telegram.out('inline-query-answer', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;

  const inlineQueryId = message.originalMessage.inlineQueryId;
  // do some checks
  if (_.isEmpty(inlineQueryId)) {
    throw 'Empty inlineQueryId';
  }
  if (!_.isArray(message.payload.content)) {
    throw 'Invalid inline query answer';
  }
  const inlineOptions = {};
  if (validators.integer(message.payload.caching)) {
    inlineOptions.cache_time = message.payload.caching;
  }
  if (validators.boolean(message.payload.personal)) {
    inlineOptions.is_personal = message.payload.personal;
  }

  await connector.answerInlineQuery({
    ...inlineOptions,
    inline_query_id: inlineQueryId,
    results: message.payload.content
  });

  return message;
});

Telegram.out('invoice', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const param = params(message);
  const currency = message.payload.currency;
  // Telegram Stars are paid inside Telegram: no payment provider, so no provider token
  const isStars = currency === STARS_CURRENCY;

  if (!isStars && _.isEmpty(options.providerToken)) {
    throw 'Missing providerToken in Telegram chatbot configuration, needed to send an invoice.';
  }

  const invoiceOptions = {
    protect_content: param('protectContent', false),
    start_parameter: message.payload.startParameter,
    message_effect_id: param('messageEffectId', null),
  };
  // payer data and flexible shipping are collected for the payment provider, Telegram ignores them for Stars
  if (!isStars) {
    invoiceOptions.provider_token = options.providerToken;
    invoiceOptions.need_name = message.payload.needName;
    invoiceOptions.need_phone_number = message.payload.needPhoneNumber;
    invoiceOptions.need_email = message.payload.needEmail;
    invoiceOptions.need_shipping_address = message.payload.needShippingAddress;
    invoiceOptions.is_flexible = message.payload.isFlexible;
  }
  const prices = _.map(message.payload.prices, price => ({
    label: price.label,
    amount: toMinorUnits(price.amount, currency)
  }));
  if (!_.isEmpty(message.payload.photoUrl)) {
    invoiceOptions.photo_url = message.payload.photoUrl;
    invoiceOptions.photo_width = message.payload.photoWidth;
    invoiceOptions.photo_height = message.payload.photoHeight;
  }

  const result = await connector.sendInvoice({
    ...invoiceOptions,
    chat_id: message.payload.chatId,
    title: message.payload.title,
    description: message.payload.description,
    payload: message.payload.payload,
    currency,
    prices
  });

  return setMessageId(message, result.message_id);
});

Telegram.out('invoice-shipping', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;

  const shippingOptions = _.map(message.payload.shippingOptions, function(shippingOption) {
    return {
      id: shippingOption.id,
      title: shippingOption.label,
      // a shipping query doesn't carry the invoice currency, assume two decimals
      prices: [{ label: shippingOption.id, amount: toMinorUnits(shippingOption.amount) }]
    };
  });
  const canShip = !_.isEmpty(shippingOptions);
  await connector.answerShippingQuery({
    shipping_query_id: message.payload.shippingQueryId,
    ok: canShip,
    // Telegram requires the shipping options when ok, an error message to show to the user when not ok
    shipping_options: canShip ? shippingOptions : undefined,
    error_message: canShip ? undefined : SHIPPING_NOT_AVAILABLE
  });
  return message;
});

Telegram.out('poll', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const context = message.chat();
  const param = params(message);
  const { payload } = message;
  const isQuiz = payload.pollType === 'quiz';
  // question_parse_mode only supports custom emoji, the parse mode param applies to explanation and description
  const parseMode = param('parseMode', null);
  const explanation = isQuiz && !_.isEmpty(payload.explanation) ? payload.explanation : undefined;
  const description = !_.isEmpty(payload.description) ? payload.description : undefined;

  const result = await connector.sendPoll({
    chat_id: payload.chatId,
    question: payload.question,
    options: _.map(payload.options, option => ({ text: option.text })),
    type: isQuiz ? 'quiz' : 'regular',
    is_anonymous: payload.isAnonymous,
    allows_multiple_answers: payload.allowsMultipleAnswers,
    allows_revoting: payload.allowsRevoting,
    shuffle_options: payload.shuffleOptions,
    // not supported by anonymous polls and quizzes
    allow_adding_options: !isQuiz && payload.isAnonymous === false ? payload.allowAddingOptions : undefined,
    hide_results_until_closes: payload.hideResultsUntilCloses,
    // channels only
    members_only: payload.membersOnly,
    country_codes: !_.isEmpty(payload.countryCodes) ? payload.countryCodes : undefined,
    correct_option_ids: isQuiz ? payload.correctOptionIds : undefined,
    explanation,
    explanation_parse_mode: explanation != null ? parseMode : undefined,
    description,
    description_parse_mode: description != null ? parseMode : undefined,
    open_period: payload.openPeriod,
    close_date: payload.closeDate,
    disable_notification: param('silent', false),
    protect_content: param('protectContent', false),
    allow_paid_broadcast: param('allowPaidBroadcast', false),
    reply_parameters: replyParameters(message, param),
    message_effect_id: param('messageEffectId', null),
  });

  const pollId = result.poll != null ? result.poll.id : null;
  if (pollId != null) {
    registerPoll(options, {
      pollId,
      chatId: payload.chatId,
      messageId: result.message_id,
      pollType: isQuiz ? 'quiz' : 'regular',
      options: _.map(payload.options, 'text'),
      correctOptionIds: isQuiz ? payload.correctOptionIds : null,
      expiresAt: pollExpiresAt(payload)
    });
  }
  // store the ids, i.e. to close the poll later with the stopPollMessageId param
  await when(context.set({
    messageId: result.message_id,
    outboundMessageId: result.message_id,
    pollId,
    pollMessageId: result.message_id
  }));

  return setMessageId({ ...message, payload: { ...payload, pollId } }, result.message_id);
});

// A widget (Bot API 10.4) is an HTML document rendered in the chat bubble, its state is in public_data and
// chat_data. A shared widget is a single object for all the messages and the forwards that show it: the
// first send returns its id, used to send it again (with its own chat_data) or to update its public_data
Telegram.out('widget', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const context = message.chat();
  const param = params(message);
  const { payload } = message;
  const caption = !_.isEmpty(payload.caption) ? payload.caption : null;
  // the flags are sent only when set. Telegram protects every widget by itself (it can't be forwarded in
  // production), protect_content is never sent
  const messageOptions = {
    chat_id: payload.chatId,
    chat_data: payload.chatData,
    caption,
    parse_mode: caption != null ? param('parseMode', null) : null,
    show_caption_above_media: caption != null && param('showCaptionAboveMedia', false) ? true : null,
    disable_notification: param('silent', false) === true ? true : null,
    allow_paid_broadcast: param('allowPaidBroadcast', false) === true ? true : null,
    message_effect_id: param('messageEffectId', null),
    reply_parameters: replyParameters(message, param)
  };

  let result;
  try {
    if (payload.widgetId != null) {
      result = await connector.sendSharedWidget({ ...messageOptions, widget_id: payload.widgetId });
    } else {
      result = await connector.sendWidget({
        ...messageOptions,
        html: payload.html,
        width: payload.width,
        height: payload.height,
        public_data: payload.publicData,
        allow_queries: payload.allowQueries === true ? true : null,
        is_shared: payload.isShared === true ? true : null
      });
    }
  } catch(error) {
    throw widgetNotAllowedError(error, payload.chatId);
  }
  // only shared widgets have an id
  const widgetId = result.widget != null && result.widget.id != null ? result.widget.id : payload.widgetId;

  // store the ids, i.e. to update the widget data later
  const vars = {
    messageId: result.message_id,
    outboundMessageId: result.message_id,
    widgetMessageId: result.message_id
  };
  if (widgetId != null) {
    vars.widgetId = widgetId;
  }
  await when(context.set(vars));

  return setMessageId({ ...message, payload: { ...payload, widgetId: widgetId != null ? widgetId : null } }, result.message_id);
});

// Change the state of a widget, silently: public_data and chat_data of a message (also of a message sent via
// inline mode) or the public_data of a shared widget, everywhere it's shown. The code can't be changed
Telegram.out('widget-data', async function(message) {
  const connector = this.getOptions().connector;
  const { payload } = message;
  try {
    if (payload.widgetId != null) {
      await connector.editSharedWidgetData({
        widget_id: payload.widgetId,
        public_data: payload.publicData,
        cache_time: payload.cacheTime
      });
    } else {
      await connector.editMessageWidgetData({
        chat_id: payload.inlineMessageId == null ? payload.chatId : null,
        message_id: payload.widgetMessageId,
        inline_message_id: payload.inlineMessageId,
        public_data: payload.publicData,
        chat_data: payload.chatData
      });
    }
  } catch(error) {
    if (!isNotModifiedError(error)) {
      throw error;
    }
  }
  return message;
});

// The answer is delivered only to the widget that sent the query (the result of its request()), it doesn't
// change the widget state
Telegram.out('widget-answer', async function(message) {
  const options = this.getOptions();
  const { payload } = message;
  // already answered (by the platform after the deadline or by the flow) or received before a restart
  if (!takePendingWidgetQuery(options, payload.widgetQueryId)) {
    this.warn(`Widget query ${payload.widgetQueryId} already answered or expired, the answer is skipped`);
    return message;
  }
  await options.connector.answerWidgetQuery({
    widget_query_id: payload.widgetQueryId,
    data: payload.data
  });
  return message;
});

Telegram.out('sticker', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const param = params(message);

  const result = await connector.sendSticker({
    chat_id: message.payload.chatId,
    // a sticker is either a file_id (string) or the file content
    sticker: toInputFile(message.payload.content, message.payload.filename, message.payload.mimeType),
    disable_notification: param('silent', false),
    reply_parameters: replyParameters(message, param),
    message_effect_id: param('messageEffectId', null),
  });

  return setMessageId(message, result.message_id);
});

Telegram.out('animation', async function(message) {
  const options = this.getOptions();
  const connector = options.connector;
  const param = params(message);

  const result = await connector.sendAnimation({
    chat_id: message.payload.chatId,
    animation: toInputFile(message.payload.content, message.payload.filename, message.payload.mimeType),
    disable_notification: param('silent', false),
    reply_parameters: replyParameters(message, param),
    message_effect_id: param('messageEffectId', null),
  });

  return setMessageId(message, result.message_id);
});

Telegram.mixin({
  downloadFile: async function (url, token) {
    const headers = token != null ? { Authorization: 'Bearer ' + token } : {};
    const response = await fetch(url, { headers });
    if (!response.ok) {
      throw new Error(`Failed to download file (${response.status} ${response.statusText})`);
    }
    return Buffer.from(await response.arrayBuffer());
  },
  // the download url of a file, valid for at least one hour
  getFileUrl: async function(fileId) {
    const { token, connector } = this.getOptions();
    const file = await connector.getFile({ file_id: fileId });
    return `${TELEGRAM_API_ROOT}/file/bot${token}/${file.file_path}`;
  },
  callbackQuery: function(botMsg) {
    var chatServer = this;
    var options = this.getOptions();
    var connector = options.connector;
    var chatId = botMsg.message.chat.id;
    var alert = false;
    var answer = null;
    if (options.lastInlineButtons != null && options.lastInlineButtons[chatId] != null) {
      // find the button with the right value, takes the answer and alert if any
      var button = _.find(options.lastInlineButtons[chatId], {value: botMsg.data});
      if (button != null) {
        answer = button.answer;
        alert = button.alert;
      }
      // do not remove from hash, the user could click again
    }
    // copy the "from" of the message containing user information, not chatbot detail
    botMsg.message.from = botMsg.from;
    // send answer back to client
    connector.answerCallbackQuery({ callback_query_id: botMsg.id, text: answer, show_alert: alert })
      .then(function() {
        // send through the message as usual
        botMsg.message.text = botMsg.data;
        chatServer.receive(botMsg.message);
      });
  }
});

const videoExtensions = ['.mp4', '.gif'];
const audioExtensions = ['.mp3'];
const documentExtensions = ['.pdf', '.gif', '.zip'];
const photoExtensions = ['.jpg', '.jpeg', '.png', '.gif'];

Telegram.registerMessageType('action', 'Action', 'Send an action message (like typing, ...)');
Telegram.registerMessageType('telegram-buttons', 'Buttons', 'Open keyboard buttons in the client');
Telegram.registerMessageType('command', 'Command', 'Detect command-like messages');
Telegram.registerMessageType('contact', 'Contact', 'Send a contact');
Telegram.registerMessageType('inline-buttons', 'Inline buttons', 'Send a message with inline buttons');
Telegram.registerMessageType('inline-query', 'Inline Query', 'Receives inline queries');
Telegram.registerMessageType('invoice', 'Invoice', 'Send a payment invoice');
Telegram.registerMessageType('invoice-shipping', 'Invoice Shipping Query', 'Define an invoice shipping option');
Telegram.registerMessageType('location', 'Location', 'Send a map location message');
Telegram.registerMessageType('message', 'Message', 'Send a plain text message');
Telegram.registerMessageType('payment', 'Payment', 'Payment received message');
Telegram.registerMessageType('request', 'Request', 'Trigger a request of location or contact');
Telegram.registerMessageType('sticker', 'Sticker', 'Send a sticker');
Telegram.registerMessageType(
  'animation',
  'Animation',
  'Send an animation',
  file => {
    if (!_.isEmpty(file.extension) && !videoExtensions.includes(file.extension.toLowerCase())) {
      return `Unsupported file format for video node "${file.filename}", allowed formats: ${videoExtensions.join(', ')}`;
    }
    if (file.size > (50 * 1024 * 1024)) {
      return 'Video is too large, max 50 Mb';
    }
    return null;
  }
);
Telegram.registerMessageType('event', 'Event', 'Event from platform');
Telegram.registerMessageType(
  'video',
  'Video',
  'Send video message',
  file => {
    if (!_.isEmpty(file.extension) && !videoExtensions.includes(file.extension.toLowerCase())) {
      return `Unsupported file format for video node "${file.filename}", allowed formats: ${videoExtensions.join(', ')}`;
    }
    if (file.size > (50 * 1024 * 1024)) {
      return 'Video is too large, max 50 Mb';
    }
    return null;
  }
);
Telegram.registerMessageType('video_note', 'Video Note', 'Video note (short video)');

Telegram.registerMessageType(
  'document',
  'Document',
  'Send a document or generic file',
  file => {
    if (!_.isEmpty(file.extension) && !documentExtensions.includes(file.extension.toLowerCase())) {
      return `Unsupported file format for document node "${file.filename}", allowed formats: ${documentExtensions.join(', ')}`;
    }
    return null;
  }
);
Telegram.registerMessageType(
  'audio',
  'Audio',
  'Send an audio message',
  file => {
    if (!_.isEmpty(file.extension) && !audioExtensions.includes(file.extension.toLowerCase())) {
      return `Unsupported file format for audio node "${file.filename}", allowed formats: ${audioExtensions.join(', ')}`;
    }
    return null;
  }
);
Telegram.registerMessageType(
  'photo',
  'Photo',
  'Send a photo message',
  file => {
    if (!_.isEmpty(file.extension) && !photoExtensions.includes(file.extension.toLowerCase())) {
      return `Unsupported file format for image node "${file.filename}", allowed formats: ${photoExtensions.join(', ')}`;
    }
  }
);

Telegram.registerParam(
  'replyToMessage',
  'boolean',
  { label: 'Reply to message', default: false }
);
Telegram.registerParam(
  'richMessaging',
  'boolean',
  {
    label: 'Rich Messaging',
    default: false,
    description: 'Send the message with sendRichMessage, allowing bots to send rich messages with highly structured text (tables, headings, code blocks, collapsible details) and a much larger payload (up to 32768 UTF-8 bytes) than regular messages'
  }
);
Telegram.registerParam(
  'allowPaidBroadcast',
  'boolean',
  { label: 'Allow paid broadcast', default: false, description: 'Allow up to 1000 messages per second in paid private channels' }
);
Telegram.registerParam(
  'hasSpoiler',
  'boolean',
  { label: 'Cover the text, video or photo with spolier animation', default: false }
);
Telegram.registerParam(
  'showCaptionAboveMedia',
  'boolean',
  { label: 'Show caption above media', default: false, description: 'Show the caption above the photo instead of below' }
);
Telegram.registerParam(
  'protectContent',
  'boolean',
  { label: 'Protects the contents of the sent message from forwarding and saving', default: false }
);
Telegram.registerParam(
  'messageEffectId',
  'select',
  {
    label: 'Message effect',
    default: null,
    description: 'Visual effect animation shown when the message is received (private chats only)',
    options: [
      { value: null, label: 'None' },
      { value: '5107584321108051014', label: '👍 Like' },
      { value: '5159385139981059251', label: '❤️ Heart' },
      { value: '5104841245755180586', label: '🔥 Fire' },
      { value: '5104858069142078462', label: '👎 Dislike' },
      { value: '5046509860389126442', label: '🎉 Party' },
      { value: '5046589136895476101', label: '💩 Poop' },
    ]
  }
);
Telegram.registerParam(
  'silent',
  'boolean',
  { label: 'Silent', default: false, description: 'Deliver the message silently' }
);
Telegram.registerParam(
  'modifyMessageId',
  'string',
  {
    label: 'Modify message',
    description: 'The id of the sent message to be modified',
    placeholder: 'Message Id',
    suggestions: [
      '{{outboundMessageId}}',
      '{{inboundMessageId}}'
    ]
  }
);
Telegram.registerParam(
  'parseMode',
  'select',
  {
    label: 'Parse Mode',
    default: 'Markdown',
    description: 'Parse message with HTML or Markdown',
    placeholder: 'Parse mode',
    options: [
      { value: '', label: 'Select parse mode'},
      { value: 'Markdown', label: 'Markdown'},
      { value: 'MarkdownV2', label: 'MarkdownV2'},
      { value: 'HTML', label: 'HTML' }
    ]
  }
);
Telegram.registerParam(
  'disableWebPagePreview',
  'boolean',
  { label: 'Disable web page preview', description: 'Disables link previews for links in this message' }
);
Telegram.registerParam(
  'stopPollMessageId',
  'string',
  {
    label: 'Stop poll',
    description: 'Close a poll given the id of the message that contains it',
    placeholder: 'Message Id',
    suggestions: [
      '{{pollMessageId}}',
      '{{outboundMessageId}}'
    ]
  }
);
Telegram.registerParam(
  'deleteMessageId',
  'string',
  {
    label: 'Delete Message',
    description: 'Delete a message given the message id',
    placeholder: 'Message Id',
    suggestions: [
      '{{outboundMessageId}}',
      '{{inboundMessageId}}'
    ]
  }
);

Telegram.registerMessageType('dice', 'Dice', 'Receive a dice/emoji animation');
Telegram.registerMessageType('poll', 'Poll', 'Send a poll or a quiz, receive a poll');
Telegram.registerMessageType('widget', 'Widget', 'Send an interactive HTML widget, receive a forwarded widget');
Telegram.registerMessageType('widget-data', 'Widget data', 'Update the public or chat data of a widget');
Telegram.registerMessageType('widget-answer', 'Widget answer', 'Answer a query sent by a widget');
Telegram.registerMessageType('venue', 'Venue', 'Receive a venue (location with title/address)');
Telegram.registerMessageType('audio-file', 'Audio File', 'Receive a music/audio file (not a voice note)');

Telegram.registerEvent('new-user', 'New user');
Telegram.registerEvent('user-left', 'User left');
Telegram.registerEvent('reaction', 'User reaction change');
Telegram.registerEvent('reaction-count', 'Anonymous reaction counts');
Telegram.registerEvent('poll-answer', 'Poll answer');
Telegram.registerEvent('poll-update', 'Poll state change');
Telegram.registerEvent('widget-query', 'Widget query');

module.exports = Telegram;
