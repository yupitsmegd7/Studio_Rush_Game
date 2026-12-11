// File-backed test binding for the Worker. Never deploy this module.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';

const repo = fileURLToPath(new URL('../', import.meta.url));

function binding(database) {
  function prepare(sql, values = []) {
    const statement = database.prepare(sql);
    function execute() {
      const start = performance.now();
      let rows = [], changes = 0;
      if (statement.columns().length) rows = statement.all(...values);
      else changes = Number(statement.run(...values).changes);
      return { success: true, results: rows, meta: { changes, duration: performance.now() - start } };
    }
    return {
      bind(...next) { return prepare(sql, next); },
      async first(column) {
        const row = statement.get(...values);
        if (!row) return null;
        return column === undefined ? row : row[column];
      },
      async run() { return execute(); },
      async all() { return execute(); },
      execute,
    };
  }
  return {
    prepare,
    async batch(statements) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(stmt => stmt.execute());
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

async function migrate(database) {
  database.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS _local_migrations(name TEXT PRIMARY KEY);');
  const applied = database.prepare('SELECT 1 FROM _local_migrations WHERE name=?');
  const record = database.prepare('INSERT INTO _local_migrations VALUES (?)');
  for (const path of (await readdir(join(repo, 'drizzle'))).filter(file => file.endsWith('.sql')).sort()) {
    if (applied.get(path)) continue;
    const sql = await readFile(join(repo, 'drizzle', path), 'utf8');
    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(sql); record.run(path); database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK'); throw error;
    }
  }
}

export async function startTestServer({ dbPath, organiserToken = randomBytes(32).toString('hex'), port = 0 } = {}) {
  const ownedDir = dbPath ? null : await mkdtemp(join(tmpdir(), 'studio-rush-test-'));
  dbPath ||= join(ownedDir, 'rooms.sqlite');
  const source = pathToFileURL(join(repo, 'dist/server/index.js'));
  const { default: worker } = await import(source.href);
  const database = new DatabaseSync(dbPath);
  await migrate(database);
  // Only this loopback adapter models already authenticated Sites sessions.
  const accounts = ['gourav@example.test','ashmit@example.test','student@example.test'];
  const tokens = [organiserToken, randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
  const env = { DB: binding(database), PRESENTER_EMAILS: accounts.slice(0,2).join(',') };
  const pending = new Set();
  let origin;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const controller = new AbortController();
      outgoing.once('close', () => controller.abort());
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) for (const item of value) headers.append(name, item);
        else if (value !== undefined) headers.set(name, value);
      }
      headers.delete('oai-authenticated-user-id');
      headers.delete('oai-authenticated-user-email');
      const session = (headers.get('cookie') || '').split(';').map(pair=>pair.trim()).find(pair=>pair.startsWith('fixture_session='));
      const profile = tokens.indexOf(session?.slice('fixture_session='.length));
      if (profile >= 0) {
        headers.set('oai-authenticated-user-id','fixture-user-' + profile);
        headers.set('oai-authenticated-user-email',accounts[profile]);
      }
      const init = { method: incoming.method, headers, signal: controller.signal };
      if (init.method !== 'GET' && init.method !== 'HEAD') {
        init.body = Readable.toWeb(incoming); init.duplex = 'half';
      }
      const request = new Request(new URL(incoming.url, origin), init);
      const response = await worker.fetch(request, env, {
        waitUntil(task) {
          const p = Promise.resolve(task).catch(() => {}).finally(() => pending.delete(p));
          pending.add(p);
        },
      });
      outgoing.statusCode = response.status;
      for (const [name, value] of response.headers) if (name !== 'set-cookie') outgoing.setHeader(name, value);
      if (response.headers.has('set-cookie')) outgoing.setHeader('set-cookie', response.headers.getSetCookie());
      if (!response.body) return outgoing.end();
      outgoing.flushHeaders();
      const body = Readable.fromWeb(response.body);
      outgoing.once('close', () => body.destroy());
      body.on('error', () => outgoing.destroy()).pipe(outgoing);
    } catch (error) {
      console.error('Local HTTP adapter:', error.message);
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    }
  });
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', done);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  async function stop() {
    const stopped = new Promise(done => server.close(done));
    server.closeAllConnections();
    await stopped;
    // Worker waitUntil may hold the room timer for a few seconds across socket closure.
    await Promise.allSettled([...pending]);
    database.close();
    if (ownedDir) await rm(ownedDir, { recursive: true, force: true });
  }
  return { origin, dbPath, accounts, tokens, database, stop };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const organiserToken = process.env.STUDIO_RUSH_FIXTURE_TOKEN;
  if (!organiserToken) throw new Error('Set a disposable local STUDIO_RUSH_FIXTURE_TOKEN to start the loopback test service.');
  const site = await startTestServer({
    dbPath: process.env.STUDIO_RUSH_DB, organiserToken, port: Number(process.env.STUDIO_RUSH_PORT || 0)
  });
  console.log('Local test Worker:', site.origin);
  const close = () => { site.stop().then(() => process.exit(0)).catch(() => process.exit(1)); };
  process.once('SIGINT', close); process.once('SIGTERM', close);
}
