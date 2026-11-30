const _ = require('lodash');
const path = require('path');

const CONFIG_TYPE = 'chatbot-deepchat-node';

/**
 * Runtime side of the Deep Chat sidebar of the editor (see chatbot-deepchat-sidebar.html): lists the Deep
 * Chat bots running in this instance, the sidebar loads the panel view of the test page of the selected one
 * (GET /redbot/deepchat/<botId>/widget?view=panel) in an iframe
 */
module.exports = function(RED) {
  // a running chat server gets a new number every time its config node is restarted (i.e. on deploy), the
  // sidebar reloads the panel when the number of the bot it shows changes
  const revisions = new WeakMap();
  let lastRevision = 0;
  const revisionOf = chatServer => {
    if (!revisions.has(chatServer)) {
      lastRevision += 1;
      revisions.set(chatServer, lastRevision);
    }
    return revisions.get(chatServer);
  };

  /**
   * @method runningBots
   * The Deep Chat bots running in this instance: config nodes not used by any receiver/sender or not meant
   * for the current environment are never started. The settings come from the chat server, a bot defined
   * in settings.js overrides the configuration of the node
   * @return {Array<object>}
   */
  const runningBots = () => {
    const bots = [];
    RED.nodes.eachNode(config => {
      if (config.type !== CONFIG_TYPE) {
        return;
      }
      const node = RED.nodes.getNode(config.id);
      if (node == null || node.chat == null || !_.isFunction(node.chat.getOptions)) {
        return;
      }
      const options = node.chat.getOptions();
      if (_.isEmpty(options.botId)) {
        return;
      }
      bots.push({
        id: config.id,
        name: !_.isEmpty(node.botname) ? node.botname : options.botId,
        botId: options.botId,
        connectMode: options.connectMode === 'websocket' ? 'websocket' : 'http',
        revision: revisionOf(node.chat)
      });
    });
    return _.sortBy(bots, bot => String(bot.name).toLowerCase());
  };

  RED.plugins.registerPlugin('chatbot-deepchat-sidebar', {
    type: 'node-red'
  });

  RED.httpAdmin.get(
    '/chatbot-deepchat-sidebar/bots',
    RED.auth.needsPermission('flows.read'),
    function(req, res) {
      res.json({ bots: runningBots() });
    }
  );

  // the icon of the Deep Chat nodes, white on transparent: the sidebar uses it as a mask
  RED.httpAdmin.get('/chatbot-deepchat-sidebar/deepchat.svg', function(req, res) {
    res.sendFile(path.join(__dirname, '..', 'nodes', 'icons', 'deepchat.svg'));
  });
};
