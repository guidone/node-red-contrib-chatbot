const fs = require('fs');
const path = require('path');
const assert = require('chai').assert;
const RedStub = require('../lib/red-stub');
const validators = require('../lib/helpers/validators');
const WidgetBlock = require('../nodes/chatbot-widget');
const WidgetAnswerBlock = require('../nodes/chatbot-widget-answer');

require('../lib/platforms/telegram');

// a fresh stub for each test, an error in a test would otherwise leak into the next one
const run = (Block, config, payload = {}, context = {}, prepare = () => {}) => {
  const RED = RedStub();
  const msg = RED.createMessage(payload, 'telegram');
  prepare(msg);
  RED.node.config(config);
  msg.chat().set(context);
  Block(RED);
  RED.node.get().emit('input', msg);
  return RED.node.get().await().then(() => RED.node.message());
};

const expectError = (promise, text) => promise.then(
  () => assert.fail('should have been rejected'),
  error => assert.include(error, text)
);

// a message in reply to a widget-query event, after the flow replaced msg.payload
const fromWidgetQuery = (fields = {}) => msg => {
  Object.assign(msg.originalMessage, { widgetQueryId: 'query-1', messageId: 1000, ...fields });
};

const send = (overrides = {}) => ({
  mode: 'send',
  html: '',
  width: '',
  height: '',
  publicData: '',
  chatData: '',
  caption: '',
  allowQueries: false,
  isShared: false,
  widgetId: '',
  widgetMessageId: '',
  cacheTime: '',
  ...overrides
});

// the default HTML of a new Widget node, a template literal in the editor, as the browser evaluates it
const defaultWidgetHtml = () => {
  const editor = fs.readFileSync(path.join(__dirname, '../nodes/chatbot-widget.html'), 'utf8');
  const match = editor.match(/var DEFAULT_HTML = `([\s\S]*?)`;/);
  assert.isNotNull(match, 'DEFAULT_HTML not found in the editor');
  // eslint-disable-next-line no-new-func
  return new Function('return `' + match[1] + '`;')();
};

describe('Widget node', () => {

  it('starts new widgets with a Tailwind card that sends data to the bot, within the Telegram limits', () => {
    const html = defaultWidgetHtml();
    assert.isNull(validators.widgetErrors({ html }));
    // the escapes of the template literal are resolved
    assert.include(html, '.dark .dark\\:bg-slate-800{');
    assert.include(html, '</script>');
    assert.notInclude(html, '<\\/script>');
    // no external resources, they can't load in a widget
    assert.notMatch(html, /<link|src=|@import|https?:\/\//);
    // the data sent fits the 64 bytes of a request
    assert.include(html, 'W.request(JSON.stringify({ action: \'hello\', value: 42 }))');
    assert.isAtMost(Buffer.byteLength(JSON.stringify({ action: 'hello', value: 42 })), 64);
  });

  it('prepares a new widget from the editor, templating everything but the HTML', async () => {
    const message = await run(
      WidgetBlock,
      send({
        html: '<script>var state = {{}};</script><p>{{firstName}}</p>',
        width: '0',
        height: '120',
        publicData: '{"count": {{count}}}',
        caption: 'Hi {{firstName}}',
        allowQueries: true,
        isShared: true
      }),
      {},
      { firstName: 'Guido', count: 3 }
    );
    const widget = message.payload;
    assert.equal(widget.type, 'widget');
    assert.equal(widget.html, '<script>var state = {{}};</script><p>{{firstName}}</p>');
    assert.equal(widget.width, 0);
    assert.equal(widget.height, 120);
    assert.equal(widget.publicData, '{"count": 3}');
    assert.isNull(widget.chatData);
    assert.equal(widget.caption, 'Hi Guido');
    assert.isTrue(widget.allowQueries);
    assert.isTrue(widget.isShared);
    assert.isNull(widget.widgetId);
    assert.equal(widget.chatId, 42);
    assert.isFalse(widget.inbound);
  });

  it('takes the empty fields from msg.payload, objects as JSON', async () => {
    const message = await run(WidgetBlock, send(), {
      html: '<p>Hi</p>',
      publicData: { count: 0 },
      chatData: '{"seen":false}',
      height: 80
    });
    const widget = message.payload;
    assert.equal(widget.html, '<p>Hi</p>');
    assert.equal(widget.publicData, '{"count":0}');
    assert.equal(widget.chatData, '{"seen":false}');
    assert.equal(widget.height, 80);
    assert.isNull(widget.width);
    assert.isNull(widget.caption);
  });

  it('rejects a widget without HTML or too large', async () => {
    await expectError(run(WidgetBlock, send()), 'Missing widget HTML');
    await expectError(run(WidgetBlock, send({ html: 'x'.repeat(32769) })), 'at most 32768 bytes');
    await expectError(run(WidgetBlock, send({ html: '<p>Hi</p>', width: 'wide' })), 'whole number of pixels');
  });

  it('sends a shared widget again by the id in the chat context', async () => {
    const message = await run(
      WidgetBlock,
      send({ mode: 'shared', html: '<p>Ignored</p>', widgetId: '{{widgetId}}', chatData: '{"seen":true}' }),
      {},
      { widgetId: 'widget-1' }
    );
    const widget = message.payload;
    assert.equal(widget.type, 'widget');
    assert.equal(widget.widgetId, 'widget-1');
    assert.equal(widget.chatData, '{"seen":true}');
    assert.isUndefined(widget.html);
    assert.isUndefined(widget.publicData);
  });

  it('rejects a shared widget without id', async () => {
    await expectError(run(WidgetBlock, send({ mode: 'shared' })), 'Missing widget id');
  });

  it('updates the data of the widget message in the chat context', async () => {
    const message = await run(
      WidgetBlock,
      send({ mode: 'update', target: 'message', widgetMessageId: '{{widgetMessageId}}', chatData: '{"turn":{{turn}}}' }),
      {},
      { widgetMessageId: 1000, turn: 2 }
    );
    const update = message.payload;
    assert.equal(update.type, 'widget-data');
    assert.equal(update.widgetMessageId, 1000);
    assert.isNull(update.inlineMessageId);
    assert.isNull(update.widgetId);
    assert.equal(update.chatData, '{"turn":2}');
    assert.isNull(update.publicData);
    assert.isNull(update.cacheTime);
  });

  it('updates the widget message that sent the query', async () => {
    const message = await run(
      WidgetBlock,
      send({ mode: 'update', target: 'message' }),
      { publicData: { count: 1 } },
      {},
      fromWidgetQuery()
    );
    assert.equal(message.payload.widgetMessageId, 1000);
    assert.equal(message.payload.publicData, '{"count":1}');
  });

  it('updates the inline widget message that sent the query', async () => {
    const message = await run(
      WidgetBlock,
      send({ mode: 'update', target: 'message', chatData: '{}' }),
      {},
      {},
      fromWidgetQuery({ messageId: undefined, inlineMessageId: 'inline-1' })
    );
    assert.isNull(message.payload.widgetMessageId);
    assert.equal(message.payload.inlineMessageId, 'inline-1');
  });

  it('updates the shared widget that sent the query, with the refresh period', async () => {
    const message = await run(
      WidgetBlock,
      send({ mode: 'update', target: 'shared', publicData: '{"count":{{count}}}', chatData: '{"ignored":true}', cacheTime: '10' }),
      {},
      { count: 7 },
      fromWidgetQuery({ widgetId: 'widget-1' })
    );
    const update = message.payload;
    assert.equal(update.widgetId, 'widget-1');
    assert.equal(update.publicData, '{"count":7}');
    assert.equal(update.cacheTime, 10);
    // chat data belongs to a message, not to a shared widget
    assert.isNull(update.chatData);
    assert.isNull(update.widgetMessageId);
  });

  it('rejects an update without a widget to update', async () => {
    await expectError(
      run(WidgetBlock, send({ mode: 'update', target: 'message', publicData: '{}' })),
      'Missing the widget to update'
    );
    await expectError(
      run(WidgetBlock, send({ mode: 'update', target: 'shared', publicData: '{}' })),
      'Missing widget id'
    );
    await expectError(
      run(WidgetBlock, send({ mode: 'update', target: 'shared', widgetId: 'widget-1', publicData: '{}', cacheTime: '1' })),
      'from 5 to 3600'
    );
  });
});

describe('Widget Answer node', () => {

  it('answers the query of a widget-query event with a template', async () => {
    const message = await run(
      WidgetAnswerBlock,
      { answer: '{"count": {{count}}}' },
      { type: 'event', eventType: 'widget-query', widgetQueryId: 'query-1', data: 'inc' },
      { count: 4 }
    );
    assert.deepEqual(message.payload, {
      type: 'widget-answer',
      widgetQueryId: 'query-1',
      data: '{"count": 4}',
      chatId: 42,
      inbound: false
    });
  });

  it('takes the answer from msg.payload.answer and the query from msg.originalMessage', async () => {
    const message = await run(WidgetAnswerBlock, { answer: '' }, { answer: { count: 5 } }, {}, fromWidgetQuery());
    assert.equal(message.payload.widgetQueryId, 'query-1');
    assert.equal(message.payload.data, '{"count":5}');
  });

  it('does not echo the query back: an empty answer has no data', async () => {
    const message = await run(
      WidgetAnswerBlock,
      { answer: '' },
      { type: 'event', eventType: 'widget-query', widgetQueryId: 'query-1', data: 'inc' }
    );
    assert.isNull(message.payload.data);
  });

  it('rejects a message that is not a widget query, or a too long answer', async () => {
    await expectError(run(WidgetAnswerBlock, { answer: 'ok' }, { content: 'hello' }), 'Missing widgetQueryId');
    await expectError(
      run(WidgetAnswerBlock, { answer: 'x'.repeat(1025) }, {}, {}, fromWidgetQuery()),
      'at most 1024 bytes'
    );
  });
});
