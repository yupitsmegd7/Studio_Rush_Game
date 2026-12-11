import assert from 'node:assert/strict';
import { startTestServer } from './sqlite-server.mjs';

const site = await startTestServer();
try {
  const create = () => fetch(site.origin+'/api/rooms', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"allow_repeat":true}',
  });
  const first = await create(), second = await create();
  assert.equal(first.status,201);
  assert.equal(second.status,201);
  const room = await first.json();
  const cookie = second.headers.get('set-cookie').split(';')[0];
  const desk = await fetch(site.origin+'/api/rooms', { headers: {cookie} });
  assert.deepEqual((await desk.json()).rooms.map(r=>r.room_id), [(await second.json()).room_id]);
  const state = await fetch(site.origin+'/api/state?role=host&room_id='+room.room_id, { headers: {cookie} });
  assert.equal(state.status,403);
  console.log('PASS independent presenters can create rooms and control their own games.');
} finally {
  await site.stop();
}
