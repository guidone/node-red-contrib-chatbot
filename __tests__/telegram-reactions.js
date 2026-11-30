/* global jest */
const assert = require('chai').assert;
const { ContextProviders } = require('chat-platform');
const { Api } = require('node-telegram-bot-api');
const Telegram = require('../lib/platforms/telegram');
const RedStub = require('../lib/red-stub');

const reaction = (oldReaction, newReaction, actor = { user: { id: 17, first_name: 'Ada' } }) => ({
  chat: { id: 42, type: 'supergroup' },
  message_id: 88,
  date: 1700000000,
  old_reaction: oldReaction,
  new_reaction: newReaction,
  ...actor
});
const count = () => ({
  chat: { id: 42, type: 'supergroup' },
  message_id: 88,
  date: 1700000000,
  reactions: [{ type: { type: 'emoji', emoji: '👍' }, total_count: 4 }]
});
const normal = () => ({
  chat: { id: 42 }, from: { id: 17, first_name: 'Ada' },
  message_id: 89, date: 1700000000, text: 'hello'
});

const createServer = (options = {}) => {
  const RED = RedStub();
  const contextProvider = ContextProviders(RED).getProvider('memory');
  contextProvider.start();
  return Telegram.createServer({ RED, token: 'test-token', contextProvider, ...options });
};
const webhook = (server, body) => {
  const send = jest.fn();
  server.getOptions().routes['/redbot/telegram'].call(server, { body }, { send });
  assert.deepEqual(send.mock.calls, [[{ status: 'ok' }]]);
};

// Drive the real polling loop (node-telegram-bot-api longPoll) with a stubbed getUpdates: the first poll
// returns the update, the next one hangs until the loop is stopped. Resolves with the getUpdates spy
// once the bot has handled the update and stopped polling.
const poll = async (server, update) => {
  let consumed;
  const batchConsumed = new Promise(resolve => consumed = resolve);
  let batches = 0;
  const getUpdates = jest.spyOn(Api.prototype, 'getUpdates').mockImplementation(async (params, signal) => {
    if (params.timeout === 0) {
      // on stop, the loop confirms the handled updates to Telegram
      return [];
    }
    if (batches++ === 0) {
      return [{ update_id: 1, ...update }];
    }
    consumed();
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  });
  jest.spyOn(Api.prototype, 'deleteWebhook').mockResolvedValue(true);
  const options = server.getOptions();
  options.connectMode = 'polling';
  await options.onStart.call(server);
  await batchConsumed;
  await options.onStop.call(server);
  return getUpdates;
};

// Keep the entire inbound pipeline in the test, including ChatExpress context creation.
const receive = async (server, trigger) => {
  const message = new Promise((resolve, reject) => {
    const onError = error => {
      server.removeListener('message', onMessage);
      reject(error);
    };
    const onMessage = message => {
      server.removeListener('error', onError);
      resolve(message);
    };
    server.once('message', onMessage);
    server.once('error', onError);
  });
  const [result] = await Promise.all([message, trigger()]);
  return result;
};

describe('Telegram reaction updates', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('subscribes to reactions and ordinary updates in both connection modes', async () => {
    const setWebhook = jest.spyOn(Api.prototype, 'setWebhook').mockResolvedValue(true);
    const server = createServer({ connectMode: 'webHook', webHook: 'https://example.org/hook' });
    jest.spyOn(server, 'receive').mockImplementation(() => {});
    await server.getOptions().onStart.call(server);
    const hook = setWebhook.mock.calls[0][0];
    const getUpdates = await poll(server, { message: normal() });
    const polling = getUpdates.mock.calls[0][0].allowed_updates;
    assert.equal(hook.url, 'https://example.org/hook');
    assert.deepEqual(polling, hook.allowed_updates);
    assert.includeMembers(polling, [
      'message_reaction', 'message_reaction_count', 'message', 'edited_message',
      'channel_post', 'callback_query', 'inline_query', 'pre_checkout_query',
      'shipping_query', 'business_message', 'purchased_paid_media'
    ]);
    assert.notInclude(polling, 'chat_member');
  });

  for (const [updateType, sample] of [
    ['message_reaction', () => reaction([], [{ type: 'emoji', emoji: '👍' }])],
    ['message_reaction_count', count]
  ]) {
    it(`routes ${updateType} exactly once via webhook and polling`, async () => {
      const server = createServer();
      const receiveSpy = jest.spyOn(server, 'receive').mockImplementation(() => {});
      const update = sample();
      webhook(server, { [updateType]: update });
      assert.equal(receiveSpy.mock.calls.length, 1);
      const fromWebhook = receiveSpy.mock.calls[0][0];
      receiveSpy.mockClear();
      await poll(server, { [updateType]: update });
      assert.equal(receiveSpy.mock.calls.length, 1);
      assert.deepEqual(receiveSpy.mock.calls[0][0], fromWebhook);
      assert.equal(fromWebhook._reactionEventType, updateType === 'message_reaction' ? 'reaction' : 'reaction-count');
    });
  }

  it('produces equivalent inbound events for webhook and polling updates', async () => {
    const server = createServer();
    for (const [kind, eventType, update] of [
      ['message_reaction', 'reaction', reaction([], [{ type: 'emoji', emoji: '👍' }])],
      ['message_reaction_count', 'reaction-count', count()]
    ]) {
      const fromWebhook = await receive(server, () => webhook(server, { [kind]: update }));
      const fromPolling = await receive(server, () => poll(server, { [kind]: update }));
      assert.equal(fromWebhook.payload.eventType, eventType);
      assert.deepEqual(fromPolling.payload, fromWebhook.payload);
      assert.deepEqual(fromPolling.originalMessage, fromWebhook.originalMessage);
    }
  });

  it('normalizes added, removed, and changed user reactions without losing raw data', async () => {
    const server = createServer();
    const emoji = { type: 'emoji', emoji: '👍' };
    const heart = { type: 'emoji', emoji: '❤️' };
    for (const [previous, next] of [[[], [emoji]], [[emoji], []], [[emoji], [heart]]]) {
      const update = reaction(previous, next);
      const message = await receive(server, () => webhook(server, { message_reaction: update }));
      assert.equal(message.payload.type, 'event');
      assert.equal(message.payload.eventType, 'reaction');
      assert.equal(message.payload.chatId, 42);
      assert.equal(message.originalMessage.user.id, 17);
      assert.equal(message.payload.messageId, 88);
      assert.deepEqual(message.payload.oldReaction, previous);
      assert.deepEqual(message.payload.newReaction, next);
      assert.deepEqual(message.payload.actor, update.user);
      assert.deepEqual(message.originalMessage.old_reaction, previous);
      assert.equal(message.payload.ts, '2023-11-14T22:13:20.000Z');
    }
  });

  it('preserves actor-chat-only reactions without attributing them to a user', async () => {
    const server = createServer();
    const update = reaction([], [{ type: 'emoji', emoji: '👍' }], { actor_chat: { id: 53, title: 'Anonymous group' } });
    const message = await receive(server, () => poll(server, { message_reaction: update }));
    assert.equal(message.payload.eventType, 'reaction');
    assert.deepEqual(message.payload.actorChat, update.actor_chat);
    assert.isUndefined(message.payload.actor);
    assert.equal(message.payload.userId, '42');
    assert.deepEqual(message.originalMessage.actor_chat, update.actor_chat);
  });

  it('accepts anonymous reaction counts and ordinary messages through inbound context', async () => {
    const server = createServer();
    const update = count();
    const message = await receive(server, () => webhook(server, { message_reaction_count: update }));
    assert.equal(message.payload.type, 'event');
    assert.equal(message.payload.eventType, 'reaction-count');
    assert.equal(message.payload.messageId, 88);
    assert.deepEqual(message.payload.reactions, update.reactions);
    assert.isUndefined(message.payload.actor);
    assert.equal(message.payload.userId, '42');
    const regular = await receive(server, () => webhook(server, { message: normal() }));
    assert.equal(regular.payload.type, 'message');
    assert.equal(regular.originalMessage.from.id, 17);
    assert.equal(regular.payload.content, 'hello');
  });

  it('preserves ordinary webhook and polling message and callback handling', async () => {
    const server = createServer();
    const receiveSpy = jest.spyOn(server, 'receive').mockImplementation(() => {});
    const callbackSpy = jest.spyOn(server, 'callbackQuery').mockImplementation(() => {});
    const msg = normal();
    webhook(server, { message: msg });
    assert.equal(receiveSpy.mock.calls.length, 1);
    assert.deepEqual(receiveSpy.mock.calls[0][0], msg);
    await poll(server, { message: msg });
    assert.equal(receiveSpy.mock.calls.length, 2);
    assert.deepEqual(receiveSpy.mock.calls[1][0], msg);
    const callback = { id: 'callback-1', from: { id: 17 } };
    webhook(server, { callback_query: callback });
    assert.deepEqual(callbackSpy.mock.calls[0][0], callback);
    await poll(server, { callback_query: callback });
    assert.deepEqual(callbackSpy.mock.calls[1][0], callback);
  });
});
