// Run via pg_virtualenv only. Keep the entire integration database disposable.
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {randomUUID, randomBytes, createHash} from 'node:crypto';
import worker from '../dist/server/index.js';
import {studioDatabase} from '../server/supabase.js';

function sql(input){
  return execFileSync('psql',['-XqAt','-v','ON_ERROR_STOP=1'],{encoding:'utf8',input,maxBuffer:4194304}).trim();
}
assert.match(process.env.PGPORT||'',/^\d+$/);
assert.match(sql('show data_directory;'),/\/tmp\/|\/regress/);
const secret=randomBytes(32).toString('hex');
import {installSQL,credentialSQL} from '../scripts/neon-schema.mjs';
import {gameSecret} from '../server/neon.js';
const installer=installSQL();
const key=gameSecret(secret);
sql('begin;'+installer+credentialSQL.replace('$1',"'"+key+"'")+';'+installer+
  "select studio_rush.request_v1('"+key+"','health','{}');rollback;");
const config=JSON.stringify({origin:'https://example.supabase.co',publishable:'test',secret});
sql('begin; create role anon;create role authenticated;create role service_role;\n'+
  readFileSync('supabase/studio.sql','utf8')+
  "\ninsert into studio_rush.credential(digest) values(sha256(convert_to('"+secret+"','UTF8')));commit;");
assert.equal(sql("select has_table_privilege('anon','studio_rush.rooms','select')"),'f');
assert.equal(sql("select has_table_privilege('authenticated','studio_rush.players','select')"),'f');
assert.throws(()=>sql("set role anon; select public.studio_rush_v1('bad','health','{}');"),/Unauthorized game server/);
const quote=x=>"'"+String(x).replaceAll("'","''")+"'";
const db=studioDatabase(config,async(url,{body})=>{
  const {secret,op,b}=JSON.parse(body);
  const args=[secret,op,JSON.stringify(b)].map(quote);
  const row=sql('set role anon;select public.studio_rush_v1('+args.join(',')+');');
  return new Response(row||'null');
});
const env={DB:db};
assert.equal((await db.call('health')).schema,1);
const N=400;
async function api(path,data,cookie='',method=data?'POST':'GET',status=200){
  const r=await worker.fetch(new Request('https://studio.example/api/'+path,{
    method,headers:{cookie,'content-type':'application/json'},body:data?JSON.stringify(data):undefined
  }),env,{waitUntil:()=>{}});
  const text=await r.text();
  assert.equal(r.status,status,path+' '+text.slice(0,120));
  if(path.startsWith('export'))return text;
  return {...JSON.parse(text),cookie:r.headers.get('set-cookie')?.split(';')[0]};
}
const host=await api('rooms',{allow_repeat:false,reading_seconds:0,answer_seconds:60},'','POST',201);
const {room_id,pin}=host;
const get=(c=host.cookie)=>api('state?room_id='+room_id,null,c);
const action=async action=>{
  const {round_id,state_version}=await get();
  return api('action?state=1',{action,state_version,round_id,room_id},host.cookie);
};
assert.equal((await api('rooms',null,host.cookie)).rooms.length,1);
const question={prompt:'Name the second letter',options:['A','B','C','D'],correct:1};
await api('questions',{room_id,questions:[question,question,question],state_version:(await get()).state_version},host.cookie,'PUT');
const players=await Promise.all(Array.from({length:N},(_,i)=>api('join',{pin,nickname:'Player '+i,avatar:i%6},'','POST',201)));
const p=players[0],q=players[1];
const tokenHash=createHash('sha256').update(p.cookie.split('=')[1]).digest('hex');
const index=JSON.parse(sql("select jsonb_object_agg(token_hash,jsonb_build_array(id,last_seen)) from studio_rush.players where room_id="+quote(room_id)+" and not removed;"));
assert.equal(index[tokenHash][0],p.participant_id);
const lobby=await worker.roomFrame(db,room_id);
env.feed={read:async()=>({...lobby,sessions:index})};
db.provider='neon';
const phone=await api('state?role=player&compact=1&room_id='+room_id,null,p.cookie);
assert.equal(phone.me.participant_id,p.participant_id);
assert(!JSON.stringify(phone).includes(tokenHash));
assert(!JSON.stringify(phone).includes('sessions'));
await api('state?role=player&room_id='+room_id,null,p.cookie+'invalid','GET',403);
delete env.feed;delete db.provider;
await api('avatar',{room_id,avatar:4},p.cookie);
assert.equal((await get(p.cookie)).me.avatar,4);
const project=await api('state?room_id='+room_id+'&projector='+host.projector_token);
assert.equal(project.participants.length,N);assert.equal(project.projector_token,undefined);
await api('action',{room_id,action:'start'},p.cookie,'POST',403);
const send=(player,round_id,answer=1,idempotency_key=randomUUID())=>api('submit',{room_id,round_id,answer,idempotency_key},player.cookie);
for(let i=0;i<2;i++){
  const round=await action('start');
  assert.equal(round.question.correct,undefined);
  assert.equal(round.status,'QUESTION_OPEN');
  await action('pause');await action('resume');
  const id=round.round_id,key=randomUUID();
  const first=await send(p,id,1,key);
  assert.equal(first.result,i===0?'WON':'CORRECT');
  assert.deepEqual(await send(p,id,1,key),first);
  const replies=await Promise.all(players.slice(1).map((player,index)=>send(player,id,index%5===4?2:1)));
  assert.equal(replies.filter(r=>r.result==='WON').length,i);
  const frame=await worker.roomFrame(db,room_id);
  assert.equal(frame.players.size,N);
  assert.equal(frame.state.submission_count,N);
  assert.equal(frame.state.leaderboard[0].points,(i+1)*12);
  assert.equal(frame.state.leaderboard[0].id,p.participant_id);
  assert.equal(frame.state.leaderboard[1].bonus,0);
  assert.equal(frame.state.winner,null);
  assert.equal(frame.state.projector_token,undefined);
  assert.equal(frame.players.get(p.participant_id).submission,first.result);
  if(!i){
    sql("update studio_rush.rounds set deadline_at=studio_rush.millis()-1 where id="+quote(id));
    assert.equal((await action('reveal')).winner.participant_id,p.participant_id);
    assert.equal((await action('explain')).question.correct,1);
    await action('next');
  }else{
    const v=await action('void');assert.equal(v.leaderboard[0].points,12);
    assert.equal(v.submission_count,0);
    const again=await action('rerun');
    assert.notEqual(again.round_id,id);
    assert.equal((await send(q,again.round_id)).result,'WON');
  }
}
const end=await action('end');assert.equal(end.results.length,2);
assert.equal(end.leaderboard[0].points,22);
await api('distribute',{room_id,distributed:true,round_number:1},host.cookie);
assert.match(await api('export?room_id='+room_id,null,host.cookie),/distributed/);
await api('rooms',{room_id,confirm:pin},host.cookie,'DELETE');
assert.equal(sql('select count(*) from studio_rush.attempts;'),'0');
console.log('PASS 400');
