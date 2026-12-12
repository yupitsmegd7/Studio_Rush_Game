import { readFile, readdir } from 'node:fs/promises';

const directory = new URL('../drizzle/', import.meta.url);

export async function readSchema() {
  const files = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  return Promise.all(files.map(async name => ({name, sql:await readFile(new URL(name,directory),'utf8')})));
}

export async function migrate(client, schema) {
  await client.execute('CREATE TABLE IF NOT EXISTS studio_migrations (name TEXT PRIMARY KEY)');
  for (const {name,sql} of schema ?? await readSchema()) {
    const statements = sql.split(/^\s*--> statement-breakpoint\s*$/m).map(s => s.trim()).filter(Boolean);
    // Take the write lock before checking the ledger, including for concurrent deploys.
    const tx = await client.transaction('write');
    try {
      const prior = await tx.execute({ sql: 'SELECT 1 FROM studio_migrations WHERE name = ?', args: [name] });
      if (!prior.rows.length) {
        await tx.batch([...statements, { sql: 'INSERT INTO studio_migrations (name) VALUES (?)', args: [name] }]);
      }
      await tx.commit();
    } finally {
      tx.close();
    }
  }
}
