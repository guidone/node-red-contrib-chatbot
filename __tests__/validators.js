var _ = require('lodash');
var crypto = require('crypto');
var assert = require('chai').assert;
var validators = require('../lib/helpers/validators');

describe('Validators', function() {

  it('validate a button', function() {
    assert.isFalse(validators.button({}));
    assert.isFalse(validators.button({type: null}));
    assert.isFalse(validators.button());
    assert.isTrue(validators.button({type: 'url'}));
    assert.isTrue(validators.button({type: 'share'}));
    assert.isTrue(validators.button({type: 'postback'}));
  });

  it('validate buttons', function() {
    assert.isFalse(validators.buttons([]));
    assert.isFalse(validators.buttons([{}]));
    assert.isTrue(validators.buttons([{type: 'url'}]));
    assert.isTrue(validators.buttons([{type: 'postback'}, {type: 'url'}]));
    assert.isTrue(validators.buttons([
      {type: 'postback'},
      {label: 'subitems', items: [{type: 'postback'}, {type: 'url'}]}
      ]));
    assert.isFalse(validators.buttons([{type: 'postback'}, {type: 'url'}, {}]));
    assert.isFalse(validators.buttons([{type: 'wrong-type'}, {type: 'url'}, {}]));
  });

  it('validate a generic template', function() {
    assert.isFalse(validators.genericTemplateElement({}));
    assert.isFalse(validators.genericTemplateElement({title: 'title'}));
    assert.isTrue(validators.genericTemplateElement({
      title: 'title',
      buttons: [{type: 'postback'}, {type: 'url'}]
    }));
    assert.isTrue(validators.genericTemplateElement({
      title: 'title',
      subtitle: 'subtittle',
      buttons: [{type: 'postback'}, {type: 'url'}, {type: 'share'}]
    }));
    assert.isFalse(validators.genericTemplateElement({
      title: 'title',
      subtitle: 'subtittle',
      buttons: [{type: 'postback'}, {type: 'url'}, {}]
    }));
  });

  it('validate a generic template array', function() {
    assert.isFalse(validators.genericTemplateElements([]));
    assert.isFalse(validators.genericTemplateElements([{}]));
    assert.isFalse(validators.genericTemplateElements([
      {title: 'title'}
    ]));
    assert.isTrue(validators.genericTemplateElements([
      {title: 'title', buttons: [{type: 'postback'}, {type: 'url'}]}
    ]));
    assert.isTrue(validators.genericTemplateElements([
      {title: 'title', buttons: [{type: 'postback'}, {type: 'url'}]},
      {title: 'title2', subtitle: 'subtitle2', buttons: [{type: 'postback'}, {type: 'share'}]}
    ]));
    assert.isFalse(validators.genericTemplateElements([
      {title: 'title', buttons: [{type: 'postback'}, {type: 'url'}]},
      {title: 'title2', subtitle: 'subtitle2', buttons: [{type: 'postback'}, {type: 'share'}, {}]}
    ]));
  });

  it('validates a file path', function() {
    assert.isFalse(validators.filepath('not a real path'));
    assert.isTrue(validators.filepath('/dir/file.mp3'));
    assert.isTrue(validators.filepath('/dir/test'));
    assert.isTrue(validators.filepath('./dir/test'));
    assert.isTrue(validators.filepath('../dir/test'));
  });

  it('validates a url', function() {
    assert.isFalse(validators.url('http://barabba'));
    assert.isFalse(validators.url('not a real url'));
    assert.isFalse(validators.url('http://'));
    assert.isFalse(validators.url('http://notld'));
    assert.isTrue(validators.url('http://domain.it'));
    assert.isTrue(validators.url('http://host.com//dir/file.mp3'));
    assert.isTrue(validators.url('https://hots.com/dir/file.mp3'));
    assert.isTrue(validators.url(' https://username:password@www.mydomain.it/cgi-bin'));
    assert.isTrue(validators.url(' https://username:password@www.mydomain.it:8184/cgi-bin/CGIProxy.fcgi?cmd=snapPicture2&usr=xxxxx&pwd=xxxxxxxx'));
    assert.isTrue(validators.url(' https://username:password@192.168.1.23:8184/cgi-bin/CGIProxy.fcgi?cmd=snapPicture2&usr=xxxxx&pwd=xxxxxxxx'));
  });

  it('validates a buffer', function() {
    assert.isFalse(validators.buffer('not a real buffer'));
    assert.isTrue(validators.buffer(new Buffer('just a buffer')));
  });

  it('validates a string', function() {
    assert.isFalse(validators.string(42));
    assert.isFalse(validators.string(''));
    assert.isFalse(validators.string({}));
    assert.isTrue(validators.string('test string'));
  });

  it('validates a boolean', function() {
    assert.isFalse(validators.boolean(42));
    assert.isFalse(validators.boolean(''));
    assert.isFalse(validators.boolean('true'));
    assert.isTrue(validators.boolean(true));
    assert.isTrue(validators.boolean(false));
  });

  it('validates an array', function() {
    assert.isFalse(validators.array(42));
    assert.isFalse(validators.array('[]'));
    assert.isFalse(validators.array([]));
    assert.isTrue(validators.array([1]));
    assert.isTrue(validators.array([1, 2]));
  });

  it('validates NLP token', function() {
    assert.isTrue(validators.nlpToken('is[verb]'));
    assert.isTrue(validators.nlpToken('[noun]->my_var'));
    assert.isTrue(validators.nlpToken('is[verb]->verb'));
    assert.isFalse(validators.nlpToken('is[verb'));
    assert.isFalse(validators.nlpToken('[verb]-'));
    assert.isFalse(validators.nlpToken('[verb]->['));
    assert.isFalse(validators.nlpToken('[verb]->'));
    assert.isFalse(validators.nlpToken('[]->var'));
  });

  it('validates NLP tokens', function() {
    assert.isTrue(validators.nlpTokens('is[verb],[noun]->my_var'));
    assert.isTrue(validators.nlpTokens('[noun]->my_var'));
    assert.isFalse(validators.nlpTokens('[noun->my_var'));
    assert.isFalse(validators.nlpTokens('is[verb],[noun->my_var'));
  });

  it('validates an integer', function() {
    assert.isTrue(validators.integer('42'));
    assert.isTrue(validators.integer('12'));
    assert.isFalse(validators.integer(''));
    assert.isFalse(validators.integer('fortytwo'));
    assert.isFalse(validators.integer('{{variable}}'));
  });

  it('validates a float', function() {
    assert.isTrue(validators.float('42.22'));
    assert.isTrue(validators.float('0042.2123123'));
    assert.isTrue(validators.float('12'));
    assert.isFalse(validators.float(''));
    assert.isFalse(validators.float('fortytwo'));
  });

  it('validates a variable', function() {
    assert.isTrue(validators.isVariable('{{price}}'));
    assert.isFalse(validators.isVariable('{{price{{'));
  });

  it('validates a Telegram price', function() {
    assert.isTrue(validators.invoiceItem({ label: 'Test', amount: '1.23' }));
    assert.isFalse(validators.invoiceItem({ label: 'Test', amount: '{{price{{' }));
  });

  it('validates a Telegram prices', function() {
    assert.isTrue(validators.invoiceItems([{ label: 'Test', amount: '1.23' }]));
    assert.isTrue(validators.invoiceItems([{ label: 'Test', amount: '1.23' }, { label: 'Test 2', amount: 1.23 }]));
    assert.isTrue(validators.invoiceItems([{ label: 'Test', amount: '{{price}}' }, { label: 'Test 2', amount: 1.23 }]));
    assert.isFalse(validators.invoiceItems([{ label: 'Test', amount: null }]));
    assert.isFalse(validators.invoiceItems([{ label: 'Test', amount: '{{price{{' }, { label: 'Test 2', amount: 1.23 }]));
    assert.isFalse(validators.invoiceItems([{ label: null, amount: '1.23' }]));
  });

  it('Validates a URL', function() {
    assert.isTrue(validators.url('http://www.google.com'));
    assert.isFalse(validators.secureUrl('http://www.google.com'));
    assert.isTrue(validators.secureUrl('https://www.google.com'));
    assert.isTrue(validators.url('http://www.google.com/barabba'));
    assert.isFalse(validators.url('www.google.com/barabba'));
    assert.isFalse(validators.url('http://google/barabba'));
  });

  it('validates a Telegram configuration', function() {
    var base = {
      token: 'xxx:xxxxyyyyyyzzzz',
      polling: 1000,
      contextProvider: 'memory',
      connectMode: 'polling'
    };

    assert.isNull(validators.platform.telegram(base));
    assert.isNull(validators.platform.telegram(_.extend({}, base, { connectMode: null })));
    assert.isNotNull(validators.platform.telegram(_.extend({}, base, { polling: 'aaaa'})));
    assert.isNotNull(validators.platform.telegram(_.extend({}, base, { connectMode: 'webHook' })));
    assert.isNull(validators.platform.telegram(_.extend({}, base, {
      connectMode: 'webHook',
      webHook: 'https://1234.endpoint.it/blabla'
    })));
    assert.isNotNull(validators.platform.telegram(_.extend({}, base, {
      connectMode: 'webHook',
      webHook: 'http://1234.endpoint.it/blabla'
    })));
    assert.isNotNull(validators.platform.telegram(_.extend({}, base, { token: null})));
    assert.isNotNull(validators.platform.telegram(_.extend({}, base, { token: ''})));
    assert.isNotNull(validators.platform.telegram(_.extend({}, base, { contextProvider: 'wrong_context'})));
  });

  it('validates a Slack configuration', function() {
    var base = {
      botname: 'guidone_bot',
      token: 'xoxb-00000000-1111111111111',
      serverPort: '3001',
      signingSecret: 'mysecret',
      contextProvider: 'memory',
      oauthToken: '12345678901234567890'
    };

    assert.isNull(validators.platform.slack(base));
    assert.isNotNull(validators.platform.slack(_.extend(base, { botname: null })));
    assert.isNotNull(validators.platform.slack(_.extend(base, { signingSecret: null })));
    assert.isNotNull(validators.platform.slack(_.extend(base, { serverPort: null })));
    assert.isNotNull(validators.platform.slack(_.extend(base, { token: null })));
    assert.isNotNull(validators.platform.slack(_.extend(base, { token: '' })));
    assert.isNotNull(validators.platform.slack(_.extend(base, { contextProvider: 'wrong_context' })));
  });

  it('validates a Facebook configuration', function() {
    var base = {
      token: 'xxxxyyyyzzzz',
      verifyToken: 'test',
      appSecret: 'xxxxyyyyyzzzz',
      contextProvider: 'memory'
    };

    assert.isNull(validators.platform.facebook(base));
    assert.isNull(validators.platform.facebook(_.extend({}, base, { profileFields: 'first_name'})));
    assert.isNotNull(validators.platform.facebook(_.extend({}, base, { appSecret: null})));
    assert.isNotNull(validators.platform.facebook(_.extend({}, base, { appSecret: ''})));
    assert.isNotNull(validators.platform.facebook(_.extend({}, base, { token: null})));
    assert.isNotNull(validators.platform.facebook(_.extend({}, base, { token: ''})));
    assert.isNotNull(validators.platform.facebook(_.extend({}, base, { contextProvider: 'wrong_context'})));
    assert.isNotNull(validators.platform.facebook(_.extend({}, base, { profileFields: 42})));
  });

  it('validates an invoice', function() {

    var invoice = {
      title: "PostCard Bot",
      description :"Payment for Guido's postcard",
      payload:"196520947",
      prices: [{"label":"Color Postcard 10x15 cm","amount":"2.49"}],
      photoUrl: "http://res.cloudinary.com/guido-bellomo/image/upload/v1523858227/lxgmygzcxdmf0cle8vmk.jpg",
      photoHeight: 960,
      photoWidth: 1280,
      currency: 'EUR'
    };

    assert.isTrue(validators.invoice(invoice));
    assert.isFalse(validators.invoice(Object.assign(invoice, { photoWidth: null })));
    assert.isFalse(validators.invoice(Object.assign(invoice, { photoWidth: '{{variable}}' })));
    assert.isFalse(validators.invoice(Object.assign(invoice, { photoHeight: null })));
    assert.isFalse(validators.invoice(Object.assign(invoice, { title: null })));
    assert.isFalse(validators.invoice(Object.assign(invoice, { payload: null })));
    assert.isFalse(validators.invoice(Object.assign(invoice, { prices: null })));
    assert.isFalse(validators.invoice(Object.assign(invoice, { currency: null })));
  });

  it('reports a missing photo height of an invoice without changing it', function() {
    const invoice = {
      title: 'PostCard Bot',
      description: 'Payment for a postcard',
      payload: '196520947',
      prices: [{ label: 'Color Postcard 10x15 cm', amount: '2.49' }],
      photoUrl: 'http://example.com/postcard.jpg',
      photoWidth: 1280,
      photoHeight: null,
      currency: 'EUR'
    };
    assert.deepEqual(validators.invoiceErrors(invoice), { photoHeight: 'Missing or invalid photoHeight' });
    assert.isNull(invoice.photoHeight);
  });

  it('validates a Telegram Stars invoice', function() {
    const invoice = prices => ({
      title: 'Premium',
      description: 'One month of premium',
      payload: 'order-2',
      currency: 'XTR',
      prices
    });

    assert.isTrue(validators.invoice(invoice([{ label: 'Premium', amount: '50' }])));
    assert.isTrue(validators.invoice(invoice([{ label: 'Premium', amount: 50 }])));
    assert.deepEqual(
      validators.invoiceErrors(invoice([{ label: 'A', amount: '50' }, { label: 'B', amount: '10' }])),
      { prices: 'Telegram Stars (XTR) invoices must have exactly one item' }
    );
    ['9.5', '0', '-5', '1e3'].forEach(amount => {
      assert.deepEqual(
        validators.invoiceErrors(invoice([{ label: 'Premium', amount }])),
        { 'prices[0]': { amount: 'Telegram Stars amount must be a whole number greater than zero' } },
        `amount ${amount}`
      );
    });
  });

  it('validates an array of messages', () => {

    assert.isTrue(validators.arrayOfMessage([
      { type: 'message', content: 'I am the previous message', chatId: 42, inbound: false },
      { type: 'inline-buttons', content: 'I am the previous message', chatId: 42, inbound: false }
    ]));
    assert.isFalse(validators.arrayOfMessage([
      { type: 'postback', content: 'I am the previous message', chatId: 42  },
      { type: 'url', content: 'I am the previous message', chatId: 42, inbound: false }
    ]))

  })

  it('validates a poll', () => {
    const poll = (overrides = {}) => ({
      pollType: 'quiz',
      question: 'Capital of Italy?',
      options: [{ text: 'Milan' }, { text: 'Rome' }],
      correctOptionIds: [1],
      openPeriod: null,
      closeDate: null,
      ...overrides
    });
    assert.isTrue(validators.poll(poll()));
    assert.isTrue(validators.poll(poll({ pollType: 'regular', correctOptionIds: null, options: [{ text: 'Only one' }] })));
    assert.isTrue(validators.poll(poll({ openPeriod: 2628000 })));
    assert.equal(validators.pollErrors(poll({ pollType: 'survey' })).pollType, 'Poll type must be one of: regular, quiz');
    assert.include(validators.pollErrors(poll({ correctOptionIds: [2] })).correctOptionIds, 'indexes of the options');
    assert.equal(validators.pollErrors(poll({ correctOptionIds: [1, 1] })).correctOptionIds, 'Correct options must be unique');
    assert.include(validators.pollErrors(poll({ question: 'x'.repeat(301) })).question, 'at most 300');
    assert.include(validators.pollErrors(poll({ options: [{ text: 'x'.repeat(101) }, { text: 'Rome' }] }))['options[0]'], 'at most 100');
    assert.equal(validators.pollErrors(poll({ options: [{ text: '' }, { text: 'Rome' }] }))['options[0]'], 'Missing option text');
    assert.include(validators.pollErrors(poll({ explanation: 'x'.repeat(201) })).explanation, 'at most 200');
    assert.include(validators.pollErrors(poll({ description: 'x'.repeat(1025) })).description, 'at most 1024');
    assert.include(validators.pollErrors(poll({ openPeriod: NaN })).openPeriod, 'from 5 to 2628000');
    assert.equal(validators.pollErrors(poll({ closeDate: NaN })).closeDate, 'Invalid close date');
  });

  it('validates a widget', () => {
    const widget = (overrides = {}) => ({
      html: '<div id="count">0</div><script>TelegramWidget.ready();</script>',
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
    const errors = overrides => validators.widgetErrors(widget(overrides)) || {};

    assert.isNull(validators.widgetErrors(widget()));
    assert.isNull(validators.widgetErrors(widget({
      publicData: 'x'.repeat(1024),
      chatData: 'x'.repeat(1024),
      caption: 'x'.repeat(1024)
    })));
    // empty data clears the state
    assert.isNull(validators.widgetErrors(widget({ publicData: '', chatData: '' })));
    // a shared widget sent again
    assert.isNull(validators.widgetErrors({ widgetId: 'widget-1', chatData: '{}', caption: null }));

    assert.equal(errors({ html: null }).html, 'Missing widget HTML');
    assert.equal(errors({ html: '' }).html, 'Missing widget HTML');
    assert.include(errors({ html: 'a\u0000b' }).html, 'NUL');
    // the size limit is in bytes, the compressed limit is checked as well
    assert.isUndefined(errors({ html: 'x'.repeat(32768) }).html);
    assert.include(errors({ html: 'x'.repeat(32769) }).html, 'at most 32768 bytes (UTF-8), it is 32769');
    assert.include(errors({ html: 'è'.repeat(16385) }).html, 'it is 32770');
    assert.include(errors({ html: crypto.randomBytes(6000).toString('base64') }).html, 'at most 4096 bytes once compressed');
    assert.include(errors({ width: -1 }).width, 'whole number of pixels');
    assert.include(errors({ height: 1.5 }).height, 'whole number of pixels');
    assert.include(errors({ height: NaN }).height, 'whole number of pixels');
    assert.include(errors({ publicData: 'è'.repeat(513) }).publicData, 'at most 1024 bytes (UTF-8), it is 1026');
    assert.include(errors({ publicData: { count: 0 } }).publicData, 'must be a string');
    assert.include(errors({ chatData: 'x'.repeat(1025) }).chatData, 'at most 1024 bytes');
    assert.include(errors({ caption: 'x'.repeat(1025) }).caption, 'at most 1024 characters');
    assert.equal(errors({ widgetId: '', html: null }).widgetId, 'Missing widget id');
    assert.include(errors({ widgetId: 'widget-1' }).html, 'not both');
  });

  it('validates a widget data update', () => {
    const errors = update => validators.widgetDataErrors(update) || {};

    assert.isNull(validators.widgetDataErrors({ widgetMessageId: 77, publicData: '{"count":1}' }));
    assert.isNull(validators.widgetDataErrors({ widgetMessageId: 77, chatData: '' }));
    assert.isNull(validators.widgetDataErrors({ inlineMessageId: 'inline-1', publicData: '{}', chatData: '{}' }));
    assert.isNull(validators.widgetDataErrors({ widgetId: 'widget-1', publicData: '{"count":1}', cacheTime: 5 }));
    assert.isNull(validators.widgetDataErrors({ widgetId: 'widget-1', publicData: '', cacheTime: 3600 }));

    assert.include(errors({ publicData: '{}' }).widgetMessageId, 'Missing the widget to update');
    assert.include(errors({ widgetMessageId: 77, widgetId: 'widget-1', publicData: '{}' }).widgetMessageId, 'only one');
    assert.include(errors({ widgetMessageId: 77, inlineMessageId: 'inline-1', publicData: '{}' }).widgetMessageId, 'only one');
    assert.equal(errors({ widgetMessageId: NaN, publicData: '{}' }).widgetMessageId, 'Invalid message id');
    assert.equal(errors({ widgetMessageId: 0, publicData: '{}' }).widgetMessageId, 'Invalid message id');
    assert.equal(errors({ inlineMessageId: '', publicData: '{}' }).inlineMessageId, 'Invalid inline message id');
    assert.include(errors({ widgetMessageId: 77 }).publicData, 'Nothing to update');
    assert.include(errors({ widgetMessageId: 77, publicData: '{}', cacheTime: 10 }).cacheTime, 'only to shared widgets');
    assert.equal(errors({ widgetId: '', publicData: '{}' }).widgetId, 'Missing widget id');
    assert.include(errors({ widgetId: 'widget-1' }).publicData, 'Missing public data');
    assert.include(errors({ widgetId: 'widget-1', publicData: '{}', chatData: '{}' }).chatData, 'single message');
    assert.include(errors({ widgetId: 'widget-1', publicData: '{}', cacheTime: 4 }).cacheTime, 'from 5 to 3600');
    assert.include(errors({ widgetId: 'widget-1', publicData: '{}', cacheTime: 3601 }).cacheTime, 'from 5 to 3600');
    assert.include(errors({ widgetMessageId: 77, publicData: 'x'.repeat(1025) }).publicData, 'at most 1024 bytes');
    assert.include(errors({ widgetMessageId: 77, chatData: 'x'.repeat(1025) }).chatData, 'at most 1024 bytes');
  });

  it('validates a widget query answer', () => {
    const errors = answer => validators.widgetAnswerErrors(answer) || {};

    assert.isNull(validators.widgetAnswerErrors({ widgetQueryId: 'query-1', data: '{"count":1}' }));
    assert.isNull(validators.widgetAnswerErrors({ widgetQueryId: 'query-1', data: null }));
    assert.isNull(validators.widgetAnswerErrors({ widgetQueryId: 'query-1', data: '' }));
    assert.isNull(validators.widgetAnswerErrors({ widgetQueryId: 'query-1', data: 'x'.repeat(1024) }));

    assert.include(errors({ widgetQueryId: null }).widgetQueryId, 'Missing widget query id');
    assert.include(errors({ widgetQueryId: '' }).widgetQueryId, 'Missing widget query id');
    assert.include(errors({ widgetQueryId: 'query-1', data: 'x'.repeat(1025) }).data, 'at most 1024 bytes');
  });

});
