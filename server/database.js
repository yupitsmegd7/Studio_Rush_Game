import { createClient } from '@libsql/client/web';

export function productionClient(env) {
  const { TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: authToken } = env;
  if (!url || !authToken || !['libsql:', 'https:'].includes(new URL(url).protocol)) {
    throw new Error('Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN for the hosted database.');
  }
  return createClient({ url, authToken, intMode: 'number', concurrency: 4 });
}

// The game uses the D1 statement API. libSQL executes each write batch on one
// connection in one transaction, including the winner and receipt triggers.
async function withCapacityRetry(operation) {
  for (let attempt=0;;attempt++) {
    try { return await operation(); }
    catch (error) {
      if (attempt >= 6 || !/database connections limit exceeded/i.test(error.message)) throw error;
      const delay = (60 + Math.random()*120) * 2**attempt;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

export function gameDatabase(client) {
  function result(set, start) {
    const results = set.rows.map(row => Object.fromEntries(set.columns.map((key, i) => [key, row[i]])));
    return { results, meta: { changes: set.rowsAffected, duration: performance.now() - start } };
  }
  function prepare(sql, args = []) {
    const query = { sql, args };
    async function execute() {
      const start = performance.now();
      return result(await withCapacityRetry(() => client.execute(query)), start);
    }
    return {
      query,
      bind: (...values) => prepare(sql, values),
      run: execute,
      all: execute,
      async first(column) {
        const row = (await execute()).results[0];
        return row ? (column === undefined ? row : row[column]) : null;
      },
    };
  }
  return {
    prepare,
    async batch(statements) {
      const start = performance.now();
      const sets = await withCapacityRetry(() => client.batch(statements.map(s => s.query), 'write'));
      return sets.map(set => result(set, start));
    },
  };
}
