var _ = require('lodash');
var _s = require('underscore.string');
var URL = require('url');
var mime = require('mime-types')
const zlib = require('zlib');

// currency code of Telegram Stars
const STARS_CURRENCY = 'XTR';
// Telegram widget limits (Bot API 10.4), sizes in UTF-8 bytes, caption in characters, cache time in seconds
const WIDGET_LIMITS = {
  html: 32768,
  // Telegram also checks the html compressed with zlib level 9
  compressedHtml: 4096,
  data: 1024,
  caption: 1024,
  minCacheTime: 5,
  maxCacheTime: 3600
};

const byteLength = value => Buffer.byteLength(value, 'utf8');

// public data, chat data and query answers are opaque strings (usually JSON), empty clears them
const widgetDataError = (value, label) => {
  if (value == null) {
    return null;
  }
  if (!_.isString(value)) {
    return `${label} must be a string, stringify JSON before sending it`;
  }
  if (byteLength(value) > WIDGET_LIMITS.data) {
    return `${label} must be at most ${WIDGET_LIMITS.data} bytes (UTF-8), it is ${byteLength(value)}`;
  }
  return null;
};

const widgetSizeError = (value, label) => value != null && !(Number.isInteger(value) && value >= 0)
  ? `${label} must be a whole number of pixels, 0 for automatic`
  : null;
// Telegram poll limits (Bot API 10.x), lengths in characters, periods in seconds
const POLL_LIMITS = {
  question: 300,
  options: 12,
  option: 100,
  explanation: 200,
  description: 1024,
  minPeriod: 5,
  maxPeriod: 2628000
};

var validators = {

  credentials: {
    cloudinary: function(obj) {
      return _.isObject(obj) && !_.isEmpty(obj.cloudName) && !_.isEmpty(obj.apiKey) && !_.isEmpty(obj.apiSecret);
    }
  },

  platform: {
    discord: function(config) {
      config = config || {};
      var result = {};
      _.extend(result, validators.platform.contextProvider(config));
      return _.keys(result).length === 0 ? null : result;
    },
    deepchat: function(config) {
      config = config || {};
      var result = {};
      if (!_.isString(config.botId) || _.isEmpty(config.botId)) {
        result.botId = 'Missing or invalid botId';
      } else if (config.botId.match(/^[A-Za-z0-9_-]+$/) == null) {
        result.botId = 'Invalid botId, only letters, digits, "-" and "_" are allowed';
      }
      if (config.timeout != null && !_.isNumber(config.timeout)) {
        result.timeout = 'Must be a number';
      }
      if (config.collectWindow != null && !_.isNumber(config.collectWindow)) {
        result.collectWindow = 'Must be a number';
      }
      if (config.publicUrl != null && !_.isEmpty(config.publicUrl) && !validators.url(config.publicUrl)) {
        result.publicUrl = 'Invalid Url';
      }
      _.extend(result, validators.platform.contextProvider(config));
      return _.keys(result).length === 0 ? null : result;
    },
    universal: function(/*config*/) {
      var result = {};
      return _.keys(result).length === 0 ? null : result;
    },
    viber: function(config) {
      config = config || {};
      var result = {};
      if (!_.isString(config.token) || _.isEmpty(config.token)) {
        result.token = 'Missing or invalid access token';
      }
      if (!_.isString(config.webhook) || !validators.url(config.webhook)) {
        result.webhook = 'Missing or invalid webhook';
      }

      return _.keys(result).length === 0 ? null : result;
    },
    slack: function(config) {
      config = config || {};
      var result = {};
      if (!_.isString(config.botname) || _.isEmpty(config.botname)) {
        result.token = 'Missing or invalid bot name';
      }
      if (!_.isString(config.token) || _.isEmpty(config.token)) {
        result.token = 'Missing or invalid access token';
      }
      if (!_.isString(config.signingSecret) || _.isEmpty(config.signingSecret)) {
        result.signingSecret = 'Missing or invalid signing secret';
      }
      if (!_.isString(config.serverPort) || _.isEmpty(config.serverPort)) {
        result.serverPort = 'Missing or invalid server port';
      }
      _.extend(result, validators.platform.contextProvider(config));
      return _.keys(result).length === 0 ? null : result;
    },
    facebook: function(config) {
      config = config || {};
      var result = {};
      if (!_.isString(config.token) || _.isEmpty(config.token)) {
        result.token = 'Missing or invalid access token';
      }
      if (!_.isString(config.verifyToken)) {
        result.token = 'Missing or invalid access verify token';
      }
      if (config.profileFields != null && !_.isString(config.profileFields)) {
        result.profileFields = 'Invalid list of profile fields';
      }
      if (!_.isString(config.appSecret) || _.isEmpty(config.appSecret)) {
        result.appSecret = 'Missing or invalid app secret';
      }
      _.extend(result, validators.platform.contextProvider(config));
      return _.keys(result).length === 0 ? null : result;
    },
    sinch: function(config) {
      config = config || {};
      var result = {};
      if (!_.isString(config.projectId) || _.isEmpty(config.projectId)) {
        result.projectId = 'Missing or invalid projectId';
      }
      if (!_.isString(config.appId) || _.isEmpty(config.appId)) {
        result.appId = 'Missing or invalid appId';
      }
      if (!_.isString(config.keyId) || _.isEmpty(config.keyId)) {
        result.keyId = 'Missing or invalid keyId';
      }
      if (!_.isString(config.keySecret) || _.isEmpty(config.keySecret)) {
        result.keySecret = 'Missing or invalid keySecret';
      }
      _.extend(result, validators.platform.contextProvider(config));
      return _.keys(result).length === 0 ? null : result;
    },
    telegram: function(config) {
      config = config || {};
      var result = {};
      if (!_.isString(config.token) || _.isEmpty(config.token)) {
        result.token = 'Missing or invalid access token';
      }
      if (config.polling != null && !_.isNumber(config.polling)) {
        result.polling = 'Must be a number';
      }
      if (config.connectMode != null && !_.includes(['polling', 'webHook'], config.connectMode)) {
        result.connectMode = 'Must be one of: polling, webHook';
      }
      if (config.connectMode === 'webHook' && !validators.url(config.webHook)) {
        result.webHook = 'Invalid Url';
      }
      if (config.connectMode === 'webHook' && !validators.secureUrl(config.webHook)) {
        result.webHook = 'Webhook Url must be secure (https)';
      }
      _.extend(result, validators.platform.contextProvider(config));
      return _.keys(result).length === 0 ? null : result;
    },
    contextProvider: function(config) {
      config = config || {};
      var result = {};
      var allowedContextProviders = ['memory', 'plain-file'];
      if (config.contextProvider != null && !_.includes(allowedContextProviders, config.contextProvider)) {
        result.contextProvider = 'Invalid context provider, must one of: ' + allowedContextProviders.join(', ');
      }
      if (config.contextParams != null && !_.isObject(config.contextParams)) {
        result.contextProvider = 'Must be a object';
      }
      return _.keys(result).length === 0 ? null : result;
    }
  },

  number: function(value) {
    return _.isNumber(value);
  },

  numberOrVariable: function(value) {
    return _.isNumber(value)
      ||
      (!_.isEmpty(value) && !isNaN(parseFloat(value)))
      ||
      (!_.isEmpty(value) && validators.isVariable(value));
  },

  shippingOption: function(element) {
    return _.isObject(element)
      && _.isString(element.id) && !_.isEmpty(element.id)
      && _.isString(element.label) && !_.isEmpty(element.label)
      && validators.numberOrVariable(element.amount);
  },

  shippingOptions: function(elements) {
    return _.isArray(elements)
      && !_.isEmpty(elements)
      && _.every(elements, function(element) {
        return validators.shippingOption(element);
      });
  },

  variable: function(element) {
    return _.isString(element) && element.match(/^\{\{[\.A-Za-z0-9_-]*\}\}$/) != null;
  },

  isVariable: function(value) {
    return validators.variable(value); // legacy
  },

  invoiceItem(element) {
    return validators.invoiceItemErrors(element) == null;
  },

  invoiceItemErrors(element) {
    let result = {};

    if (!_.isObject(element)) {
      result.price = 'Invalid price element';
    }
    if (!_.isString(element.label)) {
      result.label = 'Missing or invalid label';
    }
    if (!validators.numberOrVariable(element.amount)) {
      result.amount = 'Missing or invalid amount (must be number or variable)';
    }

    return !_.isEmpty(result) ? result : null;
  },

  invoiceItems(elements) {
    return validators.invoiceItemsErrors(elements) == null;
  },

  invoiceItemsErrors(elements) {
    let result = {};

    if (!_.isArray(elements)) {
      result.prices = 'Missing invoice items';
      return result;
    }
    if (_.isEmpty(elements)) {
      result.prices = 'Empty invoice items';
      return result;
    }
    // check each items
    elements.forEach((element, idx) => {
      const validate = validators.invoiceItemErrors(element);
      if (validate != null) {
        result[`prices[${idx}]`] = validate;
      }
    });

    return !_.isEmpty(result) ? result : null;
  },

  poll(poll) {
    return validators.pollErrors(poll) == null;
  },

  pollErrors(poll) {
    const result = {};
    const options = _.isArray(poll.options) ? poll.options : [];

    if (!validators.string(poll.question)) {
      result.question = 'Missing poll question';
    } else if (poll.question.length > POLL_LIMITS.question) {
      result.question = `Poll question must be at most ${POLL_LIMITS.question} characters`;
    }
    if (!['regular', 'quiz'].includes(poll.pollType)) {
      result.pollType = 'Poll type must be one of: regular, quiz';
    }
    if (options.length < 1 || options.length > POLL_LIMITS.options) {
      result.options = `A poll must have from 1 to ${POLL_LIMITS.options} options`;
    }
    options.forEach((option, idx) => {
      if (!_.isObject(option) || !validators.string(option.text)) {
        result[`options[${idx}]`] = 'Missing option text';
      } else if (option.text.length > POLL_LIMITS.option) {
        result[`options[${idx}]`] = `Option text must be at most ${POLL_LIMITS.option} characters`;
      }
    });
    if (poll.pollType === 'quiz') {
      const correctOptionIds = poll.correctOptionIds;
      if (!_.isArray(correctOptionIds) || _.isEmpty(correctOptionIds)) {
        result.correctOptionIds = 'A quiz needs at least one correct option';
      } else if (!_.every(correctOptionIds, id => Number.isInteger(id) && id >= 0 && id < options.length)) {
        result.correctOptionIds = 'Correct options must be indexes of the options (starting from 0)';
      } else if (_.uniq(correctOptionIds).length !== correctOptionIds.length) {
        result.correctOptionIds = 'Correct options must be unique';
      }
      if (_.isString(poll.explanation) && poll.explanation.length > POLL_LIMITS.explanation) {
        result.explanation = `Explanation must be at most ${POLL_LIMITS.explanation} characters`;
      }
    }
    if (_.isString(poll.description) && poll.description.length > POLL_LIMITS.description) {
      result.description = `Description must be at most ${POLL_LIMITS.description} characters`;
    }
    if (poll.openPeriod != null && poll.closeDate != null) {
      result.openPeriod = 'Use either an open period or a close date, not both';
    }
    if (poll.openPeriod != null
      && !(Number.isInteger(poll.openPeriod) && poll.openPeriod >= POLL_LIMITS.minPeriod && poll.openPeriod <= POLL_LIMITS.maxPeriod)) {
      result.openPeriod = `Open period must be from ${POLL_LIMITS.minPeriod} to ${POLL_LIMITS.maxPeriod} seconds`;
    }
    if (poll.closeDate != null) {
      const secondsFromNow = poll.closeDate - Math.floor(Date.now() / 1000);
      if (!Number.isInteger(poll.closeDate)) {
        result.closeDate = 'Invalid close date';
      } else if (secondsFromNow < POLL_LIMITS.minPeriod || secondsFromNow > POLL_LIMITS.maxPeriod) {
        result.closeDate = `Close date must be from ${POLL_LIMITS.minPeriod} to ${POLL_LIMITS.maxPeriod} seconds in the future`;
      }
    }

    return !_.isEmpty(result) ? result : null;
  },

  // a widget message: a new widget (html) or a shared widget sent again (widgetId)
  widgetErrors(widget) {
    const result = {};

    if (widget.widgetId != null) {
      if (!validators.string(widget.widgetId)) {
        result.widgetId = 'Missing widget id';
      }
      if (widget.html != null) {
        result.html = 'Send either the HTML of a new widget or the id of a shared widget, not both';
      }
    } else {
      const { html } = widget;
      if (!validators.string(html)) {
        result.html = 'Missing widget HTML';
      } else if (html.includes('\u0000')) {
        result.html = 'Widget HTML must not contain NUL characters';
      } else if (byteLength(html) > WIDGET_LIMITS.html) {
        result.html = `Widget HTML must be at most ${WIDGET_LIMITS.html} bytes (UTF-8), it is ${byteLength(html)}`;
      } else {
        const compressed = zlib.deflateSync(html, { level: 9 }).length;
        if (compressed > WIDGET_LIMITS.compressedHtml) {
          result.html = `Widget HTML must be at most ${WIDGET_LIMITS.compressedHtml} bytes once compressed, it is ${compressed}`;
        }
      }
      const widthError = widgetSizeError(widget.width, 'Width');
      if (widthError != null) {
        result.width = widthError;
      }
      const heightError = widgetSizeError(widget.height, 'Height');
      if (heightError != null) {
        result.height = heightError;
      }
      const publicDataError = widgetDataError(widget.publicData, 'Public data');
      if (publicDataError != null) {
        result.publicData = publicDataError;
      }
    }
    const chatDataError = widgetDataError(widget.chatData, 'Chat data');
    if (chatDataError != null) {
      result.chatData = chatDataError;
    }
    if (_.isString(widget.caption) && widget.caption.length > WIDGET_LIMITS.caption) {
      result.caption = `Caption must be at most ${WIDGET_LIMITS.caption} characters`;
    }

    return !_.isEmpty(result) ? result : null;
  },

  // an update of the data of a widget: one message (widgetMessageId or inlineMessageId) or a shared
  // widget everywhere (widgetId)
  widgetDataErrors(update) {
    const result = {};
    const targets = _.filter([update.widgetMessageId, update.inlineMessageId, update.widgetId], target => target != null);

    if (targets.length === 0) {
      result.widgetMessageId = 'Missing the widget to update: a message id, an inline message id or a shared widget id';
    } else if (targets.length > 1) {
      result.widgetMessageId = 'Set only one of message id, inline message id and shared widget id';
    }
    if (update.widgetId != null) {
      if (!validators.string(update.widgetId)) {
        result.widgetId = 'Missing widget id';
      }
      if (update.publicData == null) {
        result.publicData = 'Missing public data, a shared widget is updated with new public data';
      }
      if (update.chatData != null) {
        result.chatData = 'Chat data belongs to a single message, update it with the message id';
      }
      if (update.cacheTime != null && !(Number.isInteger(update.cacheTime)
        && update.cacheTime >= WIDGET_LIMITS.minCacheTime && update.cacheTime <= WIDGET_LIMITS.maxCacheTime)) {
        result.cacheTime = `Cache time must be from ${WIDGET_LIMITS.minCacheTime} to ${WIDGET_LIMITS.maxCacheTime} seconds`;
      }
    } else {
      if (update.widgetMessageId != null && !(Number.isInteger(update.widgetMessageId) && update.widgetMessageId > 0)) {
        result.widgetMessageId = 'Invalid message id';
      }
      if (update.inlineMessageId != null && !validators.string(update.inlineMessageId)) {
        result.inlineMessageId = 'Invalid inline message id';
      }
      if (update.publicData == null && update.chatData == null) {
        result.publicData = 'Nothing to update, set the public data, the chat data or both';
      }
      if (update.cacheTime != null) {
        result.cacheTime = 'Cache time applies only to shared widgets';
      }
    }
    const publicDataError = widgetDataError(update.publicData, 'Public data');
    if (publicDataError != null) {
      result.publicData = publicDataError;
    }
    const chatDataError = widgetDataError(update.chatData, 'Chat data');
    if (chatDataError != null && result.chatData == null) {
      result.chatData = chatDataError;
    }

    return !_.isEmpty(result) ? result : null;
  },

  // the answer to a widget query
  widgetAnswerErrors(answer) {
    const result = {};

    if (!validators.string(answer.widgetQueryId)) {
      result.widgetQueryId = 'Missing widget query id, answer a "widget-query" event';
    }
    const dataError = widgetDataError(answer.data, 'Answer data');
    if (dataError != null) {
      result.data = dataError;
    }

    return !_.isEmpty(result) ? result : null;
  },

  invoice(invoice) {
    return validators.invoiceErrors(invoice) == null;
  },

  invoiceErrors(invoice) {
    let result = {};

    if (!validators.string(invoice.title)) {
      result.title = 'Missing invoice title';
    }
    if (!validators.string(invoice.description)) {
      result.description = 'Missing invoice description';
    }
    if (!validators.string(invoice.payload)) {
      result.payload = 'Missing invoice payload';
    }
    if (!validators.string(invoice.currency)) {
      result.currency = 'Missing currency';
    }
    if (!validators.invoiceItems(invoice.prices)) {
      result = { ...validators.invoiceItemsErrors(invoice.prices), ...result };
    } else if (invoice.currency === STARS_CURRENCY) {
      // Telegram Stars invoices have exactly one item, priced in whole Stars
      if (invoice.prices.length !== 1) {
        result.prices = 'Telegram Stars (XTR) invoices must have exactly one item';
      } else if (!/^[1-9][0-9]*$/.test(String(invoice.prices[0].amount).trim())) {
        result['prices[0]'] = { amount: 'Telegram Stars amount must be a whole number greater than zero' };
      }
    }
    // check photo
    if (!_.isEmpty(invoice.photoUrl)) {
      if (!validators.integer(invoice.photoWidth)) {
        result.photoWidth = 'Missing or invalid photoWidth';
      }
      if (!validators.integer(invoice.photoHeight)) {
        result.photoHeight = 'Missing or invalid photoHeight';
      }
    }

    return !_.isEmpty(result) ? result : null;
  },

  float: function(value) {
    return !isNaN(parseFloat(value));
  },

  button: function(button) {
    return _.isObject(button) && (button.type != null || validators.buttons(button.items));
  },

  buttons: function(buttons) {
    return _.isArray(buttons)
      && !_.isEmpty(buttons)
      && _.every(buttons, function(button) {
        return validators.button(button);
      });
  },

  genericTemplateElements: function(elements) {
    return _.isArray(elements)
      && !_.isEmpty(elements)
      && _.every(elements, element => validators.genericTemplateElement(element));
  },

  genericTemplateElement: function(element) {
    return _.isObject(element)
      && !_.isEmpty(element.title)
      && _.isString(element.title)
      && _.isArray(element.buttons)
      && (element.buttons.length === 0 || validators.buttons(element.buttons));
  },

  productTemplateElements: function(elements) {
    return _.isArray(elements)
      && !_.isEmpty(elements)
      && _.every(elements, element => validators.productTemplateElement(element));
  },

  productTemplateElement: function(element) {
    return _.isObject(element) && element.id != null;
  },

  buttonTemplateElements: function(elements) {
    return _.isArray(elements)
      && !_.isEmpty(elements)
      && _.every(elements, element => validators.buttonTemplateElement(element));
  },

  buttonTemplateElement: function(element) {
    return _.isObject(element)
      && !_.isEmpty(element.text)
      && _.isString(element.text)
      && _.isArray(element.buttons)
      && (element.buttons.length === 0 || validators.buttons(element.buttons));
  },

  filepath(filepath) {
    return _s.startsWith(filepath, './')
      || _s.startsWith(filepath, '../')
      || _s.startsWith(filepath, '/')
      || _s.startsWith(filepath, '__tests__');
  },

  url: function(url) {
    if (!_.isString(url)) {
      return false;
    }
    var myUrl = URL.parse(url);
    return _.isString(url) && !_.isEmpty(myUrl.host) && !_.isEmpty(myUrl.hostname) && !_.isEmpty(myUrl.protocol)
      && myUrl.hostname.indexOf('.') !== -1;
  },

  secureUrl: function(url) {
    return validators.url(url) && url.toLowerCase().startsWith('https');
  },

  buffer: function(buffer) {
    return buffer instanceof Buffer;
  },

  string: function(value) {
    return _.isString(value) && !_.isEmpty(value);
  },

  boolean: function(value) {
    return _.isBoolean(value);
  },

  array: function(value) {
    return _.isArray(value) && !_.isEmpty(value);
  },

  nlpToken: function(token) {
    return token != null && token.match(/^([a-zA-Z0-9%$£# ]{1,}){0,1}(\[[a-zA-Z0-9]{1,}\]){0,1}(->[a-zA-Z0-9_]{1,}){0,1}$/) != null;
  },

  nlpTokens: function(tokens) {
    return !_.isEmpty(tokens) && _.every(tokens.split(','), function(token) {
      return validators.nlpToken(token);
    });
  },

  integer: function(value) {
    return !isNaN(parseInt(value, 10));
  },

  messages: function(value) {
    return !_.isEmpty(value) && _.isArray(value) && _.every(value, function(message) {
      // in node config elements are object, in payload are just strings
      return _.isObject(message) ? !_.isEmpty(message.message) : !_.isEmpty(message);
    });
  },

  /**
   * arrayOfMessage
   * Test if the value is a valid RedBog message (the format the nodes exchange between them), useful to tell if the computed
   * message is to be chained with the inbound payload or it should be just replaced
   * @param {Any} value
   */
  arrayOfMessage: function(value) {
    return _.isArray(value) && _.every(value, item => _.isObject(item) && item.inbound === false);
  },

  filenameIsImage: function(str) {
    if (!_.isEmpty(str)) {
      var mimeType = mime.lookup(str);
      return mimeType.indexOf('image') !== -1;
    }
    return false;
  },

  path: function(value) {
    return typeof value === 'string' && value.length !== 0 && value.match(/^[A-Za-z0-9_-]*$/);
  }

};
module.exports = validators;
