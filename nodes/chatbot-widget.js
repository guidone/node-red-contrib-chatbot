const _ = require('lodash');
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

const MODES = ['send', 'shared', 'update'];

const isBlank = value => value == null || (_.isString(value) && _.isEmpty(value.trim()));

// null if not set, NaN if not a whole number (the validator reports it)
const toInteger = value => {
  if (isBlank(value)) {
    return null;
  }
  return /^\s*\d+\s*$/.test(String(value)) ? parseInt(value, 10) : NaN;
};

// public and chat data are strings for Telegram, objects from msg.payload are sent as JSON
const toData = value => {
  if (value == null) {
    return null;
  }
  return _.isString(value) ? value : JSON.stringify(value);
};

const toId = value => isBlank(value) ? null : String(value).trim();

module.exports = function(RED) {
  const globalContextHelper = GlobalContextHelper(RED);

  function ChatBotWidget(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    globalContextHelper.init(this.context().global);
    this.mode = config.mode;
    this.target = config.target;
    this.html = config.html;
    this.width = config.width;
    this.height = config.height;
    this.publicData = config.publicData;
    this.chatData = config.chatData;
    this.caption = config.caption;
    this.allowQueries = config.allowQueries;
    this.isShared = config.isShared;
    this.widgetId = config.widgetId;
    this.widgetMessageId = config.widgetMessageId;
    this.cacheTime = config.cacheTime;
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
      const mode = MODES.includes(node.mode) ? node.mode : 'send';
      // check transport compatibility
      if (!ChatExpress.isSupported(transport, mode === 'update' ? 'widget-data' : 'widget')) {
        done(`Node "widget" is not supported by ${transport} transport`);
        return;
      }
      // the editor fields come first, then msg.payload
      const value = (types, name) => extractValue(types, name, node, msg, false);
      // a widget-query event (or a message derived from it) carries the widget that sent the query
      const query = msg.originalMessage != null && msg.originalMessage.widgetQueryId != null
        ? msg.originalMessage
        : null;

      try {
        let payload;
        if (mode === 'send') {
          // the HTML is not templated: widget code can contain "{{", the dynamic content goes in the data
          const rendered = await template({
            width: value(['number', 'string'], 'width'),
            height: value(['number', 'string'], 'height'),
            publicData: toData(value(['string', 'object'], 'publicData')),
            chatData: toData(value(['string', 'object'], 'chatData')),
            caption: value('string', 'caption')
          });
          payload = {
            type: 'widget',
            html: value('string', 'html'),
            width: toInteger(rendered.width),
            height: toInteger(rendered.height),
            publicData: rendered.publicData,
            chatData: rendered.chatData,
            caption: !isBlank(rendered.caption) ? rendered.caption : null,
            allowQueries: value('boolean', 'allowQueries') === true,
            isShared: value('boolean', 'isShared') === true,
            widgetId: null
          };
        } else if (mode === 'shared') {
          const rendered = await template({
            widgetId: value('string', 'widgetId'),
            chatData: toData(value(['string', 'object'], 'chatData')),
            caption: value('string', 'caption')
          });
          payload = {
            type: 'widget',
            // an empty widget id is reported by the validator
            widgetId: rendered.widgetId != null ? String(rendered.widgetId).trim() : '',
            chatData: rendered.chatData,
            caption: !isBlank(rendered.caption) ? rendered.caption : null
          };
        } else {
          const shared = node.target === 'shared';
          const rendered = await template({
            widgetId: shared ? value('string', 'widgetId') : null,
            widgetMessageId: !shared ? value(['number', 'string'], 'widgetMessageId') : null,
            inlineMessageId: !shared ? value('string', 'inlineMessageId') : null,
            publicData: toData(value(['string', 'object'], 'publicData')),
            chatData: !shared ? toData(value(['string', 'object'], 'chatData')) : null,
            cacheTime: shared ? value(['number', 'string'], 'cacheTime') : null
          });
          let widgetId = toId(rendered.widgetId);
          let widgetMessageId = toInteger(rendered.widgetMessageId);
          let inlineMessageId = widgetMessageId == null ? toId(rendered.inlineMessageId) : null;
          // not set: update the widget that sent the query
          if (query != null) {
            if (shared && widgetId == null) {
              widgetId = toId(query.widgetId);
            } else if (!shared && widgetMessageId == null && inlineMessageId == null) {
              widgetMessageId = toInteger(query.messageId);
              inlineMessageId = widgetMessageId == null ? toId(query.inlineMessageId) : null;
            }
          }
          payload = {
            type: 'widget-data',
            // an empty widget id is reported by the validator
            widgetId: shared ? (widgetId != null ? widgetId : '') : null,
            widgetMessageId,
            inlineMessageId,
            publicData: rendered.publicData,
            chatData: rendered.chatData,
            cacheTime: toInteger(rendered.cacheTime)
          };
        }

        const errors = mode === 'update' ? validators.widgetDataErrors(payload) : validators.widgetErrors(payload);
        if (errors != null) {
          lcd.node(errors, { title: 'Invalid widget', node });
          done('Invalid widget: ' + flattenValidationErrors(errors));
          return;
        }

        sendPayload({ ...payload, chatId, messageId, inbound: false });
        done();
      } catch(e) {
        done(e);
      }
    });
  }

  RED.nodes.registerType('chatbot-widget', ChatBotWidget);
};
