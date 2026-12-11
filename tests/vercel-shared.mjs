import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {startTestServer} from './sqlite-server.mjs';
import {forwardRoomRequest, STUDIO_RUSH_ORIGIN} from '../server/room-gateway.js';

const site = await startTestServer();
const origin = 'https://quiz.example';
const host = 'fixture_session=' + site.tokens[0];
const bank = JSON.parse(await readFile(new URL('../worker/questions.json', import.meta.url)));
const data = async response => {
  assert(response.ok, response.status + ' ' + (response.ok ? '' : await response.text()));
  return response.json();
};
function shared(path, options = {}) {
  return forwardRoomRequest(new Request(origin + path, options), site.origin);
}
function post(body, cookie = '', extra = {}) {
  return {method: 'POST', headers: {'content-type':'application/json', origin, cookie, ...extra}, body:JSON.stringify(body)};
}
const hostPost = (path, payload) => fetch(site.origin + path, post(payload, host, {origin: site.origin})).then(data);

try {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url)));
  const desk = config.redirects.find(rule => rule.source === '/presenter');
  assert.equal(desk.destination, STUDIO_RUSH_ORIGIN + '/presenter');
  assert.equal(config.outputDirectory, 'public');
  const files = await readdir(new URL('../public/', import.meta.url));
  assert.deepEqual(files.sort(), ['app.js','brand.png','index.html','studio-rush-template.xlsx','styles.css','views.js']);
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert(html.includes('/app.js'));
  for (const file of ['index.html','app.js','views.js']) {
    const client = await readFile(new URL('../public/' + file, import.meta.url), 'utf8');
    assert(bank.every(q => !client.includes(q.prompt) && !client.includes(q.explanation)));
  }
  const room = await hostPost('/api/rooms', {allow_repeat:true});
  const joined = await shared('/api/room?operation=join', post({pin:room.pin,nickname:'Vercel player',avatar:1},host));
  const player = await data(joined);
  const cookie = joined.headers.getSetCookie()[0];
  assert(cookie.startsWith('sr_p_' + room.room_id + '='));
  assert(cookie.includes('HttpOnly; Secure; SameSite=Strict'));
  assert(!cookie.includes('Domain='));
  const playerCookie = cookie.split(';')[0];
  const other = await fetch(site.origin+'/api/join', post({pin:room.pin,nickname:'Sites player',avatar:2},'',{origin:site.origin}));
  await data(other);
  const otherCookie = other.headers.getSetCookie()[0].split(';')[0];
  const query = '?room_id=' + room.room_id;
  const state = await data(await shared('/api/state'+query, {headers:{cookie:playerCookie}}));
  assert.equal(state.me.participant_id, player.participant_id);
  assert.equal(state.participant_count, 2);
  const hostState = async () => data(await fetch(site.origin+'/api/state'+query+'&role=host', {headers:{cookie:host}}));
  const lobby = await hostState();
  assert.deepEqual(lobby.leaderboard, state.leaderboard);
  const invalidRole = await shared('/api/state'+query+'&role=host', {headers:{cookie:host}});
  assert.equal(invalidRole.status,403);
  assert.equal((await shared('/api/room?operation=action',post({action:'start'},host))).status,404);
  const noPlayer = await shared('/api/state'+query, {headers:{cookie:host,'oai-authenticated-user-email':'gourav@example.test','oai-authenticated-user-id':'presenter'}});
  assert.equal(noPlayer.status,403);
  assert.equal((await shared('/api/avatar',post({room_id:room.room_id,avatar:3},playerCookie,{origin:'https://other.example'}))).status,403);
  assert.equal((await shared('/api/avatar',post({room_id:room.room_id,avatar:3},playerCookie))).status,200);
  const projection = await data(await shared('/api/state'+query+'&role=projector&projector='+room.projector_token));
  assert.equal(projection.participant_count,2);
  assert.equal(projection.me,null);
  assert(!Object.hasOwn(projection,'projector_token'));
  const stream = await shared('/api/room'+query+'&operation=events', {headers:{cookie:playerCookie}});
  assert.equal(stream.headers.get('content-type'),'text/event-stream');
  assert.match(stream.headers.get('cache-control'),/no-store/);
  const reader = stream.body.getReader();
  try { assert.match(new TextDecoder().decode((await reader.read()).value), /event: state/); }
  finally { await reader.cancel(); }
  const qr = await shared('/api/room?operation=qr&pin='+room.pin);
  assert(qr.ok && (await qr.text()).includes('<svg'));

  const ready = await hostState();
  await hostPost('/api/action',{room_id:room.room_id,action:'start',round_id:null,state_version:ready.state_version});
  const opening = await hostState();
  await sleep(Math.max(0,opening.opened_at-opening.server_now+10));
  const answer = {room_id:room.room_id,round_id:opening.round_id,answer:bank[0].correct};
  const packet = {...answer,idempotency_key:crypto.randomUUID()};
  const result = await data(await shared('/api/submit',post(packet,playerCookie)));
  assert.equal(result.result,'WON');
  const second = await data(await fetch(site.origin+'/api/submit',post({...answer,idempotency_key:crypto.randomUUID()},otherCookie,{origin:site.origin})));
  assert.equal(second.result,'CORRECT');
  assert.deepEqual(await data(await shared('/api/submit',post(packet,playerCookie))),result);
  const standings = await hostState();
  assert.deepEqual(standings.leaderboard.map(p=>p.correct),[1,1]);
  await hostPost('/api/action',{room_id:room.room_id,action:'end',round_id:opening.round_id,state_version:standings.state_version});
  const end = await data(await shared('/api/state'+query,{headers:{cookie:playerCookie}}));
  assert.equal(end.status,'FINAL_RESULTS');
  assert.equal(end.results[0].winner_participant_id,player.participant_id);
  console.log('PASS Vercel build, same PIN on both origins, player session, projector, streaming, role checks, atomic winner, standings and final results.');
} finally {
  await site.stop();
}
