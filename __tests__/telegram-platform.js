/* global jest */
const assert = require('chai').assert;
const { ContextProviders } = require('chat-platform');
const { Api, InputFile, TelegramApiError } = require('node-telegram-bot-api');
const Telegram = require('../lib/platforms/telegram');
const RedStub = require('../lib/red-stub');

const createServer = (options = {}) => {
  const RED = RedStub();
  const contextProvider = ContextProviders(RED).getProvider('memory');
  contextProvider.start();
  return Telegram.createServer({ RED, token: 'test-token', providerToken: 'provider-token', contextProvider, ...options });
};

// A fake node-telegram-bot-api Api client: records every call as [method, params]
const API_METHODS = [
  'sendMessage', 'sendPhoto', 'sendVideo', 'sendDocument', 'sendVoice', 'sendSticker', 'sendAnimation',
  'sendRichMessage', 'sendLocation', 'sendChatAction', 'sendInvoice', 'editMessageText',
  'editMessageReplyMarkup', 'deleteMessage', 'answerInlineQuery', 'answerShippingQuery',
  'answerCallbackQuery', 'answerPreCheckoutQuery', 'getFile'
];
const fakeApi = server => {
  const calls = [];
  const api = {};
  API_METHODS.forEach(method => {
    api[method] = async params => {
      calls.push([method, params]);
      return method === 'getFile' ? { file_path: 'photos/file_1.jpg' } : { message_id: 1000 };
    };
  });
  server.getOptions().connector = api;
  return calls;
};

const send = (server, payload) => server.send({
  originalMessage: { chatId: 42, messageId: 77 },
  chat: () => ({ set: async () => true, get: async () => null }),
  payload: { chatId: 42, inbound: false, ...payload }
});

describe('Telegram platform (node-telegram-bot-api v2)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('polling', () => {
    it('deletes the webhook before polling and confirms the handled updates on stop', async () => {
      const server = createServer({ connectMode: 'polling' });
      const receive = jest.spyOn(server, 'receive').mockImplementation(() => {});
      const deleteWebhook = jest.spyOn(Api.prototype, 'deleteWebhook').mockResolvedValue(true);
      let consumed;
      const batchConsumed = new Promise(resolve => consumed = resolve);
      let batches = 0;
      const getUpdates = jest.spyOn(Api.prototype, 'getUpdates').mockImplementation(async (params, signal) => {
        if (params.timeout === 0) {
          return [];
        }
        if (batches++ === 0) {
          return [{ update_id: 7, message: { chat: { id: 42 }, message_id: 1, text: 'hi' } }];
        }
        consumed();
        return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      });

      const options = server.getOptions();
      await options.onStart.call(server);
      assert.equal(deleteWebhook.mock.calls.length, 1);
      assert.instanceOf(options.connector, Api);
      await batchConsumed;
      assert.equal(receive.mock.calls.length, 1);
      assert.equal(getUpdates.mock.calls[0][0].timeout, 10);

      await options.onStop.call(server);
      // the last call confirms the handled update, so it's not delivered again on the next start
      assert.deepEqual(getUpdates.mock.calls[getUpdates.mock.calls.length - 1][0], { offset: 8, limit: 1, timeout: 0 });
      assert.isNull(options.connector);
      assert.isNull(options.pollingLoop);
    });

    it('starts polling even if the webhook cannot be removed', async () => {
      const server = createServer({ connectMode: 'polling' });
      jest.spyOn(Api.prototype, 'deleteWebhook').mockRejectedValue(new Error('getaddrinfo ENOTFOUND api.telegram.org'));
      const getUpdates = jest.spyOn(Api.prototype, 'getUpdates').mockImplementation(async (params, signal) => {
        if (params.timeout === 0) {
          return [];
        }
        return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      });
      const warning = new Promise(resolve => server.once('warning', resolve));
      const options = server.getOptions();
      await options.onStart.call(server);
      assert.include(await warning, 'Unable to remove the Telegram webhook');
      assert.isAbove(getUpdates.mock.calls.length, 0);
      await options.onStop.call(server);
    });

    it('reports a fatal polling error', async () => {
      const server = createServer({ connectMode: 'polling' });
      jest.spyOn(Api.prototype, 'deleteWebhook').mockResolvedValue(true);
      jest.spyOn(Api.prototype, 'getUpdates').mockRejectedValue(new TelegramApiError(401, 'Unauthorized'));
      const error = new Promise(resolve => server.once('error', resolve));
      const options = server.getOptions();
      await options.onStart.call(server);
      assert.include(await error, 'Telegram polling stopped: 401: Unauthorized');
      await options.onStop.call(server);
    });

    it('deletes the webhook on stop in webhook mode', async () => {
      const server = createServer({ connectMode: 'webHook', webHook: 'https://example.org/redbot/telegram' });
      const setWebhook = jest.spyOn(Api.prototype, 'setWebhook').mockResolvedValue(true);
      const deleteWebhook = jest.spyOn(Api.prototype, 'deleteWebhook').mockResolvedValue(true);
      const options = server.getOptions();
      await options.onStart.call(server);
      assert.equal(setWebhook.mock.calls[0][0].url, 'https://example.org/redbot/telegram');
      await options.onStop.call(server);
      assert.equal(deleteWebhook.mock.calls.length, 1);
      assert.isNull(options.connector);
    });
  });

  describe('outbound', () => {
    it('sends a text message with a single params object', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, {
        type: 'message',
        content: 'hello',
        params: { parseMode: 'HTML', disableWebPagePreview: true, replyToMessage: true, silent: true }
      });
      const [method, params] = calls[0];
      assert.equal(method, 'sendMessage');
      assert.equal(params.chat_id, 42);
      assert.equal(params.text, 'hello');
      assert.equal(params.parse_mode, 'HTML');
      assert.deepEqual(params.link_preview_options, { is_disabled: true });
      assert.deepEqual(params.reply_parameters, { message_id: 77 });
      assert.isTrue(params.disable_notification);
      assert.notProperty(params, 'disable_web_page_preview');
    });

    it('sends spoiler entities as an array and drops the parse mode', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'message', content: 'secret', params: { hasSpoiler: true, parseMode: 'HTML' } });
      const [, params] = calls[0];
      assert.deepEqual(params.entities, [{ offset: 0, length: 6, type: 'spoiler' }]);
      assert.isUndefined(params.parse_mode);
    });

    it('edits a message', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'message', content: 'edited', params: { modifyMessageId: 55 } });
      assert.deepEqual(calls[0], ['editMessageText', { chat_id: 42, message_id: 55, text: 'edited' }]);
    });

    it('sends a rich message', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'message', content: '<b>rich</b>', params: { richMessaging: true, parseMode: 'HTML' } });
      const [method, params] = calls[0];
      assert.equal(method, 'sendRichMessage');
      assert.equal(params.chat_id, 42);
      assert.deepEqual(params.rich_message, { html: '<b>rich</b>' });
    });

    it('sends inline buttons as a plain reply_markup object and keeps them for the callback answer', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      const buttons = [
        { type: 'postback', label: 'Yes', value: 'yes', answer: 'Great!' },
        { type: 'newline' },
        { type: 'url', label: 'Docs', url: 'https://example.org' }
      ];
      await send(server, { type: 'inline-buttons', content: 'Pick one', buttons });
      const [method, params] = calls[0];
      assert.equal(method, 'sendMessage');
      assert.deepEqual(params.reply_markup, {
        inline_keyboard: [
          [{ text: 'Yes', callback_data: 'yes' }],
          [{ text: 'Docs', url: 'https://example.org' }]
        ]
      });
      assert.deepEqual(server.getOptions().lastInlineButtons[42], buttons);
    });

    it('edits inline buttons', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, {
        type: 'inline-buttons',
        content: 'Changed',
        buttons: [{ type: 'postback', label: 'Ok', value: 'ok' }],
        params: { modifyMessageId: 55 }
      });
      assert.deepEqual(calls[0], ['editMessageText', { chat_id: 42, message_id: 55, text: 'Changed' }]);
      assert.deepEqual(calls[1], ['editMessageReplyMarkup', {
        chat_id: 42,
        message_id: 55,
        reply_markup: { inline_keyboard: [[{ text: 'Ok', callback_data: 'ok' }]] }
      }]);
    });

    it('sends keyboard buttons as objects', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, {
        type: 'telegram-buttons',
        content: 'Choose',
        buttons: [{ type: 'keyboardButton', label: 'A' }, { type: 'newline' }, { type: 'keyboardButton', label: 'B' }]
      });
      const [, params] = calls[0];
      assert.deepEqual(params.reply_markup.keyboard, [[{ text: 'A' }], [{ text: 'B' }]]);
      assert.isTrue(params.reply_markup.resize_keyboard);
    });

    it('wraps file content in an InputFile with filename and content type', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      const image = Buffer.from([0xff, 0xd8, 0xff]);
      await send(server, { type: 'photo', content: image, filename: 'cat.jpg', caption: 'A cat' });
      await send(server, { type: 'document', content: Buffer.from('%PDF'), filename: 'report.pdf' });
      await send(server, { type: 'audio', content: Buffer.from('ogg'), filename: 'voice.ogg', duration: 3 });
      await send(server, { type: 'video', content: Buffer.from('mp4'), filename: 'clip.mp4', mimeType: 'video/mp4' });
      await send(server, { type: 'animation', content: Buffer.from('gif'), filename: 'fun.gif' });

      const [[, photo], [, document], [, voice], [, video], [, animation]] = calls;
      assert.instanceOf(photo.photo, InputFile);
      assert.equal(photo.photo.data, image);
      assert.deepEqual(photo.photo.meta, { filename: 'cat.jpg', contentType: 'image/jpeg' });
      assert.equal(photo.caption, 'A cat');
      // the extension is kept, v2 does not append one
      assert.deepEqual(document.document.meta, { filename: 'report.pdf', contentType: 'application/pdf' });
      assert.instanceOf(voice.voice, InputFile);
      assert.equal(voice.duration, 3);
      assert.deepEqual(video.video.meta, { filename: 'clip.mp4', contentType: 'video/mp4' });
      assert.deepEqual(animation.animation.meta, { filename: 'fun.gif', contentType: 'image/gif' });
    });

    it('sends a sticker file_id as is', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'sticker', content: 'CAACAgIAAxkBAAE' });
      assert.equal(calls[0][1].sticker, 'CAACAgIAAxkBAAE');
    });

    it('sends location, action, invoice and inline query answer with named params', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'location', content: { latitude: 45.4, longitude: 9.1 } });
      await send(server, { type: 'action', waitingType: 'upload_photo' });
      await send(server, {
        type: 'invoice',
        title: 'T-shirt',
        description: 'A nice t-shirt',
        payload: 'order-1',
        currency: 'EUR',
        prices: [{ label: 'T-shirt', amount: '12.5' }],
        needName: true
      });
      await server.send({
        originalMessage: { chatId: 42, inlineQueryId: 'query-1' },
        payload: { type: 'inline-query-answer', content: [{ type: 'article', id: '1' }], caching: 10, personal: true }
      });

      assert.deepEqual(_pick(calls[0][1], ['chat_id', 'latitude', 'longitude']), { chat_id: 42, latitude: 45.4, longitude: 9.1 });
      assert.deepEqual(calls[1], ['sendChatAction', { chat_id: 42, action: 'upload_photo' }]);
      const [method, invoice] = calls[2];
      assert.equal(method, 'sendInvoice');
      assert.deepEqual(
        _pick(invoice, ['chat_id', 'title', 'description', 'payload', 'provider_token', 'currency', 'prices', 'need_name']),
        {
          chat_id: 42,
          title: 'T-shirt',
          description: 'A nice t-shirt',
          payload: 'order-1',
          provider_token: 'provider-token',
          currency: 'EUR',
          prices: [{ label: 'T-shirt', amount: 1250 }],
          need_name: true
        }
      );
      assert.deepEqual(calls[3], ['answerInlineQuery', {
        cache_time: 10,
        is_personal: true,
        inline_query_id: 'query-1',
        results: [{ type: 'article', id: '1' }]
      }]);
    });

    it('sends a Telegram Stars invoice without provider token and payer data', async () => {
      const server = createServer({ providerToken: null });
      const calls = fakeApi(server);
      await send(server, {
        type: 'invoice',
        title: 'Premium',
        description: 'One month of premium',
        payload: 'order-2',
        currency: 'XTR',
        prices: [{ label: 'Premium', amount: '50' }],
        needName: true,
        needShippingAddress: true,
        isFlexible: true
      });
      const [method, invoice] = calls[0];
      assert.equal(method, 'sendInvoice');
      assert.equal(invoice.currency, 'XTR');
      // Stars are whole, no conversion to cents
      assert.deepEqual(invoice.prices, [{ label: 'Premium', amount: 50 }]);
      ['provider_token', 'need_name', 'need_shipping_address', 'is_flexible'].forEach(key => assert.notProperty(invoice, key));
    });

    it('still requires the provider token for invoices not in Telegram Stars', async () => {
      const server = createServer({ providerToken: null });
      const calls = fakeApi(server);
      let error;
      try {
        await send(server, {
          type: 'invoice', title: 'T', description: 'D', payload: 'p', currency: 'EUR', prices: [{ label: 'Item', amount: '1' }]
        });
      } catch(e) {
        error = e;
      }
      assert.include(String(error), 'Missing providerToken');
      assert.lengthOf(calls, 0);
    });

    it('converts invoice amounts to the smallest unit of the currency, rounding', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      const invoice = (currency, amount) => send(server, {
        type: 'invoice', title: 'T', description: 'D', payload: 'p', currency, prices: [{ label: 'Item', amount }]
      });
      // 19.99 * 100 is 1998.9999999999998 in floating point
      await invoice('EUR', '19.99');
      await invoice('JPY', '1000');
      await invoice('BHD', '1.005');
      assert.deepEqual(calls.map(([, params]) => params.prices[0].amount), [1999, 1000, 1005]);
    });

    it('answers a shipping query, with an error message when shipping is not available', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, {
        type: 'invoice-shipping',
        shippingQueryId: 'ship-1',
        shippingOptions: [{ id: 'dhl', label: 'DHL', amount: 5 }]
      });
      await send(server, { type: 'invoice-shipping', shippingQueryId: 'ship-2', shippingOptions: [] });
      assert.deepEqual(calls[0][1], {
        shipping_query_id: 'ship-1',
        ok: true,
        shipping_options: [{ id: 'dhl', title: 'DHL', prices: [{ label: 'dhl', amount: 500 }] }],
        error_message: undefined
      });
      assert.equal(calls[1][1].ok, false);
      assert.isString(calls[1][1].error_message);
      assert.isUndefined(calls[1][1].shipping_options);
    });

    it('deletes a message', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      await send(server, { type: 'message', content: 'x', params: { deleteMessageId: 66 } });
      assert.deepEqual(calls[0], ['deleteMessage', { chat_id: 42, message_id: 66 }]);
    });
  });

  describe('inbound', () => {
    it('answers callback queries with the button answer', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      jest.spyOn(server, 'receive').mockImplementation(() => {});
      server.getOptions().lastInlineButtons = { 42: [{ type: 'postback', value: 'yes', answer: 'Great!', alert: true }] };
      server.callbackQuery({ id: 'cb-1', data: 'yes', from: { id: 17 }, message: { chat: { id: 42 }, message_id: 9 } });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(calls[0], ['answerCallbackQuery', { callback_query_id: 'cb-1', text: 'Great!', show_alert: true }]);
    });

    it('builds the file download url from getFile', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      const url = await server.getFileUrl('file-1');
      assert.deepEqual(calls[0], ['getFile', { file_id: 'file-1' }]);
      assert.equal(url, 'https://api.telegram.org/file/bottest-token/photos/file_1.jpg');
    });

    it('answers pre-checkout queries', async () => {
      const server = createServer();
      const calls = fakeApi(server);
      server.getOptions().routes['/redbot/telegram'].call(server, { body: { pre_checkout_query: { id: 'pcq-1' } } }, { send: () => {} });
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(calls[0], ['answerPreCheckoutQuery', { pre_checkout_query_id: 'pcq-1', ok: true }]);
    });
  });

  describe('wire format (real Api, fake fetch)', () => {
    const recordingApi = () => {
      const requests = [];
      const api = new Api('test-token', {
        fetch: async (url, init) => {
          requests.push({ url, body: init.body });
          return new Response(JSON.stringify({ ok: true, result: { message_id: 1000 } }), {
            headers: { 'content-type': 'application/json' }
          });
        }
      });
      return { api, requests };
    };

    it('serializes reply_markup once', async () => {
      const server = createServer();
      const { api, requests } = recordingApi();
      server.getOptions().connector = api;
      await send(server, { type: 'inline-buttons', content: 'Pick', buttons: [{ type: 'postback', label: 'Yes', value: 'yes' }] });
      assert.equal(requests[0].url, 'https://api.telegram.org/bottest-token/sendMessage');
      const body = new URLSearchParams(await new Response(requests[0].body).text());
      assert.equal(body.get('text'), 'Pick');
      assert.deepEqual(JSON.parse(body.get('reply_markup')), { inline_keyboard: [[{ text: 'Yes', callback_data: 'yes' }]] });
    });

    it('uploads a Buffer as a multipart file', async () => {
      const server = createServer();
      const { api, requests } = recordingApi();
      server.getOptions().connector = api;
      await send(server, { type: 'photo', content: Buffer.from('fake-jpeg-bytes'), filename: 'cat.jpg' });
      assert.equal(requests[0].url, 'https://api.telegram.org/bottest-token/sendPhoto');
      const body = await new Response(requests[0].body).text();
      assert.include(body, 'name="photo"; filename="cat.jpg"');
      assert.include(body, 'Content-Type: image/jpeg');
      assert.include(body, 'fake-jpeg-bytes');
      assert.notInclude(body, '"type":"Buffer"');
    });
  });
});

function _pick(obj, keys) {
  return keys.reduce((acc, key) => ({ ...acc, [key]: obj[key] }), {});
}
