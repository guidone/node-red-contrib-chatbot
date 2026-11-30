const { ApolloClient, InMemoryCache, HttpLink } = require('@apollo/client/core');
const _ = require('lodash');
const fetch = require('node-fetch').default;

// server side the data is always fetched from the GraphQL server, results are not cached (results read from
// the cache are frozen and can't be modified by the nodes downstream)
const NO_CACHE = { fetchPolicy: 'no-cache' };

module.exports = RED => {
  const host = !_.isEmpty(RED.settings.uiHost) ? RED.settings.uiHost : 'localhost';
  //console.log(`Opening client: http://${host}:${RED.settings.uiPort}/graphql`);
  const link = new HttpLink({ uri: `http://${host}:${RED.settings.uiPort}/graphql`, fetch });

  return new ApolloClient({
    cache: new InMemoryCache(),
    link,
    defaultOptions: {
      query: NO_CACHE,
      watchQuery: NO_CACHE,
      mutate: NO_CACHE
    }
  });
};
