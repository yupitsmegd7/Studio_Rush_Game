// Exercises a populated v10 database and the new presenter/participant API on a disposable local server.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import {startTestServer} from './sqlite-server.mjs';

const dir=await mkdtemp(join(tmpdir(),'studio-upgrade-')), dbPath=join(dir,'quiz.sqlite');
const old={id:randomUUID(),round:randomUUID(),pid:randomUUID(),sub:randomUUID(),key:randomUUID(),token:randomUUID()};
const oldDb=new DatabaseSync(dbPath);
try {
  oldDb.exec('PRAGMA foreign_keys=ON; CREATE TABLE _local_migrations(name TEXT PRIMARY KEY)');
  for(const name of ['0000_hosting_preflight.sql','0001_retire_hosting_preflight.sql','0002_studio_rush.sql']){
    oldDb.exec(await readFile(new URL('../drizzle/'+name,import.meta.url),'utf8'));
    oldDb.prepare('INSERT INTO _local_migrations VALUES (?)').run(name);
  }
  const t=Date.now();
  oldDb.prepare("INSERT INTO rooms VALUES(?,?,?,1,'PLAY',1,1,?,?)").run(old.id,'123456','legacy-projector',t,t+86400000);
  oldDb.prepare('INSERT INTO participants VALUES(?,?,?,?,0,0,?)').run(old.pid,old.id,createHash('sha256').update(old.token).digest('hex'),'Legacy',t);
  oldDb.prepare("INSERT INTO rounds(room_id,number,id,phase,opened_at,deadline_at) VALUES(?,1,?,'TIMED',?,?)").run(old.id,old.round,t,t+30000);
  oldDb.prepare('INSERT INTO submissions VALUES(?,?,1,?,?,?,?,1,?)').run(old.sub,old.id,old.round,old.pid,old.key,2,t+80);
  oldDb.prepare('UPDATE rounds SET distributed=1 WHERE id=?').run(old.round);
} finally {oldDb.close();}

const site=await startTestServer({dbPath});
// Seed the host capability for the pre-existing fixture; new rooms receive one over HTTP.
let host='sr_h_'+old.id+'='+ 'a'.repeat(64);
site.database.prepare('INSERT INTO room_presenters VALUES (?,?)').run(old.id,createHash('sha256').update('a'.repeat(64)).digest('hex'));
async function request(path,body,cookie=host,method=body?'POST':'GET'){
  const r=await fetch(site.origin+'/api/'+path,{method,headers:{cookie,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  if(path==='rooms' && method==='POST' && r.status===201)host += '; '+r.headers.getSetCookie()[0].split(';')[0];
  return {status:r.status,body:r.headers.get('content-type').includes('json')?await r.json():await r.text(),cookie:r.headers.getSetCookie()[0]?.split(';')[0]};
}
function data(r){assert.ok(r.status<300,JSON.stringify(r));return r.body;}
const state=async(room,cookie=host)=>data(await request('state?room_id='+room,undefined,cookie));
async function act(room,type,cookie=host){
  const s=await state(room,cookie);
  return data(await request('action',{room_id:room,action:type,state_version:s.state_version,round_id:s.round_id},cookie));
}
async function player(room,name){
  const r=await request('join',{pin:room.pin,nickname:name,avatar:0},'');
  return {id:data(r).participant_id,cookie:r.cookie};
}
function submit(id,round,answer,who,key=randomUUID()){
  return request('submit',{room_id:id,round_id:round,answer,idempotency_key:key},who.cookie);
}
const q=(i)=>({prompt:'Imported question '+i,options:['Sun','Moon','Earth','Mars'],correct:3,topic:'Space',explanation:'Mars is the fourth planet.'});
try {
  const legacy=await state(old.id,'sr_p_'+old.id+'='+old.token);
  assert.equal(legacy.question_count,7);assert.equal(legacy.status,'QUESTION_LOCKED');assert.equal(legacy.me.submission,'WON');
  assert.equal(legacy.leaderboard[0].correct,1);
  await act(old.id,'reveal');assert.equal((await state(old.id)).winner.response_time_ms,80);
  await act(old.id,'end');
  const exported=data(await request('export?room_id='+old.id));
  assert(exported.includes(old.pid)&&exported.includes('distributed')&&exported.includes('codex-review'));
  assert.deepEqual(site.database.prepare('PRAGMA foreign_key_check').all(),[]);
  console.log('PASS existing room, login, receipts, clock, score and historical prize survive the schema upgrade');

  const imported=Array.from({length:9},(_,i)=>q(i+1));
  assert.equal((await request('rooms',{allow_repeat:false,questions:[]})).status,400);
  assert.equal((await request('rooms',{allow_repeat:false,questions:[{...q(1),correct:8}]})).status,400);
  for(const timing of [{reading_seconds:-1},{reading_seconds:0.5},{answer_seconds:0},{answer_seconds:601}]){
    assert.equal((await request('rooms',{allow_repeat:false,...timing})).status,400);
  }
  const room=data(await request('rooms',{allow_repeat:false,questions:imported,reading_seconds:1,answer_seconds:12})), id=room.room_id;
  const [a,b]=await Promise.all([player(room,'Aarav'),player(room,'Mira')]);
  let view=await state(id);
  const replace=async (qs,who=host)=>request('questions',{room_id:id,state_version:view.state_version,questions:qs},who,'PUT');
  assert.equal((await replace([q(1)],a.cookie)).status,403);
  assert.equal((await replace([{...q(1),options:['Sun','','Earth','Mars']}])).status,400);
  assert.equal((await state(id)).question_count,9);
  data(await replace(imported));
  assert.deepEqual((await state(id)).leaderboard.map(p=>[p.place,p.correct]),[[1,0],[1,0]]);
  await act(id,'start');
  view=await state(id);
  assert.equal(view.status,'COUNTDOWN');assert(view.opened_at-view.server_now>0&&view.opened_at-view.server_now<=1000);
  assert.equal(view.deadline_at-view.opened_at,12000);assert.equal(view.question.prompt,imported[0].prompt);assert.equal(view.question.correct,undefined);
  assert.equal((await submit(id,view.round_id,3,a)).status,409);
  assert.equal((await replace([q(1)])).status,409);
  await sleep(view.opened_at-view.server_now+8);
  view=await state(id);
  assert.equal(view.question.prompt,imported[0].prompt);assert.equal(view.question.correct,undefined);
  const k=randomUUID(),win=data(await submit(id,view.round_id,3,b,k));
  await sleep(5);
  assert.equal(win.result,'WON');assert.equal(data(await submit(id,view.round_id,3,a)).result,'CORRECT');
  assert.deepEqual(data(await submit(id,view.round_id,3,b,k)),win);
  view=await state(id,a.cookie);assert.equal(view.status,'QUESTION_OPEN');
  assert.deepEqual(view.leaderboard.map(p=>[p.name,p.place,p.correct]),[['Mira',1,1],['Aarav',2,1]]);
  assert.deepEqual(view.leaderboard.map(p=>[p.points,p.bonus]),[[12,2],[10,0]]);
  assert.equal(view.leaderboard[0].response_ms,win.response_time_ms);
  site.database.exec('SAVEPOINT check_ties');
  try {
    site.database.exec('UPDATE score_totals SET fastest=0,elapsed=500');
    assert.deepEqual((await state(id)).leaderboard.map(p=>p.place),[1,1]);
    site.database.prepare('UPDATE score_totals SET elapsed=499 WHERE participant_id=?').run(a.id);
    assert.deepEqual((await state(id)).leaderboard.map(p=>[p.name,p.place]),[['Aarav',1],['Mira',2]]);
  } finally {site.database.exec('ROLLBACK TO check_ties; RELEASE check_ties');}
  await act(id,'pause');await act(id,'resume');
  await sleep(8);
  site.database.prepare('UPDATE rounds SET deadline_at=? WHERE id=?').run(Date.now()-1,view.round_id);
  await act(id,'reveal');
  assert.equal((await state(id)).winner.response_time_ms,win.response_time_ms);
  for(const type of ['explain','next','start'])await act(id,type);
  view=await state(id);await sleep(view.opened_at-view.server_now+8);
  assert.equal(data(await submit(id,view.round_id,3,b)).result,'CORRECT');
  assert.equal(data(await submit(id,view.round_id,3,a)).result,'WON');
  assert.deepEqual((await state(id)).leaderboard.map(p=>[p.name,p.points]),[['Mira',24],['Aarav',20]]);
  await act(id,'void');assert.deepEqual((await state(id)).leaderboard.map(p=>p.correct),[1,1]);
  await act(id,'rerun');assert.notEqual((await state(id)).round_id,view.round_id);
  for(let i=2;i<=8;i++){
    await act(id,'void');await act(id,'skip');await act(id,'start');
  }
  view=await state(id);assert.equal(view.round_number,9);assert.equal(view.question_count,9);
  await sleep(view.opened_at-view.server_now+8);
  data(await submit(id,view.round_id,3,a));
  const forged=await request('action',{action:'end',room_id:id,round_id:view.round_id,state_version:view.state_version},a.cookie);
  assert.equal(forged.status,403);
  await act(id,'end');await act(id,'end');
  const ended=await state(id,b.cookie);
  assert.equal(ended.status,'FINAL_RESULTS');assert.equal(ended.results.length,9);
  assert.deepEqual(ended.leaderboard.map(p=>[p.name,p.place,p.correct]),[['Aarav',1,2],['Mira',2,1]]);
  assert.deepEqual(ended.leaderboard.map(p=>p.points),[22,12]);
  assert.equal(ended.results[8].question_id,'import-9');
  assert.equal((await submit(id,view.round_id,3,b)).status,409);
  assert.equal((await request('join',{pin:room.pin,nickname:'Late',avatar:0},'')).status,409);
  assert.equal((await request('action',{action:'start',room_id:id,round_id:view.round_id,state_version:ended.state_version})).status,409);
  const empty=data(await request('rooms',{allow_repeat:true}));await act(empty.room_id,'end');
  assert.deepEqual((await state(empty.room_id)).results,[]);assert.deepEqual((await state(empty.room_id)).leaderboard,[]);
  console.log('PASS imports, nine rounds, per-room isolation, timing, score ordering, repeat prizes, void/rerun, end-room authorization and export');
} finally {await site.stop();await rm(dir,{recursive:true,force:true});}
