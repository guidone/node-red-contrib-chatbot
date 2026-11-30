const assert = require('chai').assert;

const DeepChatSidebar = require('../plugins/chatbot-deepchat-sidebar');

/**
 * Load the runtime side of the plugin against a stub of the Node-RED api holding the given nodes, return
 * a function calling the endpoint that lists the bots
 */
const load = nodes => {
  const routes = {};
  const RED = {
    plugins: { registerPlugin() {} },
    auth: { needsPermission: permission => ({ permission }) },
    httpAdmin: {
      get(path, ...handlers) { routes[path] = handlers; }
    },
    nodes: {
      eachNode: callback => nodes.forEach(node => callback(node.config)),
      getNode: id => {
        const found = nodes.find(node => node.config.id === id);
        return found != null ? found.runtime : null;
      }
    }
  };
  DeepChatSidebar(RED);
  const listBots = () => {
    const handlers = routes['/chatbot-deepchat-sidebar/bots'];
    let body = null;
    handlers[handlers.length - 1]({}, { json: value => { body = value; } });
    return body.bots;
  };
  return { routes, listBots };
};

const chatServer = options => ({ getOptions: () => options });

const deepChatNode = (id, botname, options) => ({
  config: { id, type: 'chatbot-deepchat-node', botname },
  runtime: options != null ? { id, botname, chat: chatServer(options) } : { id, botname, chat: null }
});

describe('Deep Chat sidebar plugin', function() {

  it('asks for the permission to read the flows to list the bots', function() {
    const { routes } = load([]);
    assert.deepEqual(routes['/chatbot-deepchat-sidebar/bots'][0], { permission: 'flows.read' });
  });

  it('lists the running Deep Chat bots, sorted by name', function() {
    const { listBots } = load([
      deepChatNode('n1', 'Zeta', { botId: 'zeta', connectMode: 'websocket' }),
      { config: { id: 'n2', type: 'chatbot-telegram-node' }, runtime: { chat: chatServer({ botId: 'x' }) } },
      deepChatNode('n3', 'alpha', { botId: 'alpha' })
    ]);
    const bots = listBots();

    assert.deepEqual(bots.map(bot => bot.id), ['n3', 'n1']);
    assert.deepInclude(bots[0], { id: 'n3', name: 'alpha', botId: 'alpha', connectMode: 'http' });
    assert.deepInclude(bots[1], { id: 'n1', name: 'Zeta', botId: 'zeta', connectMode: 'websocket' });
  });

  it('skips the bots that are not running', function() {
    const { listBots } = load([
      // not used by any receiver/sender or meant for another environment: never started
      deepChatNode('n1', 'Idle', null),
      // no bot id, the chat server refuses to start
      deepChatNode('n2', 'Broken', { botId: '' }),
      // in the flow but not instantiated by the runtime
      { config: { id: 'n3', type: 'chatbot-deepchat-node' }, runtime: null }
    ]);
    assert.deepEqual(listBots(), []);
  });

  it('takes the bot id from the chat server, a bot in settings.js overrides the node', function() {
    const { listBots } = load([deepChatNode('n1', 'Bot', { botId: 'from-settings' })]);
    assert.equal(listBots()[0].botId, 'from-settings');
  });

  it('falls back to the bot id when the bot has no name', function() {
    const { listBots } = load([deepChatNode('n1', '', { botId: 'nameless' })]);
    assert.equal(listBots()[0].name, 'nameless');
  });

  it('changes the revision of a bot only when it is restarted', function() {
    const nodes = [deepChatNode('n1', 'Bot', { botId: 'bot' })];
    const { listBots } = load(nodes);
    const before = listBots()[0].revision;
    assert.equal(listBots()[0].revision, before);

    // a deploy closes the config node and creates a new chat server
    nodes[0].runtime = { id: 'n1', botname: 'Bot', chat: chatServer({ botId: 'bot' }) };
    assert.notEqual(listBots()[0].revision, before);
  });
});
