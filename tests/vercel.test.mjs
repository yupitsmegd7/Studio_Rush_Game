import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient } from '@libsql/client';
import { Hono } from 'hono';
import { roomFeed } from '../server/room-feed.js';
import { registerGame } from '../server/app.js';
import { migrate } from '../server/migrations.js';
import { gameTables, importRooms } from '../scripts/import-rooms.mjs';

const origin = 'https://studio.example.test';
async function database(t) {
  const directory = await mkdtemp(join(tmpdir(), 'studio-libsql-'));
  const client = createClient({ url: 'file:' + join(directory, 'db.sqlite') });
  t.after(async () => { client.close(); await rm(directory, { recursive: true, force: true }); });
  await migrate(client);
  await migrate(client);
  return client;
}

test('Vercel handles account-free room creation, joins and concurrent answers on libSQL', async t => {
  const client = await database(t);
  const pending = [];
  const app = registerGame(new Hono(), { client, waitUntil: p => pending.push(p) });
  const request = (path, options) => app.request(new Request(origin + path, options));
  const post = (path, body, session) => request(path, {
    method: 'POST', headers: { 'content-type': 'application/json', origin, cookie: session || '' }, body: JSON.stringify(body),
  });
  assert.equal((await request('/healthz')).status, 200);
  assert.equal((await request('/presenter')).status, 200);
  assert.deepEqual(await (await request('/api/rooms')).json(), { rooms: [] });
  const created = await post('/api/rooms', { allow_repeat: true });
  const session = created.headers.get('set-cookie').split(';')[0];
  assert.equal(created.status, 201);
  const { room_id, pin } = await created.json();
  assert.deepEqual(await (await request('/api/rooms')).json(), { rooms: [] });
  const mine = await request('/api/rooms', { headers: { cookie: session } });
  assert.deepEqual((await mine.json()).rooms.map(room => room.room_id), [room_id]);
  const other = await post('/api/rooms', { allow_repeat: true });
  const otherSession = other.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/api/action', { room_id, action: 'end' }, otherSession)).status, 403);
  const beforeJoins=await (await request('/api/state?role=host&room_id='+room_id,{headers:{cookie:session}})).json();
  const players = await Promise.all(['One', 'Two'].map(async nickname => {
    const joined = await post('/api/join', { pin, nickname, avatar: 0 });
    assert.equal(joined.status, 201);
    return joined.headers.get('set-cookie').split(';')[0];
  }));
  const retryKey=crypto.randomUUID().replaceAll('-','').repeat(2);
  const retryBody={pin:(await other.clone().json()).pin,nickname:'Retry',avatar:0,join_key:retryKey};
  const attempts=await Promise.all([post('/api/join',retryBody),post('/api/join',retryBody)]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,201]);
  assert.equal((await attempts[0].json()).participant_id,(await attempts[1].json()).participant_id);
  const state = () => request('/api/state?role=host&room_id=' + room_id, { headers: { cookie: session } }).then(r => r.json());
  const lobby = await state();
  assert.equal(lobby.participant_count, 2);
  const started=await post('/api/action?state=1',{action:'start',room_id,round_id:null,state_version:beforeJoins.state_version},session);
  assert.equal(started.status,200);
  const reading=await started.json();
  assert.equal(reading.status,'COUNTDOWN');
  assert.equal(reading.reading_seconds,10);assert.equal(reading.answer_seconds,30);
  assert.equal(reading.deadline_at-reading.opened_at,30000);
  assert.ok(reading.question.prompt);assert.equal(reading.question.correct,undefined);
  await client.execute({ sql: 'UPDATE rounds SET opened_at=?, deadline_at=? WHERE room_id=?', args: [Date.now()-1000, Date.now()+30000, room_id] });
  const round = await state();
  const { default: questions } = await import('../worker/questions.json', { with: { type: 'json' } });
  const responses = await Promise.all(players.map(player => post('/api/submit', {
    room_id, round_id: round.round_id, answer: questions[0].correct, idempotency_key: crypto.randomUUID(),
  }, player)));
  assert.deepEqual(responses.map(r => r.status), [200, 200]);
  const receipts = await Promise.all(responses.map(r => r.json()));
  assert.deepEqual(receipts.map(r => r.result).sort(), ['CORRECT', 'WON']);
  assert.deepEqual((await state()).leaderboard.map(p=>p.points),[12,10]);
  const source = { version: 1, tables: {} };
  for (const name of gameTables) {
    const result = await client.execute('SELECT * FROM ' + name);
    source.tables[name] = result.rows.map(row => Object.fromEntries(result.columns.map(c => [c, row[c]])));
  }
  const target = await database(t);
  const counts = await importRooms(target, source);
  assert.equal(counts.rooms, 2); assert.equal(counts.submissions, 2); assert.equal(counts.receipts, 2);
  assert.deepEqual(await importRooms(target, source), counts);
  assert.equal((await target.execute('SELECT sum(fastest) n FROM score_totals')).rows[0].n,1);
  const altered = structuredClone(source);
  altered.tables.participants[0].name = 'Edited after snapshot';
  await assert.rejects(importRooms(target, altered), /differs from snapshot/);
  assert.equal((await target.execute("SELECT count(*) AS n FROM sqlite_schema WHERE type='trigger'")).rows[0].n, 6);
  await Promise.all(pending);
});

test('room feed shares one encrypted frame and keeps receipts scoped to their room', async () => {
  const room=crypto.randomUUID(), member=crypto.randomUUID();
  const data={state:{room_id:room},sessions:{privateHash:[member,123]},players:new Map([[member,{nickname:'Private player',submission:'WON'}]])};
  let reads=0, saved;
  const server=roomFeed(origin,'test-secret');
  const feed=roomFeed(origin,'test-secret',async url=>{
    reads++;
    const parts=url.pathname.split('/');
    const response=await server.response(parts.at(-2),parts.at(-1),async()=>data);
    assert.equal(response.headers.get('Vercel-CDN-Cache-Control'),'public, s-maxage=1');
    saved=await response.arrayBuffer();
    assert(!Buffer.from(saved).includes(Buffer.from('Private player')));
    assert(!Buffer.from(saved).includes(Buffer.from('privateHash')));
    return new Response(saved);
  });
  const [first,second]=await Promise.all([feed.read(room),feed.read(room)]);
  assert.deepEqual(first,data);assert.equal(first,second);assert.equal(reads,1);
  assert.equal((await server.response(room,'invalid',()=>assert.fail())).status,404);
  const swapped=roomFeed(origin,'test-secret',async()=>new Response(saved));
  await assert.rejects(swapped.read(crypto.randomUUID()));
});
