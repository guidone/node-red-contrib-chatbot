/* global jest, afterEach */
const assert = require('chai').assert;
const { ContextProviders } = require('chat-platform');
const { Api } = require('node-telegram-bot-api');
const Telegram = require('../lib/platforms/telegram');
const RedStub = require('../lib/red-stub');

const createServer = (options = {}) => {
  const RED = RedStub();
  const contextProvider = ContextProviders(RED).getProvider('memory');
  contextProvider.start();
  const server = Telegram.createServer({ RED, token: 'test-token', contextProvider, ...options });
  jest.spyOn(server, 'warn').mockImplementation(() => {});
  return server;
};

// A fake node-telegram-bot-api Api client: records every call as [method, params]
const fakeApi = (server, overrides = {}) => {
  const calls = [];
  const method = (name, result) => async params => {
    calls.push([name, params]);
    if (overrides[name] != null) {
      return overrides[name](params);
    }
    return result;
  };
  server.getOptions().connector = {
    sendWidget: method('sendWidget', { message_id: 1000, widget: { id: 'widget-1', html: '<p>Hi</p>' } }),
    sendSharedWidget: method('sendSharedWidget', { message_id: 1001, widget: { id: 'widget-1', html: '<p>Hi</p>' } }),
    editMessageWidgetData: method('editMessageWidgetData', true),
    editSharedWidgetData: method('editSharedWidgetData', true),
    answerWidgetQuery: method('answerWidgetQuery', true)
  };
  return calls;
};

// send through the outbound pipeline, the chat context vars set by the platform end up in `context`
const send = (server, payload, context = {}, chatId = 42) => server.send({
  originalMessage: { chatId, messageId: 77 },
  chat: () => ({ set: async vars => Object.assign(context, vars), get: async () => null }),
  payload: { chatId, inbound: false, ...payload }
});

const widget = (overrides = {}) => ({
  type: 'widget',
  html: '<div id="count">0</div>',
  width: 0,
  height: 120,
  publicData: '{"count":0}',
  chatData: null,
  caption: 'Counter',
  allowQueries: true,
  isShared: true,
  widgetId: null,
  ...overrides
});

const webhook = (server, body) => {
  server.getOptions().routes['/redbot/telegram'].call(server, { body }, { send: () => {} });
};

// Keep the entire inbound pipeline in the test, including ChatExpress context creation.
const receive = async (server, trigger) => {
  const message = new Promise((resolve, reject) => {
    server.once('message', resolve);
    server.once('error', reject);
  });
  trigger();
  return message;
};

const widgetQuery = (overrides = {}) => ({
  widget_query: {
    id: 'query-1',
    from: { id: 17, first_name: 'Ada' },
    chat: { id: 42, type: 'private' },
    message_id: 1000,
    chat_instance: 'instance-1',
    type: { type: 'data' },
    data: 'inc',
    widget_id: 'widget-1',
    ...overrides
  }
});

// fake only the timers: the inbound pipeline needs real microtasks
const useFakeTimers = () => jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });

describe('Telegram widgets', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('outbound', () => {
    it('sends a new shared widget and stores its ids in the chat context', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      const context = {};
      const sent = await send(server, widget({ params: { parseMode: 'HTML', silent: true } }), context);
      const [method, params] = calls[0];
      assert.equal(method, 'sendWidget');
      assert.equal(params.chat_id, 42);
      assert.equal(params.html, '<div id="count">0</div>');
      assert.equal(params.width, 0);
      assert.equal(params.height, 120);
      assert.equal(params.public_data, '{"count":0}');
      assert.isTrue(params.allow_queries);
      assert.isTrue(params.is_shared);
      assert.equal(params.caption, 'Counter');
      assert.equal(params.parse_mode, 'HTML');
      assert.isTrue(params.disable_notification);
      assert.isUndefined(params.widget_id);

      assert.equal(sent.sentMessage.messageId, 1000);
      assert.equal(sent.sentMessage.widgetId, 'widget-1');
      assert.equal(context.widgetId, 'widget-1');
      assert.equal(context.widgetMessageId, 1000);
      assert.equal(context.outboundMessageId, 1000);
    });

    it('sends a static widget without caption options and without a widget id', async () => {
      const server = createServer();
      const calls = fakeApi(server, { sendWidget: () => ({ message_id: 1000, widget: { html: '<p>Hi</p>' } }) });
      const context = {};
      const sent = await send(
        server,
        widget({ caption: null, allowQueries: false, isShared: false, params: { protectContent: true } }),
        context
      );
      const [, params] = calls[0];
      assert.isNull(params.caption);
      assert.isNull(params.parse_mode);
      assert.isNull(params.allow_queries);
      assert.isNull(params.is_shared);
      // flags only when set, Telegram protects widgets by itself
      assert.isNull(params.disable_notification);
      assert.isNull(params.allow_paid_broadcast);
      assert.notProperty(params, 'protect_content');
      assert.isNull(sent.sentMessage.widgetId);
      assert.isUndefined(context.widgetId);
      assert.equal(context.widgetMessageId, 1000);
    });

    it('explains where widgets can be sent when Telegram refuses one', async () => {
      const notAllowed = () => {
        throw { description: 'Bad Request: INPUT_MEDIA_WIDGET_NOT_ALLOWED' };
      };
      const sendRefused = async chatId => {
        const server = createServer();
        // without listeners the EventEmitter would wrap the error
        server.on('error', () => {});
        fakeApi(server, { sendWidget: notAllowed, sendSharedWidget: notAllowed });
        try {
          await send(server, widget(), {}, chatId);
        } catch(e) {
          return e.message;
        }
        return null;
      };
      const group = await sendRefused(-1001);
      assert.include(group, 'INPUT_MEDIA_WIDGET_NOT_ALLOWED');
      assert.include(group, 'only to the private chat with the bot');
      assert.include(group, 'chat -1001 is a group or a channel');
      const privateChat = await sendRefused(196520947);
      assert.include(privateChat, 'chat 196520947 looks like a private chat');
    });

    it('returns the other send errors as they are', async () => {
      const server = createServer();
      const tooLarge = { description: 'Bad Request: INPUT_MEDIA_WIDGET_TOO_LARGE' };
      // without listeners the EventEmitter would wrap the error
      server.on('error', () => {});
      fakeApi(server, { sendWidget: () => { throw tooLarge; } });
      let error = null;
      try {
        await send(server, widget());
      } catch(e) {
        error = e;
      }
      assert.strictEqual(error, tooLarge);
    });

    it('sends a shared widget again by id', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      const context = {};
      await send(server, { type: 'widget', widgetId: 'widget-1', chatData: '{"seen":true}', caption: 'Again' }, context);
      const [method, params] = calls[0];
      assert.equal(method, 'sendSharedWidget');
      assert.equal(params.widget_id, 'widget-1');
      assert.equal(params.chat_data, '{"seen":true}');
      assert.equal(params.caption, 'Again');
      assert.isUndefined(params.html);
      assert.isUndefined(params.public_data);
      assert.equal(context.widgetMessageId, 1001);
    });

    it('updates the data of a widget message', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'widget-data', widgetMessageId: 1000, publicData: '{"count":1}', chatData: '{}' });
      assert.deepEqual(calls, [['editMessageWidgetData', {
        chat_id: 42,
        message_id: 1000,
        inline_message_id: undefined,
        public_data: '{"count":1}',
        chat_data: '{}'
      }]]);
    });

    it('updates the data of a widget sent via inline mode without the chat', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'widget-data', inlineMessageId: 'inline-1', chatData: '{}' });
      const [method, params] = calls[0];
      assert.equal(method, 'editMessageWidgetData');
      assert.isNull(params.chat_id);
      assert.equal(params.inline_message_id, 'inline-1');
    });

    it('updates the public data of a shared widget everywhere', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'widget-data', widgetId: 'widget-1', publicData: '{"count":2}', cacheTime: 10 });
      assert.deepEqual(calls, [['editSharedWidgetData', {
        widget_id: 'widget-1',
        public_data: '{"count":2}',
        cache_time: 10
      }]]);
    });

    it('ignores "message is not modified", fails on the other errors', async () => {
      const server = createServer();
      fakeApi(server, {
        editMessageWidgetData: () => {
          throw { description: 'Bad Request: message is not modified' };
        },
        editSharedWidgetData: () => {
          throw new Error('Bad Request: widget not found');
        }
      });
      await send(server, { type: 'widget-data', widgetMessageId: 1000, publicData: '{}' });
      let error = null;
      try {
        await send(server, { type: 'widget-data', widgetId: 'widget-x', publicData: '{}' });
      } catch(e) {
        error = e;
      }
      assert.include(String(error), 'widget not found');
    });
  });

  describe('inbound', () => {
    it('subscribes to the widget updates', async () => {
      const server = createServer();
      const setWebhook = jest.spyOn(Api.prototype, 'setWebhook').mockResolvedValue(true);
      jest.spyOn(Api.prototype, 'deleteWebhook').mockResolvedValue(true);
      const options = server.getOptions();
      options.connectMode = 'webHook';
      options.webHook = 'https://example.com/redbot/telegram';
      await options.onStart.call(server);
      await options.onStop.call(server);
      assert.includeMembers(setWebhook.mock.calls[0][0].allowed_updates, ['widget_query', 'shared_widget_query']);
    });

    it('turns a widget query into a widget-query event', async () => {
      const server = createServer();
      fakeApi(server);
      const message = await receive(server, () => webhook(server, widgetQuery()));
      assert.equal(message.payload.chatId, 42);
      assert.equal(message.payload.type, 'event');
      assert.equal(message.payload.eventType, 'widget-query');
      assert.equal(message.payload.widgetQueryId, 'query-1');
      assert.equal(message.payload.data, 'inc');
      assert.equal(message.payload.queryType, 'data');
      assert.isFalse(message.payload.shared);
      assert.equal(message.payload.widgetId, 'widget-1');
      assert.equal(message.payload.messageId, 1000);
      assert.equal(message.payload.chatInstance, 'instance-1');
      assert.equal(message.originalMessage.widgetQueryId, 'query-1');
      assert.equal(message.originalMessage.widgetId, 'widget-1');
      assert.equal(message.originalMessage.from.id, 17);
      assert.isTrue(server.getOptions().widgetQueries.has('query-1'));
      server.getOptions().onStop.call(server);
    });

    it('routes a query without chat (inline mode) to the private chat of the user', async () => {
      const server = createServer();
      fakeApi(server);
      const message = await receive(server, () => webhook(server, widgetQuery({
        chat: undefined,
        message_id: undefined,
        inline_message_id: 'inline-1',
        chat_type: 'sender',
        type: undefined,
        widget_id: undefined
      })));
      assert.equal(message.payload.chatId, 17);
      assert.equal(message.payload.inlineMessageId, 'inline-1');
      assert.equal(message.originalMessage.inlineMessageId, 'inline-1');
      assert.equal(message.payload.chatType, 'sender');
      // plain requests may have no type
      assert.equal(message.payload.queryType, 'data');
      assert.isNull(message.payload.widgetId);
      server.getOptions().onStop.call(server);
    });

    it('routes the query of a forwarded shared widget to the private chat of the user', async () => {
      const server = createServer();
      fakeApi(server);
      const message = await receive(server, () => webhook(server, {
        shared_widget_query: {
          id: 'query-2',
          from: { id: 17 },
          type: { type: 'data' },
          data: 'vote:2',
          widget_id: 'widget-1'
        }
      }));
      assert.equal(message.payload.chatId, 17);
      assert.equal(message.payload.eventType, 'widget-query');
      assert.isTrue(message.payload.shared);
      assert.equal(message.payload.widgetId, 'widget-1');
      assert.equal(message.payload.data, 'vote:2');
      assert.isUndefined(message.payload.inlineMessageId);
      server.getOptions().onStop.call(server);
    });

    it('exposes the wallet of a TON wallet query', async () => {
      const server = createServer();
      fakeApi(server);
      const wallet = { address: '0:abc', amount: '1000000000' };
      const message = await receive(server, () => webhook(server, widgetQuery({
        type: { type: 'sign_data', wallet, sign_data: '{"type":"text"}' }
      })));
      assert.equal(message.payload.queryType, 'sign_data');
      assert.deepEqual(message.payload.wallet, wallet);
      assert.equal(message.payload.signData, '{"type":"text"}');
      assert.isUndefined(message.payload.msgHash);
      server.getOptions().onStop.call(server);
    });

    it('receives a message with a widget as a widget message', async () => {
      const server = createServer();
      const message = await receive(server, () => webhook(server, {
        message: {
          chat: { id: 42 }, from: { id: 17 }, message_id: 90, date: 1700000000,
          widget: { id: 'widget-1', html: '<p>Hi</p>', public_data: '{}' },
          caption: 'Look'
        }
      }));
      assert.equal(message.payload.type, 'widget');
      assert.equal(message.payload.content.id, 'widget-1');
      assert.equal(message.payload.caption, 'Look');
    });
  });

  describe('answers', () => {
    it('answers a query with the data of the flow and cancels the safety net', async () => {
      useFakeTimers();
      const server = createServer();
      const calls = fakeApi(server);
      await receive(server, () => webhook(server, widgetQuery()));
      await send(server, { type: 'widget-answer', widgetQueryId: 'query-1', data: '{"count":1}' });
      await jest.advanceTimersByTimeAsync(20000);
      assert.deepEqual(calls, [['answerWidgetQuery', { widget_query_id: 'query-1', data: '{"count":1}' }]]);
      assert.equal(server.getOptions().widgetQueries.size, 0);
      assert.equal(server.warn.mock.calls.length, 0);
    });

    it('answers with no data after 12 seconds if the flow does not, then skips the late answer', async () => {
      useFakeTimers();
      const server = createServer();
      const calls = fakeApi(server);
      await receive(server, () => webhook(server, widgetQuery()));
      await jest.advanceTimersByTimeAsync(11999);
      assert.equal(calls.length, 0);
      await jest.advanceTimersByTimeAsync(1);
      assert.deepEqual(calls, [['answerWidgetQuery', { widget_query_id: 'query-1' }]]);
      assert.include(server.warn.mock.calls[0][0], 'not answered in 12s');

      await send(server, { type: 'widget-answer', widgetQueryId: 'query-1', data: 'late' });
      assert.equal(calls.length, 1);
      assert.include(server.warn.mock.calls[1][0], 'already answered or expired');
    });

    it('answers a query only once', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await receive(server, () => webhook(server, widgetQuery()));
      await send(server, { type: 'widget-answer', widgetQueryId: 'query-1', data: null });
      await send(server, { type: 'widget-answer', widgetQueryId: 'query-1', data: 'again' });
      assert.deepEqual(calls, [['answerWidgetQuery', { widget_query_id: 'query-1', data: null }]]);
    });

    it('forgets the pending queries when the bot stops', async () => {
      useFakeTimers();
      const server = createServer();
      const calls = fakeApi(server);
      await receive(server, () => webhook(server, widgetQuery()));
      await server.getOptions().onStop.call(server);
      await jest.advanceTimersByTimeAsync(20000);
      assert.equal(calls.length, 0);
      assert.equal(server.getOptions().widgetQueries.size, 0);
    });
  });
});
