const _ = require('lodash');
const { ChatExpress } = require('chat-platform');
const {
  isValidMessage,
  getChatId,
  getTransport,
  extractValue,
  appendPayload,
  flattenValidationErrors
} = require('../lib/helpers/utils');
const MessageTemplate = require('../lib/message-template-async');
const GlobalContextHelper = require('../lib/helpers/global-context-helper');
const validators = require('../lib/helpers/validators');
const lcd = require('../lib/helpers/lcd');

// the query id is in the widget-query event, or in msg.originalMessage if the flow replaced msg.payload
const getWidgetQueryId = msg => {
  if (msg.payload != null && !_.isEmpty(msg.payload.widgetQueryId)) {
    return msg.payload.widgetQueryId;
  }
  return msg.originalMessage != null && !_.isEmpty(msg.originalMessage.widgetQueryId)
    ? msg.originalMessage.widgetQueryId
    : null;
};

module.exports = function(RED) {
  const globalContextHelper = GlobalContextHelper(RED);

  function ChatBotWidgetAnswer(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    globalContextHelper.init(this.context().global);
    this.answer = config.answer;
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
      const transport = getTransport(msg);
      // check transport compatibility
      if (!ChatExpress.isSupported(transport, 'widget-answer')) {
        done(`Node "widget answer" is not supported by ${transport} transport`);
        return;
      }
      const widgetQueryId = getWidgetQueryId(msg);
      if (widgetQueryId == null) {
        done('Missing widgetQueryId, use the Widget Answer node in reply to a "widget-query" event');
        return;
      }

      try {
        // "answer" and not "data": msg.payload.data of the widget-query event is the query itself
        const answer = extractValue(['string', 'object'], 'answer', node, msg, false);
        const template = MessageTemplate(msg, node, { preserveNumbers: true });
        const rendered = await template({ answer });
        let data = null;
        if (rendered.answer != null) {
          data = _.isString(rendered.answer) ? rendered.answer : JSON.stringify(rendered.answer);
        }

        const payload = { type: 'widget-answer', widgetQueryId, data };
        const errors = validators.widgetAnswerErrors(payload);
        if (errors != null) {
          lcd.node(errors, { title: 'Invalid widget answer', node });
          done('Invalid widget answer: ' + flattenValidationErrors(errors));
          return;
        }

        sendPayload({ ...payload, chatId: getChatId(msg), inbound: false });
        done();
      } catch(e) {
        done(e);
      }
    });
  }

  RED.nodes.registerType('chatbot-widget-answer', ChatBotWidgetAnswer);
};
