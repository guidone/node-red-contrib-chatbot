/* global jest, describe, it, beforeEach, afterEach */
const assert = require('chai').assert;
const { ChatExpress, ContextProviders } = require('chat-platform');

jest.mock('@slack/bolt', () => ({ App: jest.fn() }));

const { App } = require('@slack/bolt');
const Slack = require('../lib/platforms/slack/index');
const RedStub = require('../lib/red-stub');

const createClient = () => ({
  chat: {
    postMessage: jest.fn().mockResolvedValue({ ts: '111.222' }),
    delete: jest.fn().mockResolvedValue({ ok: true }),
    postEphemeral: jest.fn().mockResolvedValue({ ok: true })
  },
  dialog: {
    open: jest.fn().mockResolvedValue({ ok: true })
  },
  files: {
    uploadV2: jest.fn().mockResolvedValue({ ts: '222.333' })
  }
});

const installAppMock = () => {
  App.mockImplementation(function(options) {
    this.options = options;
    this.client = createClient();
    this.use = jest.fn();
    this.start = jest.fn().mockResolvedValue(undefined);
    this.stop = jest.fn().mockResolvedValue(undefined);
  });
};

const createServer = (options = {}) => {
  const RED = RedStub();
  const contextProvider = ContextProviders(RED).getProvider('memory');
  contextProvider.start();
  return Slack.createServer({
    RED,
    token: 'xoxb-test',
    signingSecret: 'signing-secret',
    contextProvider,
    useWebSocket: true,
    ...options
  });
};

const startServer = async (options = {}) => {
  const server = createServer(options);
  await server.getOptions().onStart.call(server);
  return server;
};

const setupMiddleware = async (options = {}) => {
  const server = await startServer({ useWebSocket: true, ...options });
  const app = server.server;
  const middleware = app.use.mock.calls[0][0];
  const receive = jest.spyOn(server, 'receive').mockImplementation(() => {});
  return { server, app, middleware, receive };
};

const runMiddleware = async (middleware, app, body) => {
  const ack = jest.fn();
  const next = jest.fn();
  await middleware({ body, client: app.client, ack, next });
  return { ack, next };
};

const send = async (server, payload, originalMessage = {}) => {
  const context = {
    set: jest.fn().mockResolvedValue(true),
    get: jest.fn()
  };
  const sent = await server.send({
    originalMessage: { chatId: 'C1', messageId: 'm1', ...originalMessage },
    chat: () => context,
    payload: { chatId: 'C1', inbound: false, ...payload }
  });
  return { sent, context };
};

describe('Slack platform', () => {
  beforeEach(() => {
    App.mockReset();
    installAppMock();
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('lifecycle', () => {
    it('starts a Socket Mode app with the configured credentials', async () => {
      const server = await startServer({
        token: 'xoxb-token',
        signingSecret: 'secret',
        appToken: 'xapp-token',
        useWebSocket: true,
        serverPort: '3100'
      });
      const app = server.server;

      assert.deepEqual(app.options, {
        token: 'xoxb-token',
        signingSecret: 'secret',
        socketMode: true,
        appToken: 'xapp-token',
        port: 3100
      });
      assert.equal(server.getOptions().client, app.client);
      assert.equal(app.use.mock.calls.length, 1);
      assert.isFunction(app.use.mock.calls[0][0]);
      assert.deepEqual(app.start.mock.calls[0], [3100]);

      await server.getOptions().onStop.call(server);
      assert.equal(app.stop.mock.calls.length, 1);
    });

    it('defaults the standalone HTTP receiver to port 3001', async () => {
      const server = await startServer({ useWebSocket: false, serverPort: undefined });

      assert.equal(server.server.options.port, 3001);
      assert.deepEqual(server.server.start.mock.calls[0], [3001]);
    });

    it('uses a configured HTTP receiver port', async () => {
      const server = await startServer({ useWebSocket: false, serverPort: '3200' });

      assert.equal(server.server.options.port, 3200);
      assert.deepEqual(server.server.start.mock.calls[0], [3200]);
    });
  });

  describe('boltMiddleware', () => {
    it('acknowledges a slash command and maps its channel and user', async () => {
      const { app, middleware, receive } = await setupMiddleware();
      const { ack, next } = await runMiddleware(middleware, app, {
        command: '/poll',
        text: 'one two',
        channel_id: 'C1',
        user_id: 'U1'
      });

      assert.equal(ack.mock.calls.length, 1);
      assert.equal(next.mock.calls.length, 1);
      const message = receive.mock.calls[0][0];
      assert.equal(message.type, 'command');
      assert.equal(message.channel, 'C1');
      assert.equal(message.user, 'U1');
      assert.isUndefined(message.channel_id);
      assert.isUndefined(message.user_id);
      assert.equal(message.text, 'one two');
    });

    it('normalizes message events and unescapes Slack commands', async () => {
      const { app, middleware, receive } = await setupMiddleware();
      const { next } = await runMiddleware(middleware, app, {
        type: 'event_callback',
        event: {
          type: 'message',
          channel: 'C1',
          user: 'U1',
          text: '//help',
          ts: '1700000000.000100'
        }
      });

      assert.equal(next.mock.calls.length, 0);
      assert.deepEqual(receive.mock.calls[0][0], {
        type: 'message',
        channel: 'C1',
        user: 'U1',
        text: '/help',
        ts: new Date(1700000000 * 1000).toISOString()
      });
    });

    it('routes a dialog button and sends its feedback as an ephemeral message', async () => {
      const { server, app, middleware, receive } = await setupMiddleware();
      server.setButtonFeedback('open-dialog', 'Opening');
      const { ack, next } = await runMiddleware(middleware, app, {
        type: 'interactive_message',
        actions: [{ name: 'open-dialog', value: 'dialog_form' }],
        channel: { id: 'C1' },
        user: { id: 'U1' },
        action_ts: '1700000000',
        trigger_id: 'trigger',
        callback_id: 'callback'
      });

      assert.equal(ack.mock.calls.length, 1);
      assert.equal(next.mock.calls.length, 0);
      assert.deepEqual(receive.mock.calls[0][0], {
        type: 'dialog',
        channel: 'C1',
        user: 'U1',
        text: 'form',
        ts: new Date(1700000000 * 1000).toISOString(),
        trigger_id: 'trigger',
        callback_id: 'callback'
      });
      assert.deepEqual(app.client.chat.postEphemeral.mock.calls[0][0], {
        channel: 'C1',
        user: 'U1',
        text: 'Opening'
      });
    });

    it('routes a regular interaction and continues when there is no feedback', async () => {
      const { app, middleware, receive } = await setupMiddleware();
      const { ack, next } = await runMiddleware(middleware, app, {
        type: 'interactive_message',
        actions: [{ name: 'button', value: 'yes' }],
        channel: { id: 'C1' },
        user: { id: 'U1' },
        action_ts: '1700000000',
        trigger_id: 'trigger',
        callback_id: 'callback'
      });

      assert.equal(ack.mock.calls.length, 1);
      assert.equal(next.mock.calls.length, 1);
      const message = receive.mock.calls[0][0];
      assert.equal(message.type, 'message');
      assert.equal(message.text, 'yes');
    });

    it('routes dialog submissions as response messages', async () => {
      const { app, middleware, receive } = await setupMiddleware();
      const { ack, next } = await runMiddleware(middleware, app, {
        type: 'dialog_submission',
        submission: { field: 'value' },
        channel: { id: 'C1' },
        user: { id: 'U1' },
        action_ts: '1700000000',
        trigger_id: 'trigger',
        callback_id: 'callback'
      });

      assert.equal(ack.mock.calls.length, 1);
      assert.equal(next.mock.calls.length, 1);
      const message = receive.mock.calls[0][0];
      assert.equal(message.type, 'response');
      assert.deepEqual(message.response, { field: 'value' });
    });

    it('maps Block Kit actions by block_id', async () => {
      const { app, middleware, receive } = await setupMiddleware();
      const actions = [
        { type: 'button', block_id: 'b1', value: 'v1' },
        { type: 'overflow', block_id: 'b2', selected_option: { value: 'v2' } },
        { type: 'static_select', block_id: 'b3', selected_option: { value: 'v3' } },
        {
          type: 'multi_static_select',
          block_id: 'b4',
          selected_options: [{ value: 'v4' }, { value: 'v5' }]
        }
      ];
      const { ack, next } = await runMiddleware(middleware, app, {
        type: 'block_actions',
        actions,
        channel: { id: 'C1' },
        user: { id: 'U1' },
        action_ts: '1700000000',
        trigger_id: 'trigger',
        callback_id: 'callback'
      });

      assert.equal(ack.mock.calls.length, 1);
      assert.equal(next.mock.calls.length, 1);
      const message = receive.mock.calls[0][0];
      assert.equal(message.type, 'response');
      assert.deepEqual(message.response, {
        b1: 'v1',
        b2: 'v2',
        b3: 'v3',
        b4: ['v4', 'v5']
      });
      assert.deepEqual(message.actions, actions);
    });

    it('routes other Events API callbacks as events', async () => {
      const { app, middleware, receive } = await setupMiddleware();
      const { next } = await runMiddleware(middleware, app, {
        type: 'event_callback',
        event: { type: 'app_mention', channel: 'C1', text: 'hello' }
      });

      assert.equal(next.mock.calls.length, 1);
      assert.deepEqual(receive.mock.calls[0][0], {
        type: 'event',
        channel: 'C1',
        eventPayload: { channel: 'C1', text: 'hello' },
        eventType: 'app_mention'
      });
    });

    it('passes empty and unhandled payloads to the next middleware', async () => {
      const { app, middleware, receive } = await setupMiddleware();

      const empty = await runMiddleware(middleware, app, null);
      assert.equal(empty.next.mock.calls.length, 1);
      assert.equal(receive.mock.calls.length, 0);

      const unhandled = await runMiddleware(middleware, app, { type: 'shortcut' });
      assert.equal(unhandled.next.mock.calls.length, 1);
      assert.equal(receive.mock.calls.length, 0);
    });
  });

  describe('outbound middleware', () => {
    it('sends a message with Slack extensions and stores its timestamp', async () => {
      const client = createClient();
      const server = createServer({ client });
      const { sent, context } = await send(server, {
        type: 'message',
        content: 'hello',
        params: {
          markdown: true,
          username: 'RedBot',
          icon_emoji: ':robot_face:'
        }
      }, { thread_ts: 'thread-1' });

      assert.deepEqual(client.chat.postMessage.mock.calls[0][0], {
        channel: 'C1',
        text: 'hello',
        mrkdwn: true,
        thread_ts: 'thread-1',
        username: 'RedBot',
        icon_emoji: ':robot_face:'
      });
      assert.deepEqual(context.set.mock.calls[0][0], {
        messageId: '111.222',
        outboundMessageId: '111.222'
      });
      assert.equal(sent.sentMessage.messageId, '111.222');
    });

    it('sends Block Kit content with fallback text', async () => {
      const client = createClient();
      const server = createServer({ client });
      const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: 'Hello' } }];
      const { sent } = await send(server, {
        type: 'blocks',
        text: 'fallback',
        content: blocks
      });

      assert.deepEqual(client.chat.postMessage.mock.calls[0][0], {
        channel: 'C1',
        text: 'fallback',
        blocks
      });
      assert.equal(sent.sentMessage.messageId, '111.222');
    });

    it('sends a location as a Google Maps attachment', async () => {
      const client = createClient();
      const server = createServer({ client });
      await send(server, {
        type: 'location',
        content: { latitude: 45.48, longitude: 9.18 },
        place: 'Milan'
      });

      const payload = client.chat.postMessage.mock.calls[0][0];
      assert.equal(payload.channel, 'C1');
      assert.equal(payload.attachments[0].author_name, 'Milan');
      assert.include(payload.attachments[0].title, '45.48,9.18');
      assert.equal(payload.attachments[0].title_link, payload.attachments[0].title);
    });

    ['photo', 'audio', 'video', 'document'].forEach(type => {
      it(`uploads ${type} media with uploadV2`, async () => {
        const client = createClient();
        const server = createServer({ client });
        const content = Buffer.from('media');
        const { context } = await send(server, {
          type,
          content,
          filename: 'file.bin',
          caption: 'A file'
        });

        assert.deepEqual(client.files.uploadV2.mock.calls[0][0], {
          filename: 'file.bin',
          file: content,
          title: 'A file',
          channel_id: 'C1'
        });
        assert.deepEqual(context.set.mock.calls[0][0], {
          messageId: '222.333',
          outboundMessageId: '222.333'
        });
      });
    });

    it('generates a filename when an upload has none', async () => {
      const client = createClient();
      const server = createServer({ client });
      await send(server, {
        type: 'photo',
        content: Buffer.from('image'),
        caption: 'No name'
      });

      assert.match(client.files.uploadV2.mock.calls[0][0].filename, /^tmp_file_/);
    });

    it('maps inline buttons and dialog buttons to attachment actions', async () => {
      const client = createClient();
      const server = createServer({ client });
      const { context } = await send(server, {
        type: 'inline-buttons',
        content: 'Pick one',
        name: 'callback-name',
        buttons: [
          { type: 'postback', label: 'Yes', value: 'yes', answer: 'Great' },
          { type: 'dialog', label: 'Open', value: 'form' },
          { type: 'url', label: 'Docs', url: 'https://example.org' },
          { type: 'postback', label: 'No', value: 'no' }
        ]
      });

      const payload = client.chat.postMessage.mock.calls[0][0];
      assert.equal(payload.attachments[0].callback_id, 'callback-name');
      assert.deepEqual(payload.attachments[0].actions, [
        { name: 'yes', text: 'Yes', value: 'yes', type: 'button', style: 'default' },
        { name: 'form', text: 'Open', value: 'dialog_form', type: 'button', style: 'default' },
        { name: 'no', text: 'No', value: 'no', type: 'button', style: 'default' }
      ]);
      assert.equal(server.getButtonFeedback('yes'), 'Great');
      assert.deepEqual(context.set.mock.calls[0], ['messageId', '111.222']);
    });

    it('maps generic-template elements to attachments', async () => {
      const client = createClient();
      const server = createServer({ client });
      await send(server, {
        type: 'generic-template',
        content: 'Choose',
        elements: [
          {
            title: 'First',
            subtitle: 'Subtitle',
            imageUrl: 'https://example.org/image.png',
            buttons: [{ type: 'postback', label: 'Go', value: 'go' }]
          }
        ]
      });

      const attachment = client.chat.postMessage.mock.calls[0][0].attachments[0];
      assert.equal(attachment.title, 'First');
      assert.equal(attachment.text, 'Subtitle');
      assert.equal(attachment.image_url, 'https://example.org/image.png');
      assert.deepEqual(attachment.actions, [
        { name: 'go', text: 'Go', value: 'go', type: 'button', style: 'default' }
      ]);
    });

    it('opens a dialog with Slack field names', async () => {
      const client = createClient();
      const server = createServer({ client });
      await send(server, {
        type: 'dialog',
        title: 'Title',
        submitLabel: 'Send',
        elements: [
          {
            type: 'text',
            name: 'field',
            label: 'Field',
            maxLength: 10,
            minLength: 2
          }
        ]
      }, { callback_id: 'callback', trigger_id: 'trigger' });

      const call = client.dialog.open.mock.calls[0][0];
      assert.equal(call.trigger_id, 'trigger');
      assert.deepEqual(JSON.parse(call.dialog), {
        callback_id: 'callback',
        title: 'Title',
        submit_label: 'Send',
        elements: [
          {
            type: 'text',
            name: 'field',
            label: 'Field',
            max_length: 10,
            min_length: 2
          }
        ]
      });
    });

    it('deletes a message without posting the cleared payload', async () => {
      const client = createClient();
      const server = createServer({ client });
      const { sent, context } = await send(server, {
        type: 'message',
        content: 'delete me',
        params: { deleteMessageId: 'old-ts' }
      });

      assert.deepEqual(client.chat.delete.mock.calls[0][0], {
        channel: 'C1',
        ts: 'old-ts'
      });
      assert.equal(client.chat.postMessage.mock.calls.length, 0);
      assert.deepEqual(sent.sentMessage, {});
      assert.equal(context.set.mock.calls.length, 0);
    });
  });

  describe('media downloads and registrations', () => {
    it('downloads private files with the bot token', async () => {
      const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
        arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer
      });
      const server = createServer({ token: 'xoxb-token' });

      const body = await server.downloadUrl('https://files.slack.com/file');

      assert.deepEqual(Array.from(body), [1, 2, 3]);
      assert.equal(
        fetchMock.mock.calls[0][1].headers.Authorization,
        'Bearer xoxb-token'
      );
    });

    it('rejects downloads when no token is configured', async () => {
      const server = createServer({ token: '' });
      try {
        await server.downloadUrl('https://files.slack.com/file');
        assert.fail('expected the download to reject');
      } catch (error) {
        assert.equal(error, 'No OAuth Token configured. Check');
      }
    });

    it('rejects downloads when the file request fails', async () => {
      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('network down'));
      const server = createServer({ token: 'xoxb-token' });
      try {
        await server.downloadUrl('https://files.slack.com/file');
        assert.fail('expected the download to reject');
      } catch (error) {
        assert.equal(error, 'Unable to download file https://files.slack.com/file');
      }
    });

    it('registers Slack message types, params and events', () => {
      assert.isTrue(ChatExpress.isSupported('slack', 'blocks'));
      assert.isTrue(ChatExpress.isSupported('slack', 'inline-buttons'));
      const params = ChatExpress.getParams().slack.map(param => param.name);
      assert.includeMembers(params, ['username', 'icon_emoji', 'markdown', 'deleteMessageId']);
      const events = ChatExpress.getEvents().map(event => event.value);
      assert.includeMembers(events, ['message', 'app_mention', 'reaction_added']);
    });
  });
});