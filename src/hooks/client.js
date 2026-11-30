import { useMemo} from 'react';
import { ApolloClient, InMemoryCache, HttpLink } from '@apollo/client';

export default _settings => {
  const client = useMemo(() => {
    const cache = new InMemoryCache(); // where current data is stored
    const link = new HttpLink({ uri: '/graphql' });

    return new ApolloClient({
      cache,
      link
    });
  }, []);

  return client;
};
