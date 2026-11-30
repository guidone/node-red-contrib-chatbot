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
const fakeApi = server => {
  const calls = [];
  const method = (name, result) => async params => {
    calls.push([name, params]);
    return result;
  };
  server.getOptions().connector = {
    sendPoll: method('sendPoll', { message_id: 1000, poll: { id: 'poll-1' } }),
    stopPoll: method('stopPoll', { id: 'poll-1', is_closed: true }),
    deleteMessage: method('deleteMessage', true),
    sendMessage: method('sendMessage', { message_id: 1001 })
  };
  return calls;
};

const send = (server, payload, chatId = 42) => server.send({
  originalMessage: { chatId, messageId: 77 },
  chat: () => ({ set: async () => true, get: async () => null }),
  payload: { chatId, inbound: false, ...payload }
});

const quiz = (overrides = {}) => ({
  type: 'poll',
  pollType: 'quiz',
  question: 'Capital of Italy?',
  options: [{ text: 'Milan' }, { text: 'Rome' }],
  correctOptionIds: [1],
  isAnonymous: false,
  allowsMultipleAnswers: false,
  allowsRevoting: null,
  shuffleOptions: true,
  hideResultsUntilCloses: false,
  allowAddingOptions: false,
  explanation: 'Since 1871',
  description: null,
  openPeriod: 30,
  closeDate: null,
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

const answer = (optionIds, voter = { user: { id: 17, first_name: 'Ada' } }) => ({
  poll_answer: {
    poll_id: 'poll-1',
    option_ids: optionIds,
    option_persistent_ids: optionIds.map(id => 'opt-' + id),
    ...voter
  }
});

const pollState = (isClosed, id = 'poll-1') => ({
  poll: {
    id,
    question: 'Capital of Italy?',
    options: [{ text: 'Milan', voter_count: 1 }, { text: 'Rome', voter_count: 3 }],
    total_voter_count: 4,
    is_closed: isClosed,
    is_anonymous: false,
    type: 'quiz',
    allows_multiple_answers: false,
    correct_option_ids: [1]
  }
});

describe('Telegram polls', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('outbound', () => {
    it('sends a quiz with Bot API params and registers it', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      const sent = await send(server, quiz({ params: { parseMode: 'HTML', silent: true } }), -1001);
      const [method, params] = calls[0];
      assert.equal(method, 'sendPoll');
      assert.equal(params.chat_id, -1001);
      assert.equal(params.question, 'Capital of Italy?');
      assert.deepEqual(params.options, [{ text: 'Milan' }, { text: 'Rome' }]);
      assert.equal(params.type, 'quiz');
      assert.deepEqual(params.correct_option_ids, [1]);
      assert.isFalse(params.is_anonymous);
      assert.isTrue(params.shuffle_options);
      assert.equal(params.explanation, 'Since 1871');
      assert.equal(params.explanation_parse_mode, 'HTML');
      assert.isUndefined(params.description_parse_mode);
      assert.isUndefined(params.allow_adding_options);
      assert.equal(params.open_period, 30);
      assert.isTrue(params.disable_notification);

      assert.equal(sent.sentMessage.messageId, 1000);
      assert.equal(sent.sentMessage.pollId, 'poll-1');
      const registered = server.getOptions().polls.get('poll-1');
      assert.equal(registered.chatId, -1001);
      assert.equal(registered.messageId, 1000);
      assert.equal(registered.pollType, 'quiz');
      assert.deepEqual(registered.options, ['Milan', 'Rome']);
      assert.deepEqual(registered.correctOptionIds, [1]);
      assert.isTrue(Number.isFinite(registered.expiresAt));
    });

    it('sends a regular poll without the quiz-only params', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, quiz({ pollType: 'regular', allowAddingOptions: true, openPeriod: null, description: 'Vote!' }));
      const [, params] = calls[0];
      assert.equal(params.type, 'regular');
      assert.isUndefined(params.correct_option_ids);
      assert.isUndefined(params.explanation);
      assert.isTrue(params.allow_adding_options);
      assert.equal(params.description, 'Vote!');
      assert.equal(server.getOptions().polls.get('poll-1').expiresAt, Infinity);
    });

    it('does not let users add options to an anonymous poll', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, quiz({ pollType: 'regular', isAnonymous: true, allowAddingOptions: true }));
      assert.isUndefined(calls[0][1].allow_adding_options);
    });

    it('stops a poll with the stopPollMessageId param', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'message', content: 'Time is up', params: { stopPollMessageId: '1000' } });
      assert.deepEqual(calls, [['stopPoll', { chat_id: 42, message_id: '1000' }]]);
    });
  });

  describe('inbound', () => {
    it('routes a poll answer to the chat of the poll, with the quiz result', async () => {
      const server = createServer();
      fakeApi(server);
      await send(server, quiz(), -1001);
      const message = await receive(server, () => webhook(server, answer([1])));
      assert.equal(message.payload.chatId, -1001);
      assert.equal(message.payload.type, 'event');
      assert.equal(message.payload.eventType, 'poll-answer');
      assert.equal(message.payload.pollId, 'poll-1');
      assert.equal(message.payload.messageId, 1000);
      assert.equal(message.payload.pollType, 'quiz');
      assert.deepEqual(message.payload.optionIds, [1]);
      assert.deepEqual(message.payload.optionPersistentIds, ['opt-1']);
      assert.deepEqual(message.payload.options, ['Rome']);
      assert.isFalse(message.payload.retracted);
      assert.isTrue(message.payload.correct);
      assert.equal(message.payload.voter.id, 17);
      assert.equal(message.originalMessage.from.id, 17);
    });

    it('flags a wrong quiz answer and a retracted vote', async () => {
      const server = createServer();
      fakeApi(server);
      await send(server, quiz(), -1001);
      const wrong = await receive(server, () => webhook(server, answer([0])));
      assert.isFalse(wrong.payload.correct);
      const retracted = await receive(server, () => webhook(server, answer([])));
      assert.isTrue(retracted.payload.retracted);
      assert.isUndefined(retracted.payload.correct);
    });

    it('routes the answer of an unknown poll to the private chat of the voter', async () => {
      const server = createServer();
      const message = await receive(server, () => webhook(server, answer([0])));
      assert.equal(message.payload.chatId, 17);
      assert.equal(message.payload.eventType, 'poll-answer');
      assert.isUndefined(message.payload.correct);
      assert.isUndefined(message.payload.options);
    });

    it('receives poll answers in polling mode, not only via webhook', async () => {
      const server = createServer();
      fakeApi(server);
      await send(server, quiz(), -1001);
      // drive the real longPoll loop: the first getUpdates returns the answer, the next one hangs until stop
      let batches = 0;
      const getUpdates = jest.spyOn(Api.prototype, 'getUpdates').mockImplementation(async (params, signal) => {
        if (params.timeout === 0) {
          return [];
        }
        if (batches++ === 0) {
          return [{ update_id: 1, ...answer([1]) }];
        }
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      });
      jest.spyOn(Api.prototype, 'deleteWebhook').mockResolvedValue(true);
      const options = server.getOptions();
      options.connectMode = 'polling';
      const message = await receive(server, () => options.onStart.call(server));
      await options.onStop.call(server);

      assert.includeMembers(getUpdates.mock.calls[0][0].allowed_updates, ['poll', 'poll_answer']);
      assert.equal(message.payload.chatId, -1001);
      assert.equal(message.payload.eventType, 'poll-answer');
      assert.isTrue(message.payload.correct);
    });

    it('skips the answer of an unknown poll given by a chat', async () => {
      const server = createServer();
      const receiveSpy = jest.spyOn(server, 'receive');
      webhook(server, answer([0], { voter_chat: { id: -2002, type: 'channel' }, user: { id: 136817688 } }));
      assert.equal(receiveSpy.mock.calls.length, 0);
      assert.equal(server.warn.mock.calls.length, 1);
    });

    it('routes the poll state to the chat of the poll and forgets closed polls', async () => {
      const server = createServer();
      fakeApi(server);
      await send(server, quiz(), -1001);
      const open = await receive(server, () => webhook(server, pollState(false)));
      assert.equal(open.payload.chatId, -1001);
      assert.equal(open.payload.eventType, 'poll-update');
      assert.equal(open.payload.messageId, 1000);
      assert.isFalse(open.payload.closed);
      assert.equal(open.payload.totalVoterCount, 4);
      assert.deepEqual(open.payload.results, [{ text: 'Milan', voterCount: 1 }, { text: 'Rome', voterCount: 3 }]);
      assert.deepEqual(open.payload.correctOptionIds, [1]);
      assert.isTrue(server.getOptions().polls.has('poll-1'));

      const closed = await receive(server, () => webhook(server, pollState(true)));
      assert.isTrue(closed.payload.closed);
      assert.isFalse(server.getOptions().polls.has('poll-1'));
    });

    it('skips the state of polls not sent by the bot', () => {
      const server = createServer();
      const receiveSpy = jest.spyOn(server, 'receive');
      webhook(server, pollState(true, 'someone-else'));
      assert.equal(receiveSpy.mock.calls.length, 0);
    });

    it('keeps a poll message received in a chat as a poll message', async () => {
      const server = createServer();
      const message = await receive(server, () => webhook(server, {
        message: {
          chat: { id: 42 }, from: { id: 17 }, message_id: 90, date: 1700000000,
          poll: pollState(false, 'forwarded').poll
        }
      }));
      assert.equal(message.payload.type, 'poll');
      assert.equal(message.payload.content.id, 'forwarded');
    });
  });
});
