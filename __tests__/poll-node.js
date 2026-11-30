const assert = require('chai').assert;
const dayjs = require('dayjs');
const RedStub = require('../lib/red-stub');
const PollBlock = require('../nodes/chatbot-poll');

require('../lib/platforms/telegram');

// a fresh stub for each test, an error in a test would otherwise leak into the next one
const run = (config, payload = {}, context = {}) => {
  const RED = RedStub();
  const msg = RED.createMessage(payload, 'telegram');
  RED.node.config(config);
  msg.chat().set(context);
  PollBlock(RED);
  RED.node.get().emit('input', msg);
  return RED.node.get().await().then(() => RED.node.message());
};

const expectError = (promise, text) => promise.then(
  () => assert.fail('should have been rejected'),
  error => assert.include(error, text)
);

const options = (...texts) => texts.map(text => ({ text, correct: false }));

describe('Poll node', () => {

  it('prepares a regular poll from the editor, with templates', async () => {
    const message = await run(
      {
        pollType: 'regular',
        question: 'Pizza for {{firstName}}?',
        options: options('Margherita', 'Diavola'),
        isAnonymous: false,
        allowsMultipleAnswers: true,
        allowsRevoting: true,
        shuffleOptions: false,
        hideResultsUntilCloses: true,
        allowAddingOptions: true,
        explanation: 'Not for regular polls',
        description: '',
        openPeriod: '',
        closeDate: ''
      },
      {},
      { firstName: 'Guido' }
    );
    const poll = message.payload;
    assert.equal(poll.type, 'poll');
    assert.equal(poll.pollType, 'regular');
    assert.equal(poll.question, 'Pizza for Guido?');
    assert.deepEqual(poll.options, [{ text: 'Margherita' }, { text: 'Diavola' }]);
    assert.isNull(poll.correctOptionIds);
    assert.isFalse(poll.isAnonymous);
    assert.isTrue(poll.allowsMultipleAnswers);
    assert.isTrue(poll.allowsRevoting);
    assert.isTrue(poll.hideResultsUntilCloses);
    assert.isTrue(poll.allowAddingOptions);
    assert.isNull(poll.explanation);
    assert.isNull(poll.description);
    assert.isNull(poll.openPeriod);
    assert.isNull(poll.closeDate);
    assert.equal(poll.chatId, 42);
    assert.isFalse(poll.inbound);
  });

  it('prepares a quiz with the correct options ticked in the editor', async () => {
    const message = await run({
      pollType: 'quiz',
      question: 'Capital of Italy?',
      options: [{ text: 'Milan', correct: false }, { text: 'Turin', correct: false }, { text: 'Rome', correct: true }],
      isAnonymous: false,
      allowsRevoting: true,
      allowAddingOptions: true,
      explanation: 'Since 1871',
      openPeriod: '60'
    });
    const poll = message.payload;
    assert.equal(poll.pollType, 'quiz');
    assert.deepEqual(poll.correctOptionIds, [2]);
    assert.equal(poll.explanation, 'Since 1871');
    assert.strictEqual(poll.openPeriod, 60);
    // revoting and adding options are left to Telegram defaults for quizzes
    assert.isNull(poll.allowsRevoting);
    assert.isFalse(poll.allowAddingOptions);
  });

  it('takes question, options and correct answers from the payload', async () => {
    const closeDate = dayjs().add(1, 'hour');
    const message = await run(
      {},
      {
        pollType: 'quiz',
        question: 'Capital of {{country}}?',
        options: ['Milan', 'Rome'],
        correctOptionIds: ['1'],
        closeDate: closeDate.toISOString()
      },
      { country: 'Italy' }
    );
    const poll = message.payload;
    assert.equal(poll.pollType, 'quiz');
    assert.equal(poll.question, 'Capital of Italy?');
    assert.deepEqual(poll.options, [{ text: 'Milan' }, { text: 'Rome' }]);
    assert.deepEqual(poll.correctOptionIds, [1]);
    assert.equal(poll.closeDate, closeDate.unix());
    assert.isNull(poll.openPeriod);
  });

  it('accepts options with correct flags and a unix close date from the payload', async () => {
    const closeDate = dayjs().add(10, 'minute').unix();
    const message = await run(
      {},
      {
        pollType: 'quiz',
        question: 'Pick the primes',
        options: [{ text: '2', correct: true }, { text: '4' }, { text: '5', correct: true }],
        allowsMultipleAnswers: true,
        closeDate
      }
    );
    assert.deepEqual(message.payload.correctOptionIds, [0, 2]);
    assert.isTrue(message.payload.allowsMultipleAnswers);
    assert.equal(message.payload.closeDate, closeDate);
  });

  it('rejects a quiz without a correct option', () => expectError(
    run({ pollType: 'quiz', question: 'Capital of Italy?', options: options('Milan', 'Rome') }),
    'A quiz needs at least one correct option'
  ));

  it('rejects a poll with more than 12 options', () => expectError(
    run({ pollType: 'regular', question: 'Pick a number', options: options(...Array.from({ length: 13 }, (_v, idx) => String(idx))) }),
    'A poll must have from 1 to 12 options'
  ));

  it('rejects a poll without a question', () => expectError(
    run({ pollType: 'regular', options: options('Yes', 'No') }),
    'Missing poll question'
  ));

  it('rejects an open period together with a close date', () => expectError(
    run({ pollType: 'regular', question: 'Ready?', options: options('Yes', 'No') }, { openPeriod: 60, closeDate: dayjs().add(1, 'hour').unix() }),
    'Use either an open period or a close date, not both'
  ));

  it('rejects an open period out of range', () => expectError(
    run({ pollType: 'regular', question: 'Ready?', options: options('Yes', 'No'), openPeriod: '3' }),
    'Open period must be from 5 to 2628000 seconds'
  ));

  it('rejects a close date in the past', () => expectError(
    run({ pollType: 'regular', question: 'Ready?', options: options('Yes', 'No'), closeDate: '2020-01-01T00:00:00Z' }),
    'Close date must be from 5 to 2628000 seconds in the future'
  ));
});
