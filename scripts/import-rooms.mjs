import { pathToFileURL } from 'node:url';
import { productionClient } from '../server/database.js';
import { migrate } from '../server/migrations.js';

export const gameTables = ['rooms', 'room_questions', 'participants', 'rounds', 'submissions', 'receipts', 'void_history'];
const quote = name => '"' + name.replaceAll('"', '""') + '"';

export async function importRooms(client, snapshot) {
  if (snapshot?.version !== 1 || gameTables.some(name => !Array.isArray(snapshot.tables?.[name]))) {
    throw new Error('Expected a version 1 Studio Rush snapshot containing all seven game tables.');
  }
  const rooms = snapshot.tables.rooms.map(row => row.id);
  const roomIds = new Set(rooms);
  if (roomIds.size !== rooms.length || gameTables.slice(1).some(name => snapshot.tables[name].some(row => !roomIds.has(row.room_id)))) {
    throw new Error('The snapshot has duplicate rooms or references a room outside this snapshot.');
  }
  if (!rooms.length) return {};
  const tx = await client.transaction('write');
  const counts = {};
  try {
    const triggers = (await tx.execute("SELECT name, tbl_name, sql FROM sqlite_schema WHERE type = 'trigger'")).rows
      .filter(row => gameTables.includes(row.tbl_name));
    // The snapshot already contains the results of these triggers. DDL and data
    // share the transaction, so other writers never see a trigger-free database.
    await tx.batch(triggers.map(t => 'DROP TRIGGER ' + quote(t.name)));
    for (const name of gameTables) {
      const rows = name === 'rooms'
        ? snapshot.tables.rooms.map(row => ({reading_seconds:10, answer_seconds:30, ...row}))
        : snapshot.tables[name];
      const schema = (await tx.execute('PRAGMA table_info(' + name + ')')).rows;
      const columns = schema.map(c => c.name);
      const primary = schema.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name);
      const compare = r => JSON.stringify(columns.map(c => r[c]));
      const key = r => JSON.stringify(primary.map(c => r[c]));
      if (!primary.length || rows.some(r => Object.keys(r).length !== columns.length || columns.some(c => !Object.hasOwn(r, c)))) {
        throw new Error('Snapshot columns do not match ' + name + '.');
      }
      const expected = new Map(rows.map(row => [key(row), compare(row)]));
      if (expected.size !== rows.length) throw new Error('Duplicate records in ' + name + '.');
      const statements = [];
      const limit = Math.max(1, Math.floor(500 / columns.length));
      for (let i = 0; i < rows.length; i += limit) {
        const chunk = rows.slice(i, i + limit);
        const placeholders = '(' + columns.map(() => '?').join(',') + ')';
        statements.push({
          sql: 'INSERT INTO ' + name + ' (' + columns.map(quote).join(',') + ') VALUES ' +
            chunk.map(() => placeholders).join(',') + ' ON CONFLICT DO NOTHING',
          args: chunk.flatMap(row => columns.map(c => row[c])),
        });
      }
      if (statements.length) await tx.batch(statements);
      const roomColumn = name === 'rooms' ? 'id' : 'room_id';
      let matched = 0;
      for (let i = 0; i < rooms.length; i += 100) {
        const ids = rooms.slice(i, i + 100);
        const result = await tx.execute({
          sql: 'SELECT * FROM ' + name + ' WHERE ' + roomColumn + ' IN (' + ids.map(() => '?').join(',') + ')', args: ids,
        });
        for (const row of result.rows) {
          if (expected.get(key(row)) !== compare(row)) throw new Error('Destination differs from snapshot in ' + name + '. Nothing was imported.');
          matched++;
        }
      }
      if (matched !== rows.length) throw new Error('Record count differs in ' + name + '. Nothing was imported.');
      counts[name] = matched;
    }
    // Rebuild derived totals for just the restored rooms.
    for (const room of rooms) {
      await tx.batch([
        {sql: 'INSERT INTO fast_answers SELECT round_id,id FROM (SELECT id,round_id,row_number() OVER (PARTITION BY round_id ORDER BY accepted_at,rowid) AS n FROM submissions WHERE room_id=? AND is_correct=1) WHERE n=1 ON CONFLICT DO NOTHING',args:[room]},
        {sql: 'INSERT INTO score_totals SELECT s.participant_id,count(*),count(f.round_id),sum(h.response_time_ms) FROM submissions s JOIN receipts h ON h.participant_id=s.participant_id AND h.request_key=s.request_key LEFT JOIN fast_answers f ON f.submission_id=s.id WHERE s.room_id=? AND s.is_correct=1 GROUP BY s.participant_id ON CONFLICT(participant_id) DO UPDATE SET correct=excluded.correct,fastest=excluded.fastest,elapsed=excluded.elapsed',args:[room]}
      ]);
    }
    if (triggers.length) await tx.batch(triggers.map(t => t.sql));
    if ((await tx.execute('PRAGMA foreign_key_check')).rows.length) throw new Error('Invalid record relationships. Nothing was imported.');
    await tx.commit();
    return counts;
  } finally {
    tx.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const snapshot = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const client = productionClient(process.env);
  try {
    await migrate(client);
    console.log('Verified imported row counts:', await importRooms(client, snapshot));
  } finally {
    client.close();
  }
}
