import {readFile,readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const repo=fileURLToPath(new URL('../',import.meta.url));

export function binding(database) {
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

export async function migrate(database) {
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
