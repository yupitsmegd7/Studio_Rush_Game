// Exercise ordinary role boundaries against the built Worker and a disposable database.
import assert from 'node:assert/strict';
import {startTestServer} from './sqlite-server.mjs';
const site=await startTestServer();
async function call(path,body,cookie=''){
  const headers={'content-type':'application/json',origin:site.origin};
  if(cookie)headers.cookie=cookie;
  return fetch(site.origin+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
}
const session=r=>r.headers.getSetCookie()[0].split(';')[0];
try{
 const h='fixture_session='+site.tokens[0];
 const created=await call('/api/rooms',{allow_repeat:true},h);
 assert.equal(created.status,201);
 const room=await created.json();
 const p=await call('/api/join',{pin:room.pin,nickname:'QA Orchid',avatar:1});
 const player=session(p),user=await p.json();
 const read='/api/state?room_id='+room.room_id;
 const state=await (await call(read,undefined,h)).json();
 for(const action of ['start','pause','resume','reveal','explain','void','rerun','next']){
   assert.equal((await call('/api/action',{room_id:room.room_id,round_id:null,state_version:state.state_version,action},player)).status,403);
 }
 assert.equal((await call('/api/kick',{room_id:room.room_id,participant_id:user.participant_id},player)).status,403);
 assert.equal((await call('/api/distribute',{room_id:room.room_id,round_number:1,distributed:true},player)).status,403);
 assert.equal((await call('/api/rooms',{allow_repeat:true},player)).status,403);
 assert.equal((await call('/api/export?room_id='+room.room_id,undefined,player)).status,403);
 assert.equal((await call('/worker/questions.json',undefined,player)).status,404);
 assert.equal((await call('/api/action',{room_id:room.room_id,round_id:null,state_version:state.state_version,action:'explain'},h)).status,409);
 const x=await call('/api/avatar',{room_id:room.room_id,avatar:5},player);assert.equal(x.status,200);
 const me=(await (await call(read,undefined,player)).json()).me;assert.equal(me.avatar,5);
 assert.equal((await call('/api/kick',{room_id:room.room_id,participant_id:user.participant_id},h)).status,200);
 assert.equal((await call(read,undefined,player)).status,403);
 assert.equal((await call('/api/join',{pin:room.pin,nickname:'QA Orchid',avatar:1},player)).status,403);
 assert.equal((await (await call(read,undefined,h)).json()).participant_count,0);
 console.log('PASS participant and presenter role boundaries, private bank 404, invalid phase, lobby avatar, moderation and revocation.');
}finally{await site.stop();}
