import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient } from '@libsql/client';
import { Hono } from 'hono';
import { registerGame } from '../server/app.js';
import { migrate } from '../server/migrations.js';
import { presenterAuth } from '../server/presenter.js';
import { gameTables, importRooms } from '../scripts/import-rooms.mjs';

const origin = 'https://studio.example.test';
const email = 'organiser@example.test';
async function database(t) {
  const directory = await mkdtemp(join(tmpdir(), 'studio-libsql-'));
  const client = createClient({ url: 'file:' + join(directory, 'db.sqlite') });
  t.after(async () => { client.close(); await rm(directory, { recursive: true, force: true }); });
  await migrate(client);
  await migrate(client);
  return client;
}

test('Vercel handles presenter login, room creation, joins and concurrent answers on libSQL', async t => {
  const client = await database(t);
  const allowed = new Set([email]);
  let nonce;
  const provider = {
    async begin(state, value) { nonce = value; return { url: 'https://provider.example/?state=' + state, verifier: 'test-pkce' }; },
    async identity(code, verifier, value) {
      assert.equal(verifier, 'test-pkce'); assert.equal(value, nonce);
      return { subject: 'test-subject', email: code === 'organiser' ? email : 'student@example.test' };
    },
  };
  const auth = presenterAuth(client, { origin, allowed }, provider);
  const pending = [];
  const app = registerGame(new Hono(), { client, auth, presenterEmails: email, waitUntil: p => pending.push(p) });
  const request = (path, options) => app.request(new Request(origin + path, options));
  const post = (path, body, session) => request(path, {
    method: 'POST', headers: { 'content-type': 'application/json', origin, cookie: session || '' }, body: JSON.stringify(body),
  });
  async function login(code) {
    const start = await request('/auth/login');
    const flow = start.headers.get('set-cookie').split(';')[0];
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const callback = '/auth/callback?state=' + state + '&code=' + code;
    assert.equal((await request(callback)).status, 403);
    const response = await request(callback, { headers: { cookie: flow } });
    assert.equal((await request(callback, { headers: { cookie: flow } })).status, 403);
    return response;
  }
  assert.equal((await request('/healthz')).status, 200);
  assert.match(await (await request('/presenter')).text(), /data-presenter-auth="google"/);
  assert.equal((await request('/api/rooms')).status, 403);
  assert.equal((await login('student')).status, 403);
  const success = await login('organiser');
  assert.equal(success.status, 303);
  const session = success.headers.getSetCookie().find(s => s.startsWith('__Host-sr_presenter=')).split(';')[0];
  const rooms = await request('/api/rooms', { headers: { cookie: session } });
  assert.equal((await rooms.json()).email, email);
  const created = await post('/api/rooms', { allow_repeat: true }, session);
  assert.equal(created.status, 201);
  const { room_id, pin } = await created.json();
  const players = await Promise.all(['One', 'Two'].map(async nickname => {
    const joined = await post('/api/join', { pin, nickname, avatar: 0 });
    assert.equal(joined.status, 201);
    return joined.headers.get('set-cookie').split(';')[0];
  }));
  const state = () => request('/api/state?role=host&room_id=' + room_id, { headers: { cookie: session } }).then(r => r.json());
  const lobby = await state();
  assert.equal(lobby.participant_count, 2);
  assert.equal((await post('/api/action', { action: 'start', room_id, round_id: null, state_version: lobby.state_version }, session)).status, 200);
  await client.execute({ sql: 'UPDATE rounds SET opened_at=?, deadline_at=? WHERE room_id=?', args: [Date.now()-1000, Date.now()+30000, room_id] });
  const round = await state();
  const { default: questions } = await import('../worker/questions.json', { with: { type: 'json' } });
  const responses = await Promise.all(players.map(player => post('/api/submit', {
    room_id, round_id: round.round_id, answer: questions[0].correct, idempotency_key: crypto.randomUUID(),
  }, player)));
  assert.deepEqual(responses.map(r => r.status), [200, 200]);
  const receipts = await Promise.all(responses.map(r => r.json()));
  assert.deepEqual(receipts.map(r => r.result).sort(), ['CORRECT', 'WON']);
  const source = { version: 1, tables: {} };
  for (const name of gameTables) {
    const result = await client.execute('SELECT * FROM ' + name);
    source.tables[name] = result.rows.map(row => Object.fromEntries(result.columns.map(c => [c, row[c]])));
  }
  const target = await database(t);
  const counts = await importRooms(target, source);
  assert.equal(counts.rooms, 1); assert.equal(counts.submissions, 2); assert.equal(counts.receipts, 2);
  assert.deepEqual(await importRooms(target, source), counts);
  const altered = structuredClone(source);
  altered.tables.participants[0].name = 'Edited after snapshot';
  await assert.rejects(importRooms(target, altered), /differs from snapshot/);
  assert.equal((await target.execute("SELECT count(*) AS n FROM sqlite_schema WHERE type='trigger'")).rows[0].n, 4);
  assert.equal((await target.execute('SELECT count(*) AS n FROM presenter_sessions')).rows[0].n, 0);
  assert.equal((await request('/auth/logout', { method: 'POST', headers: { cookie: session, origin } })).status, 303);
  assert.equal((await request('/api/rooms', { headers: { cookie: session } })).status, 403);
  await Promise.all(pending);
});
