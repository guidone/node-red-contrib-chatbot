const _ = require('lodash');
const dayjs = require('dayjs');
const { ChatExpress } = require('chat-platform');
const {
  isValidMessage,
  getChatId,
  getMessageId,
  getTransport,
  extractValue,
  appendPayload,
  flattenValidationErrors
} = require('../lib/helpers/utils');
const MessageTemplate = require('../lib/message-template-async');
const GlobalContextHelper = require('../lib/helpers/global-context-helper');
const validators = require('../lib/helpers/validators');
const lcd = require('../lib/helpers/lcd');

const isBlank = value => value == null || (_.isString(value) && _.isEmpty(value.trim()));

// options from the editor are { text, correct }, from msg.payload also plain strings
const toOption = option => _.isObject(option)
  ? { text: option.text != null ? String(option.text) : '', correct: option.correct === true }
  : { text: String(option), correct: false };

// null if not set, NaN if not a whole number (the validator reports it)
const toInteger = value => {
  if (isBlank(value)) {
    return null;
  }
  return /^\s*\d+\s*$/.test(String(value)) ? parseInt(value, 10) : NaN;
};

// a unix time (seconds) or any date dayjs can parse (i.e. ISO 8601), NaN if invalid
const toUnixTime = value => {
  if (isBlank(value)) {
    return null;
  }
  if (_.isNumber(value) || /^\s*\d+\s*$/.test(String(value))) {
    return parseInt(value, 10);
  }
  const date = dayjs(value);
  return date.isValid() ? date.unix() : NaN;
};

module.exports = function(RED) {
  const globalContextHelper = GlobalContextHelper(RED);

  function ChatBotPoll(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    globalContextHelper.init(this.context().global);
    this.question = config.question;
    this.pollType = config.pollType;
    this.options = config.options;
    this.isAnonymous = config.isAnonymous;
    this.allowsMultipleAnswers = config.allowsMultipleAnswers;
    this.allowsRevoting = config.allowsRevoting;
    this.shuffleOptions = config.shuffleOptions;
    this.hideResultsUntilCloses = config.hideResultsUntilCloses;
    this.allowAddingOptions = config.allowAddingOptions;
    this.explanation = config.explanation;
    this.description = config.description;
    this.openPeriod = config.openPeriod;
    this.closeDate = config.closeDate;
    this.transports = ['telegram'];

    this.on('input', async function(msg, send, done) {
      // send/done compatibility for node-red < 1.0
      send = send || function() { node.send.apply(node, arguments) };
      done = done || function(error) { node.error.call(node, error, msg) };
      const sendPayload = appendPayload(send, msg);
      // check if valid message
      if (!isValidMessage(msg, node)) {
        return;
      }
      const chatId = getChatId(msg);
      const messageId = getMessageId(msg);
      const transport = getTransport(msg);
      const template = MessageTemplate(msg, node, { preserveNumbers: true });
      // check transport compatibility
      if (!ChatExpress.isSupported(transport, 'poll')) {
        done(`Node "poll" is not supported by ${transport} transport`);
        return;
      }

      // the poll type and the switches come from the editor, question, options and texts also from
      // msg.payload when empty in the editor
      const pollType = extractValue('string', 'pollType', node, msg, false) || 'regular';
      const isQuiz = pollType === 'quiz';
      const question = extractValue('string', 'question', node, msg, false);
      const options = extractValue('array', 'options', node, msg, false);
      const correctOptionIds = extractValue('array', 'correctOptionIds', node, msg, false);
      const explanation = extractValue('string', 'explanation', node, msg, false);
      const description = extractValue('string', 'description', node, msg, false);
      const openPeriod = extractValue(['number', 'string'], 'openPeriod', node, msg, false);
      const closeDate = extractValue(['number', 'string'], 'closeDate', node, msg, false);
      const isAnonymous = extractValue('boolean', 'isAnonymous', node, msg, false);
      const allowsMultipleAnswers = extractValue('boolean', 'allowsMultipleAnswers', node, msg, false);
      const allowsRevoting = extractValue('boolean', 'allowsRevoting', node, msg, false);
      const shuffleOptions = extractValue('boolean', 'shuffleOptions', node, msg, false);
      const hideResultsUntilCloses = extractValue('boolean', 'hideResultsUntilCloses', node, msg, false);
      const allowAddingOptions = extractValue('boolean', 'allowAddingOptions', node, msg, false);
      // channels only, no editor field
      const membersOnly = extractValue('boolean', 'membersOnly', node, msg, false);
      const countryCodes = extractValue('arrayOfString', 'countryCodes', node, msg, false);

      try {
        const rendered = await template({
          question,
          options: _.map(options, toOption),
          explanation,
          description,
          openPeriod,
          closeDate
        });
        // correct options from msg.payload win over the ones flagged in the options
        let quizCorrectOptionIds = null;
        if (isQuiz) {
          quizCorrectOptionIds = !_.isEmpty(correctOptionIds)
            ? correctOptionIds.map(toInteger)
            : rendered.options.reduce((ids, option, idx) => option.correct ? [...ids, idx] : ids, []);
        }

        const poll = {
          type: 'poll',
          pollType,
          question: rendered.question,
          options: rendered.options.map(option => ({ text: option.text })),
          correctOptionIds: quizCorrectOptionIds,
          // answers reach the flow only for non-anonymous polls
          isAnonymous: isAnonymous === true,
          allowsMultipleAnswers: allowsMultipleAnswers === true,
          // revoting a quiz would reveal the answer, leave the Telegram default (not allowed)
          allowsRevoting: !isQuiz && _.isBoolean(allowsRevoting) ? allowsRevoting : null,
          shuffleOptions: shuffleOptions === true,
          hideResultsUntilCloses: hideResultsUntilCloses === true,
          allowAddingOptions: !isQuiz && allowAddingOptions === true,
          explanation: isQuiz && !isBlank(rendered.explanation) ? rendered.explanation : null,
          description: !isBlank(rendered.description) ? rendered.description : null,
          openPeriod: toInteger(rendered.openPeriod),
          closeDate: toUnixTime(rendered.closeDate),
          membersOnly: membersOnly === true ? true : null,
          countryCodes: !_.isEmpty(countryCodes) ? countryCodes : null,
          chatId,
          messageId,
          inbound: false
        };

        const errors = validators.pollErrors(poll);
        if (errors != null) {
          lcd.node(errors, { title: 'Invalid poll', node });
          done('Invalid poll: ' + flattenValidationErrors(errors));
          return;
        }

        sendPayload(poll);
        done();
      } catch(e) {
        done(e);
      }
    });
  }

  RED.nodes.registerType('chatbot-poll', ChatBotPoll);
};
