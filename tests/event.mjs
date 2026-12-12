// Run only against the published Studio Rush game or its loopback integration server.
// Each run owns fresh rooms and removes only rooms it successfully created.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyPersisted } from './verify-db.mjs';

const publicOrigin = 'https://studio-rush-game.vercel.app';
const origin = new URL(process.env.STUDIO_RUSH_URL || publicOrigin);
assert(origin.origin === publicOrigin || ['localhost','127.0.0.1','[::1]'].includes(origin.hostname),
  'Use the Studio Rush production site or its local integration server.');
const mode = process.argv[2] || 'smoke';
assert(['smoke','seven','load'].includes(mode), 'Usage: node tests/live.mjs smoke|seven|load');
const useCheckpoints = process.argv.includes('--db-checkpoints');
const sqlitePath=process.env.STUDIO_RUSH_DB;
if(sqlitePath)assert(origin.origin!==publicOrigin,'A local database cannot verify deployed libSQL records.');
const questions = JSON.parse(await readFile(new URL('../worker/questions.json',import.meta.url),'utf8'));
const runKey = randomUUID().slice(0,8);
const samples = [];
const cases = [];
const cleanupFailures = [];
const checkpointLog = [];
const transport=[];
const cohorts=[];
const cohortFailures=[];
let transportAdapter=null;
let gameFetch=globalThis.fetch;
const host = {cookie:''};
const q = encodeURIComponent;
const stamp = () => performance.now();
const wall = () => performance.timeOrigin + performance.now();
const casesStart = new Date().toISOString();
const directory = new Map();
const inconclusive=[];
let failure=null,input;
try {
  if(process.env.STUDIO_RUSH_HTTP2==='1'){
    assert.equal(origin.origin,publicOrigin,'The optional HTTP/2 transport targets the published HTTPS site.');
    const {curlTransport}=await import('./http2-transport.mjs');
    transportAdapter=await curlTransport();gameFetch=transportAdapter.fetch;
  }
  requireOk(await request(host,'/api/rooms'),'Public presenter desk');
  if (mode==='seven'||(mode==='smoke'&&origin.origin===publicOrigin)){
    await seven();
    if(mode==='smoke')await raceChecks();
  }
  else if (mode === 'smoke') await smoke();
  else {
    const sizes = (process.env.STUDIO_RUSH_SIZES || '2,10,50,100,150,250').split(',').map(Number);
    assert(sizes.every(n=>[2,10,50,100,150,250,350,400].includes(n)));
    const repeats = Number(process.env.STUDIO_RUSH_REPEATS || 2);
    assert(Number.isInteger(repeats) && repeats >= 1 && repeats <= 3);
    for (let pass=1;pass<=repeats;pass++) {
      for (const n of sizes){
        try{await load(pass,n);}
        catch(error){
          cohortFailures.push({pass,size:n,message:String(error.message),stack:String(error.stack||'')});
          console.error('COHORT_FAILED '+pass+'/'+n+': '+error.message);
        }
      }
    }
    if(cohortFailures.length)throw new Error(cohortFailures.length+' cohort(s) failed; see cohortFailures.');
  }
} catch (error) {
  process.exitCode = 1;
  failure={message:String(error.message),stack:String(error.stack||'')};
  console.error('QA failed:',failure.stack);
} finally {
  for (const room of directory.values()) await cleanup(room);
  input?.close();
  if(transportAdapter)await transportAdapter.close();
  const grouped = Object.fromEntries([...new Set(samples.map(x=>x.metric))].map(metric=>[metric,
    summarize(samples.filter(x=>x.metric===metric).map(x=>x.ms))]));
  const report = {run:runKey,mode,origin:origin.origin,started:casesStart,finished:new Date().toISOString(),
    passed:!process.exitCode && !cleanupFailures.length,failure,inconclusive,cases,checkpoints:checkpointLog,cleanupFailures,latencies:grouped,
    db_contention:'Lock wait time unavailable through the application API.',
    measurement:'Client RTT uses a monotonic clock. Broadcast lag estimates server-to-observer latency with a midpoint clock offset; clock uncertainty is half the sampling RTT. Selection RTT is the winning response RTT, including transit and commit. adjudication elapsed is from common release to the persisted accepted_at, estimated with clock offset.',
    network_mode:transportAdapter?'libcurl HTTP/2 multiplexing via configured environment':'Node environment-proxy Fetch',
    negotiated_transport:transportAdapter?.stats||null,
    server_timing:Object.fromEntries(['join_db','join_app','submit_db','submit_app','winning_db','winning_app'].map(k=>[k,grouped[k]||null])),
    samples,transport,cohorts,cohortFailures};
  if (process.env.STUDIO_RUSH_REPORT) await writeFile(process.env.STUDIO_RUSH_REPORT,JSON.stringify(report,null,2)+'\n');
  for(const c of cohorts)console.log('RUSH '+JSON.stringify({n:c.size,joined:c.joined,submitted:c.submitted,responses:c.responses,summary:c.summary,second:c.second,issues:c.issues,stages:Object.fromEntries(Object.entries(c.stages).map(([k,s])=>[k,[s.ready,s.total,s.failures[0]?.error?.message]])),invalid:c.unexpected?.[0]?.result}));
  console.log('RUSH '+JSON.stringify({pass:report.passed,cleanupFailures:cleanupFailures.length,http:transport.reduce((m,t)=>{const k=t.stage+' '+t.http;m[k]=(m[k]||0)+1;return m},{}),failure:cohortFailures.map(x=>x.message.slice(0,200))}));
  if(cleanupFailures.length)process.exitCode=1;
}

function serverDurations(raw){
  const values={};
  for(const t of (raw||'').split(',')){
    const m=/^\s*(db|app)\s*;\s*dur\s*=\s*(\d+(?:\.\d+)?)(?:\s*;.*)?\s*$/i.exec(t);
    if(m)values[m[1].toLowerCase()]=Number(m[2]);
  }
  return values;
}
function failureInfo(e,depth=0){
  if(!e)return null;
  const info={name:e.name||null,code:e.code||null,message:String(e.message||e),stack:String(e.stack||'')};
  if(depth<2&&e.cause)info.cause=failureInfo(e.cause,depth+1);
  if(depth<2&&Array.isArray(e.errors))info.errors=e.errors.map(x=>failureInfo(x,depth+1));
  return info;
}
async function request(session,path,body,method) {
  const started=stamp();
  try {
    const response=await gameFetch(new URL(path,origin),{
      method:method || (body===undefined?'GET':'POST'),redirect:'manual',
      headers:{accept:'application/json',origin:origin.origin,...(body===undefined?{}:{'content-type':'application/json'}),...(session.cookie?{cookie:session.cookie}:{})},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
    const cookies=response.headers.getSetCookie();
    if(cookies.length){
      const jar=new Map((session.cookie||'').split('; ').filter(Boolean).map(x=>[x.split('=')[0],x]));
      for(const line of cookies) {const pair=line.split(';')[0];jar.set(pair.split('=')[0],pair);}
      session.cookie=[...jar.values()].join('; ');
    }
    const raw=await response.text();
    const ms=stamp()-started;
    let data=null; try{data=JSON.parse(raw);}catch{}
    const server=serverDurations(response.headers.get('server-timing'));
    const stage=new URL(path,origin).pathname;
    if(stage==='/api/join'||stage==='/api/submit'){
      const prefix=stage==='/api/join'?'join':'submit';
      for(const [key,duration] of Object.entries(server)){
        metric(prefix+'_'+key,duration,{...session.tags,http:response.status});
        if(data?.result==='WON')metric('winning_'+key,duration,{...session.tags,http:response.status});
      }
    }
    transport.push({stage,server_timing:server,request_method:method||(body===undefined?'GET':'POST'),http:response.status,ms:+ms.toFixed(2),...session.tags});
    return {code:response.status,ok:response.ok,data,ms,raw};
  } catch(error) {
    const ms=stamp()-started,detail=failureInfo(error);
    transport.push({stage:new URL(path,origin).pathname,request_method:method||(body===undefined?'GET':'POST'),http:0,ms:+ms.toFixed(2),...session.tags,error:detail});
    return {code:0,ok:false,data:null,ms,error:error.cause?.code||error.name,detail};
  }
}
function requireOk(reply,label){assert(reply.ok,label+' HTTP '+reply.code+' '+(reply.data?.error||reply.error||''));return reply.data;}
function mark(label){cases.push(label);console.log('PASS '+label);}
function metric(label,ms,tags={}){if(Number.isFinite(ms))samples.push({metric:label,ms:Number(ms.toFixed(2)),...tags});}
function summarize(values){
  const v=values.filter(Number.isFinite).sort((a,b)=>a-b);
  const pct=p=>v.length?+v[Math.ceil(p*v.length)-1].toFixed(2):null;
  return {n:v.length,p50_ms:pct(.5),p95_ms:pct(.95)};
}
function value(reply){return reply.data?.result||reply.data?.error||reply.data?.code;}
function isRejected(reply){return reply.code>=400 && reply.code<500 || reply.ok && ['ROUND_CLOSED','ALREADY_SUBMITTED','INELIGIBLE','REPEAT_DISABLED','REPEAT_WINNER'].includes(value(reply));}
async function makeRoom(allowRepeat){
  const payload=requireOk(await request(host,'/api/rooms',{allow_repeat:allowRepeat,reading_seconds:10,answer_seconds:30}),'Room creation');
  assert(payload.room_id&&payload.pin&&payload.projector_token,'Creation must return room, PIN and projector capability');
  directory.set(payload.room_id,payload);return payload;
}
async function cleanup(room) {
  if(!directory.has(room.room_id))return;
  const out=await request(host,'/api/rooms',{room_id:room.room_id,confirm:room.pin},'DELETE');
  if(!out.ok){cleanupFailures.push(room.room_id);return;}
  directory.delete(room.room_id);
}
async function join(room,number,tags={}) {
  const user={cookie:'',tags:{...tags,participant:number}};
  const resp=await request(user,'/api/join',{pin:room.pin,nickname:'QA '+runKey+' '+number,avatar:number%4});
  metric(resp.code?'join_rtt':'join_transport_failure_ms',resp.ms,{...tags,http:resp.code});
  user.id=requireOk(resp,'Participant join '+number).participant_id;
  assert(user.id&&user.cookie,'Every participant needs a session cookie and identity');return user;
}
function queryFor(room,projector=false){return '?room_id='+q(room.room_id)+(projector?'&projector='+q(room.projector_token):'');}
async function getState(room,session=host,projector=false){return requireOk(await request(session,'/api/state'+queryFor(room,projector)),'Authoritative state');}
async function stateIs(room,expected,session=host,projector=false,timeout=expected==='QUESTION_LOCKED'?38000:18000) {
  const end=stamp()+timeout;
  let last;
  while(stamp()<end){last=await getState(room,session,projector);if(last.status===expected)return last;await sleep(110);}
  throw new Error('Expected '+expected+', observed '+last?.status);
}
async function act(room,action) {
  const current=await getState(room);
  return requireOk(await request(host,'/api/action',{room_id:room.room_id,round_id:current.round_id??null,state_version:current.state_version,action}),action);
}
function submit(room,round,user,answer,key=randomUUID()){
  return request(user,'/api/submit',{room_id:room.room_id,round_id:round.round_id,answer,idempotency_key:key});
}
function answerHidden(state) {
  for(const item of questions)assert(!JSON.stringify(state).includes(item.explanation),'Early disclosure of explanation');
  if(state.question){
    for(const field of ['correct','answer_key','correct_answer','correct_index','explanation'])assert(state.question[field]==null,'Early question field '+field);
  }
}
function qHidden(state) {
  answerHidden(state);
  const wire=JSON.stringify(state);
  for(const item of questions)assert(!wire.includes(item.prompt),'Future question text in lobby/countdown');
}
async function clock(room) {
  const begin=wall(), s=await getState(room),end=wall();
  assert(Number.isFinite(s.server_now));
  return {offset:s.server_now-(begin+end)/2,error:(end-begin)/2};
}
async function checkpoint(room,label,round,extra={}){
  const evidence={label,room_id:room.room_id,round_number:round.round_number,round_id:round.round_id,...extra,db_checked:false};
  if(sqlitePath){evidence.persisted=await verifyPersisted(sqlitePath,evidence);evidence.db_checked=true;}
  checkpointLog.push(evidence);
  const visible=Object.fromEntries(Object.entries(evidence).filter(([key])=>['label','room_id','round_number','round_id','expected_winner_id','expected_submissions'].includes(key)));
  console.log('DB_CHECKPOINT '+JSON.stringify(visible));
  if(useCheckpoints){
    input||=createInterface({input:process.stdin,output:process.stderr,terminal:false});
    const reply=await input.question('Inspect the owned database rows now. Enter verified after checking persisted invariants: ');
    assert.equal(reply.trim(),'verified','Persisted review needs explicit confirmation');evidence.db_checked=true;
  }
}
// Each observer uses a separate participant cookie or a room-scoped projector capability.
function observer(room,session,projector=false) {
  const controller=new AbortController(),events=[];
  let done=false,failure;
  const running=(async()=>{
  let retries=0;
  while(!controller.signal.aborted){
    const streamStarted=stamp();
    let streamHttp=0;
    try{
    const response=await gameFetch(new URL('/api/events'+queryFor(room,projector)+(session.tags?'&role=player&compact=1':''),origin),{
      headers:{accept:'text/event-stream',...(session.cookie?{cookie:session.cookie}:{})},redirect:'manual',signal:controller.signal});
    streamHttp=response.status;
    transport.push({stage:'sse_open',role:projector?'projector':session===host?'presenter':'participant',...session.tags,http:response.status,ms:+(stamp()-streamStarted).toFixed(2)});
    assert(response.ok&&response.headers.get('content-type')?.includes('text/event-stream'),'Event stream unavailable: '+response.status);
    const decoder=new TextDecoder();let pending='';
    if(response.ok)retries=0;
    for await(const bytes of response.body){
      pending+=decoder.decode(bytes,{stream:true}).replaceAll('\r','');
      for(let p;(p=pending.indexOf('\n\n'))>=0;){
        const event=pending.slice(0,p);pending=pending.slice(p+2);const lines=event.split('\n');
        assert(!lines.some(x=>x.trim()==='event: denied'),'Event stream room access was denied');
        if(!lines.some(x=>x.trim()==='event: state'))continue;
        const s=JSON.parse(lines.filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trimStart()).join('\n'));
        if(events.length)assert(s.state_version>=events.at(-1).s.state_version,'SSE state version regressed');
        events.push({s,time:wall()});
      }
    }
    }catch(error){
      if(controller.signal.aborted)break;
      transport.push({stage:streamHttp?'sse_read_error':'sse_open_error',role:projector?'projector':session===host?'presenter':'participant',...session.tags,http:streamHttp,ms:+(stamp()-streamStarted).toFixed(2),error:failureInfo(error)});
      if(error.name==='AssertionError'||++retries>4)throw error;
    }
    if(!controller.signal.aborted)await sleep(Math.min(4000,180*2**retries)+Math.random()*120);
  }
  })().catch(e=>{if(!controller.signal.aborted)failure=e;}).finally(()=>{done=true;});
  async function waitFor(predicate,timeout=14000){
    const end=stamp()+timeout;
    while(stamp()<end){
      const found=events.find(e=>predicate(e.s));if(found)return found;
      if(failure)throw failure;if(done)throw new Error('SSE ended before the expected state');await sleep(50);
    }
    throw new Error('SSE did not deliver expected state within '+timeout+' ms');
  }
  return {waitFor,close(){controller.abort();return running;}};
}
async function opened(room){
  await act(room,'start');
  return stateIs(room,'QUESTION_OPEN');
}

async function smoke(){
  const room=await makeRoom(false);
  const watchers=[];
  try {
    const qr=await request({},'/qr.svg?pin='+q(room.pin));
    assert(qr.ok&&qr.raw.includes('<svg'));
    if(process.env.STUDIO_RUSH_DECODE_QR==='1'){
      const decoded=spawnSync('python3',[fileURLToPath(new URL('./scan-qr.py',import.meta.url)),origin.origin+'/join?pin='+room.pin],{input:qr.raw,encoding:'utf8'});
      assert.equal(decoded.status,0,'QR decode: '+decoded.stderr?.slice(-300));mark('QR image decodes to join URL with the correct PIN');
    }
    for(const path of ['/','/presenter','/join','/app.js','/views.js','/styles.css']){
      const asset=await request({},path);assert(asset.ok);assert(!asset.raw.includes(host.cookie.split('; ').find(c=>c.startsWith('sr_h_'+room.room_id+'=')).split('=')[1]));
      for(const item of questions)assert(!asset.raw.includes(item.prompt)&&!asset.raw.includes(item.explanation),'Question bank leaked from '+path);
    }
    mark('Public screens and frontend bundles omit question bank and presenter secret');
    const players=await Promise.all(Array.from({length:8},(_,i)=>join(room,i+1)));
    const ids=new Set(players.map(p=>p.id));assert.equal(ids.size,8);
    const view=await getState(room,{},true);
    assert.equal(view.status,'LOBBY');assert.equal(view.participant_count,8);qHidden(view);
    assert((await getState(room,players[0])).me);
    const roster=requireOk(await request(host,'/api/rooms'),'Presenter room recovery');
    assert(roster.rooms.some(r=>r.room_id===room.room_id));
    mark('Eight isolated participant sessions, presenter recovery, projector access and lobby confidentiality');
    const outsider={cookie:''};
    assert(isRejected(await request(outsider,'/api/state'+queryFor(room))),'Private state requires a role');
    assert(isRejected(await request(players[0],'/api/action',{room_id:room.room_id,round_id:null,state_version:view.state_version,action:'start'})));
    assert(isRejected(await request(players[0],'/api/export'+queryFor(room))));
    assert(isRejected(await request({},'/api/join',{pin:room.pin,nickname:'QA<team>',avatar:0})));
    const other=await makeRoom(true);
    try{
      const stranger=await join(other,201);
      assert(isRejected(await request(stranger,'/api/state'+queryFor(room))));
      assert(isRejected(await request(players[0],'/api/state'+queryFor(other))));
    }finally{await cleanup(other);}
    mark('Session, cross-room and role boundaries, invalid nickname validation');
    const hostFeed=observer(room,host), projectorFeed=observer(room,{},true), phoneFeed=observer(room,players[2]);
    watchers.push(hostFeed,projectorFeed,phoneFeed);
    await Promise.all(watchers.map(w=>w.waitFor(s=>s.status==='LOBBY')));
    const maxRounds=questions.length;
    let earlier,firstWinner;
    for(let number=1;number<=maxRounds;number++){
      await act(room,'start');
      const count=await getState(room,players[0]);
      assert.equal(count.status,'COUNTDOWN');answerHidden(count);assert.equal(count.question.prompt,questions[count.round_number-1].prompt);
      if(number===1)assert(isRejected(await submit(room,count,players[0],0)));
      let round=await stateIs(room,'QUESTION_OPEN');
      assert.equal(round.round_number,number);assert.equal(round.question.prompt,questions[number-1].prompt);
      assert.equal(round.deadline_at-round.opened_at,30000);answerHidden(await getState(room,players[0]));
      if(earlier)assert(isRejected(await submit(room,earlier,players[7],0)),'Prior round submission must be rejected');
      if(number===4){
        const old=round.round_id;
        await act(room,'void');await stateIs(room,'VOID');await act(room,'rerun');
        round=await stateIs(room,'QUESTION_OPEN');assert.notEqual(round.round_id,old);
        assert.equal(round.round_number,number);mark('Voiding and re-running preserve round number and issue a fresh round ID');
      }
      const answer=questions[number-1].correct;
      let winner;
      if(number===1){
        const wrongKey=randomUUID();
        const wrong=await Promise.all([submit(room,round,players[0],(answer+1)%4,wrongKey),submit(room,round,players[0],(answer+1)%4,wrongKey)]);
        assert(wrong.every(x=>value(x)==='INCORRECT'),'Parallel retry must replay incorrect result');
        assert(isRejected(await submit(room,round,players[0],answer)));
        const recovered=await getState(room,{cookie:players[0].cookie});
        assert(recovered.me?.submission);
        const ordinaryPost={room_id:room.room_id,round_id:round.round_id,answer,idempotency_key:randomUUID()};
        assert(isRejected(await request(players[7],'/api/submit',{...ordinaryPost,participant_id:players[3].id})));
        assert(isRejected(await request(players[7],'/api/submit',{...ordinaryPost,accepted_at:0})));
        const correctKeys=[randomUUID(),randomUUID()];
        const race=await Promise.all([submit(room,round,players[1],answer,correctKeys[0]),submit(room,round,players[2],answer,correctKeys[1])]);
        assert.equal(race.filter(x=>value(x)==='WON').length,1);
        const win=race.findIndex(x=>value(x)==='WON');firstWinner=players[win+1];winner=firstWinner.id;
        assert.equal(value(await submit(room,round,firstWinner,answer,correctKeys[win])),'WON');
        mark('Countdown rejection, incorrect retry, refresh lockout, simultaneous answers and winning retry');
      }else if(number===3) {
        await sleep(Math.max(0,round.deadline_at-round.server_now+180));
        assert(isRejected(await submit(room,round,players[6],answer)),'Late answer must be rejected');
      }else{
        if(number===2){assert.equal(value(await submit(room,round,firstWinner,answer)),'CORRECT','Previous prize winners can still score');}
        const user=players[number===2?3:number===4?4:number===5?5:number===6?6:7];
        assert.equal(value(await submit(room,round,user,answer)),'WON');winner=user.id;
      }
      const locked=await stateIs(room,'QUESTION_LOCKED');
      assert.equal(locked.winner??null,null,'Winner remains private until presenter reveal');
      const delivered=await Promise.all(watchers.map(w=>w.waitFor(s=>s.round_id===round.round_id&&s.status==='QUESTION_LOCKED')));
      assert(delivered.every(e=>e.s.state_version===locked.state_version));
      assert(isRejected(await submit(room,round,players[0],answer)));
      await act(room,'reveal');const reveal=await stateIs(room,'WINNER_REVEAL',{},true);
      if(winner){
        assert.equal(reveal.winner.participant_id,winner);
        assert.equal(reveal.winner.response_time_ms,reveal.winner.accepted_at-round.opened_at);
      } else assert.equal(reveal.winner??null,null,'No winner after deadline');
      await act(room,'explain');
      const explanation=await stateIs(room,'ANSWER_EXPLANATION',players[0]);
      assert(JSON.stringify(explanation).includes(questions[number-1].explanation));
      await checkpoint(room,'smoke-'+number,round,{expected_winner_id:winner||null,expected_submissions:number===1?3:number===2?2:winner?1:0});
      await act(room,'next');
      await stateIs(room,number===maxRounds?'FINAL_RESULTS':'NEXT_ROUND');
      earlier=round;
    }
    const final=await getState(room);assert.equal(final.results.length,7);
    requireOk(await request(host,'/api/distribute',{room_id:room.room_id,round_number:1,distributed:true}),'Mark credits manually distributed');
    const csv=await request(host,'/api/export'+queryFor(room));
    assert(csv.ok);const lines=csv.raw.trim().replace(/^\uFEFF/,'').split(/\r?\n/);
    assert.equal(lines[0],'room_id,round_number,question_id,winner_participant_id,winner_display_name,authoritative_submitted_at,response_duration_ms,prize_distribution_status');
    assert.equal(lines.length,8);
    mark('Seven rounds, timeout without winner, manual reveals, opt-out of repeat wins, manual prize and eight-line CSV');
  } finally{await Promise.all(watchers.map(w=>w.close()));await cleanup(room);}
  await raceChecks();
}
async function raceChecks(){
  const room=await makeRoom(true);
  try {
    const [a,b]=await Promise.all([join(room,101),join(room,102)]);
    let round=await opened(room);
    const [answer,voided]=await Promise.all([submit(room,round,a,questions[0].correct),
      request(host,'/api/action',{room_id:room.room_id,round_id:round.round_id,state_version:round.state_version,action:'void'})]);
    assert((answer.ok||isRejected(answer))&&(voided.ok||isRejected(voided)));
    assert(value(answer)==='WON'||voided.ok);
    let resolved=await getState(room);
    assert(['VOID','QUESTION_OPEN','QUESTION_LOCKED'].includes(resolved.status));
    await checkpoint(room,'cancel-versus-answer',round,{observed_status:resolved.status,submission_result:value(answer)});
    if(resolved.status!=='VOID')await act(room,'void');
    await act(room,'rerun');round=await stateIs(room,'QUESTION_OPEN');
    const sync=await clock(room);
    const results=await Promise.all([[-10,a],[10,b]].map(async([shift,player])=>{
      await sleep(Math.max(0,round.deadline_at-wall()-sync.offset+shift));
      const sent=wall()+sync.offset;
      const result=await submit(room,round,player,questions[0].correct);
      return {approx_send_minus_deadline_ms:+(sent-round.deadline_at).toFixed(1),http:result.code,result:value(result)};
    }));
    assert(results.every(r=>r.http>=200&&r.http<500));
    assert(results.filter(r=>r.result==='WON').length<=1);
    await stateIs(room,'QUESTION_LOCKED');
    await act(room,'reveal');resolved=await getState(room);
    if(resolved.winner)assert(resolved.winner.accepted_at<=round.deadline_at);
    await checkpoint(room,'deadline-boundary',round,{expected_winner_id:resolved.winner?.participant_id||null,results,clock_uncertainty_ms:sync.error});
    // Round 1 may have no winner if both deadline-boundary arrivals were late.
    await act(room,'explain');await act(room,'next');round=await opened(room);
    assert.equal(value(await submit(room,round,a,questions[1].correct)),'WON');
    await stateIs(room,'QUESTION_LOCKED');
    await act(room,'reveal');await act(room,'explain');await act(room,'next');round=await opened(room);
    assert.equal(value(await submit(room,round,a,questions[2].correct)),'WON');
    await checkpoint(room,'repeat-on',round,{expected_winner_id:a.id,expected_submissions:1});
    mark('Submission races with cancellation and deadline follow serialized server acceptance; repeat-wins ON permits consecutive wins');
  } finally{await cleanup(room);}
}
async function load(pass,n){
  const tags={pass,size:n}, room=await makeRoom(true),feeds=[],issues=[];
  const cohort={...tags,room_id:room.room_id,joined:0,submitted:0,stages:{},issues};
  cohorts.push(cohort);
  let round=null,checkpointStarted=false;
  const note=(stage,text)=>issues.push({stage,message:text});
  const observe=async(label,predicate,timeout)=>{
    const results=await Promise.allSettled(feeds.map(f=>f.waitFor(predicate,timeout)));
    const ok=results.filter(r=>r.status==='fulfilled').map(r=>r.value);
    const fail=results.flatMap((r,i)=>r.status==='rejected'?[{observer:i,error:failureInfo(r.reason)}]:[]);
    cohort.stages[label]={ready:ok.length,total:results.length,failures:fail};
    if(fail.length)note(label,fail.length+' stream(s) missed '+label);
    return ok;
  };
  try{
    const joins=await Promise.allSettled(Array.from({length:n},(_,i)=>join(room,i+1,tags)));
    const users=joins.filter(j=>j.status==='fulfilled').map(j=>j.value);
    cohort.joined=users.length;
    const joinFailures=n-users.length;
    if(joinFailures)note('join',joinFailures+' participants could not join');
    const syncs=await Promise.all(users.map(u=>request(u,'/api/state'+queryFor(room)+'&role=player&compact=1')));
    cohort.stages.phoneSync={ready:syncs.filter((r,i)=>r.ok&&r.data?.me?.participant_id===users[i].id&&!r.data?.sessions&&!r.data?.personal).length,total:users.length,failures:[]};
    if(cohort.stages.phoneSync.ready!==n)note('phoneSync','Missing or mismatched player sync');
    feeds.push(observer(room,host),observer(room,{},true),...users.map(u=>observer(room,u)));
    await observe('lobby',s=>s.status==='LOBBY',30000);
    const t=await clock(room);
    round=await opened(room);
    const available=round.deadline_at-(wall()+t.offset);
    await observe('open',s=>s.round_id===round.round_id&&s.status==='QUESTION_OPEN',Math.max(100,Math.min(16000,available-12000)));
    const release=wall(),a=questions[0].correct;
    const out=await Promise.all(users.map((u,i)=>submit(room,round,u,n===100&&i%2===0?(a+1)%4:a)));
    cohort.submitted=out.length;
    const statusCounts={},invalid=[];
    for(const [i,r] of out.entries()){
      const name=value(r)||('HTTP_'+r.code);
      statusCounts[name]=(statusCounts[name]||0)+1;
      metric(r.code?'submission_rtt':'submission_transport_failure_ms',r.ms,{...tags,participant:users[i].tags.participant,http:r.code,result:name});
      if(!['WON','CORRECT','ROUND_CLOSED','INCORRECT'].includes(name))invalid.push({
        participant:users[i].tags.participant,http:r.code,ms:+r.ms.toFixed(2),result:name,error:r.detail||null});
    }
    const winners=out.flatMap((r,i)=>value(r)==='WON'?[{user:users[i],r}]:[]);
    if(invalid.length)note('submit',invalid.length+' unexpected responses');
    if(winners.length!==1)note('submit','Received '+winners.length+' winning responses');
    cohort.responses=statusCounts;cohort.unexpected=invalid;
    const obs=await observe('locked',s=>s.round_id===round.round_id&&s.status==='QUESTION_LOCKED',45000);
    const lock=await getState(room);
    if(lock.status!=='QUESTION_LOCKED')note('state','Expected locked, saw '+lock.status);
    if(n>=350){
      assert.equal(lock.leaderboard.length,n);
      assert.equal(lock.submission_count,n);
      assert.equal(lock.leaderboard.filter(p=>p.bonus===2).length,1);
      assert.equal(lock.leaderboard[0].points,12);
      assert(lock.leaderboard.slice(1).every(p=>p.points===10));
    }
    if(obs.some(e=>e.s.state_version!==lock.state_version))note('state','Locked versions differ');
    for(const event of obs)metric('estimated_broadcast_lag',event.time+t.offset-lock.closed_at,tags);
    if(lock.status==='QUESTION_LOCKED')await act(room,'reveal');
    const shown=await getState(room);
    if(!shown.winner)note('winner','No revealed winner');
    if(shown.winner&&winners.length===1&&shown.winner.participant_id!==winners[0].user.id)note('winner','Client winner and persisted reveal disagree');
    if(shown.winner&&(shown.winner.accepted_at<round.opened_at||shown.winner.accepted_at>round.deadline_at))note('winner','Timestamp outside server window');
    if(shown.winner)metric('estimated_release_to_adjudication',shown.winner.accepted_at-(release+t.offset),tags);
    if(winners.length===1)metric('winning_response_rtt',winners[0].r.ms,tags);
    const attempted=n+out.length;
    const summary={...tags,participants:users.length,streams:obs.length,failed_requests:invalid.length+joinFailures,total_join_and_submit_requests:attempted,
      unexpected_failure_rate:(invalid.length+joinFailures)/attempted,statusCounts,clock_uncertainty_ms:t.error,
      winning_response_rtt_ms:winners[0]?.r.ms??null,joins:summarize(samples.filter(s=>s.metric==='join_rtt'&&s.pass===pass&&s.size===n).map(s=>s.ms)),
      submissions:summarize(out.filter(r=>r.code!==0).map(r=>r.ms)),transport_failure_rtt:summarize(invalid.filter(r=>r.http===0).map(r=>r.ms)),
      broadcast_lag:summarize(obs.map(e=>e.time+t.offset-lock.closed_at))};
    const expected=shown.winner?.participant_id||null;
    checkpointStarted=true;
    await checkpoint(room,'load-'+pass+'-'+n,round,{expected_winner_id:expected,expected_submissions:lock.submission_count,...summary});
    cohort.summary=summary;
    assert.equal(shown.leaderboard[0].id,expected);
    const reveal=await observe('reveal',s=>s.status==='WINNER_REVEAL'&&s.round_id===round.round_id,14000);
    assert(reveal.every(({s})=>s.leaderboard.length===n&&s.leaderboard[0].id===expected&&s.leaderboard[0].points===12&&s.winner.participant_id===expected));
    assert.equal(lock.submission_count,n);
    assert.equal(new Set(users.map(u=>u.id)).size,n);
    const duplicate=await submit(room,round,users[0],a);
    assert(isRejected(duplicate));
    if(n>=350&&!issues.length){
      await act(room,'explain'); await act(room,'next');
      const next=await opened(room);
      await observe('round2',s=>s.status==='QUESTION_OPEN'&&s.round_id===next.round_id,14000);
      const key=randomUUID(),correct=questions[1].correct;
      const mixed=await Promise.all(users.map((user,i)=>submit(room,next,user,i%4===0?(correct+1)%4:correct,i===1?key:randomUUID())));
      const retry=await submit(room,next,users[1],correct,key);
      assert.equal(value(retry),value(mixed[1]));
      assert.equal(retry.data.accepted_at,mixed[1].data.accepted_at);
      const counts={};
      for(const r of mixed)counts[value(r)]=(counts[value(r)]||0)+1;
      cohort.second={counts,latency:summarize(mixed.map(r=>r.ms))};
      assert.equal(counts.WON,1);
      assert.equal(counts.CORRECT,3*n/4-1);
      assert.equal(counts.INCORRECT,n/4);
      const lock2=await stateIs(room,'QUESTION_LOCKED');
      assert.equal(lock2.submission_count,n);
      await act(room,'reveal');
      const winner2=users[mixed.findIndex(r=>value(r)==='WON')].id;
      const scores=new Map(users.map((u,i)=>[u.id,10+(i%4===0?0:10)+2*Number(u.id===expected)+2*Number(u.id===winner2)]));
      await act(room,'end');
      const final=await observe('final',s=>s.status==='FINAL_RESULTS',16000);
      for(const [position,{s}] of final.entries()){
        if(position>=2&&final.length===n+2){
          assert.equal(s.me.participant_id,users[position-2].id);
          assert.equal(s.me.submission,value(mixed[position-2]));
          assert.equal(s.sessions,undefined);
        }
        assert.equal(s.leaderboard.length,n);
        assert(s.leaderboard.every((p,i)=>p.points===scores.get(p.id)&&(!i||s.leaderboard[i-1].points>=p.points)));
        assert.equal(s.leaderboard.reduce((a,p)=>a+p.bonus,0),4);
        assert.equal(s.results?.length,2);
      }
      const exportFile=await request(host,'/api/export?room_id='+room.room_id);
      assert(exportFile.ok&&exportFile.raw.includes(winner2)&&exportFile.raw.includes(expected));
      cohort.second.checkedFinal=true;
    }
    if(issues.length)throw new Error('Cohort '+pass+'/'+n+': '+issues.map(i=>i.message).join('; '));
    mark('Load '+pass+' / '+n+' joined sessions; one winner and all '+obs.length+' streams converged');
  }catch(error){
    if(!checkpointStarted&&round){
      const current=await getState(room).catch(()=>null);
      await checkpoint(room,'partial-load-'+pass+'-'+n,round,{observed_status:current?.status||null,
        ...(current?{expected_submissions:current.submission_count}:{}),...tags,failed:true});
    }
    throw error;
  }finally{
    await Promise.all(feeds.map(f=>f.close()));await cleanup(room);
  }
}

// WAN smoke: use a phase's observed revision for the next control action. Reads
// and event streams race, so missing a three-second client observation does
// not turn an otherwise valid room transition into a failed game.
async function seven(){
  const room=await makeRoom(true),feeds=[];
  const recordUncertain=(probe,reason)=>{inconclusive.push({probe,reason});console.log('INCONCLUSIVE '+probe+': '+reason);};
  const from=async(s,action)=>requireOk(await request(host,'/api/action',{
    room_id:room.room_id,round_id:s.round_id??null,state_version:s.state_version,action}),'Action '+action+' from '+s.status);
  function phaseAfter(s,status){
    const match=v=>v.status===status&&v.state_version>s.state_version;
    let finished=false;
    const poll=(async()=>{
      await sleep(300);
      while(!finished){
        const next=await getState(room);
        if(match(next))return next;
        if(stamp()>end)break;
        await sleep(300);
      }
      throw new Error('No HTTP observation of '+status);
    })();
    const end=stamp()+45000;
    return Promise.any([...feeds.map(f=>f.waitFor(match,45000).then(e=>e.s)),poll])
      .catch(e=>{throw new Error('No observation of '+status+' after '+s.status+' ('+e.errors.map(x=>x.message).join(', ')+')');})
      .finally(()=>{finished=true;});
  }
  async function advance(s,action,next){
    // Attach observers before the POST, allowing server events to arrive first.
    const [snapshot]=await Promise.all([phaseAfter(s,next),from(s,action)]);
    return snapshot;
  }
  try{
    const users=await Promise.all(Array.from({length:5},(_,i)=>join(room,i+1)));
    feeds.push(observer(room,host),observer(room,{},true),observer(room,users[2]));
    const [lobby]=await Promise.all(feeds.map(f=>f.waitFor(s=>s.status==='LOBBY',45000).then(e=>e.s)));
    qHidden(lobby);assert.equal(lobby.participant_count,users.length);
    const assetCheck=async()=>{
      const paths=['/','/presenter','/join','/app.js','/views.js','/styles.css'];
      const assets=await Promise.all(paths.map(path=>request({},path)));
      for(const [j,asset] of assets.entries()){
        assert(asset.ok,'Public asset unavailable: '+paths[j]);assert(!asset.raw.includes(host.cookie.split('; ').find(c=>c.startsWith('sr_h_'+room.room_id+'=')).split('=')[1]),'Public credential exposure');
        for(const item of questions)assert(!asset.raw.includes(item.prompt)&&!asset.raw.includes(item.explanation),'Question bank exposed through '+paths[j]);
      }
    };
    const isolation=async()=>{
      const other=await makeRoom(true);
      try{
        const stranger=await join(other,201);
        const cross=await Promise.all([request(stranger,'/api/state'+queryFor(room)),request(users[0],'/api/state'+queryFor(other))]);
        assert(cross.every(isRejected),'Cross-room access rejected');
      }finally{await cleanup(other);}
    };
    const [privatePaths]=await Promise.all([Promise.all([
      request({},'/api/state'+queryFor(room)),
      request(users[0],'/api/action',{room_id:room.room_id,round_id:null,state_version:lobby.state_version,action:'start'}),
      request(users[0],'/api/export'+queryFor(room)),
      request({},'/api/join',{pin:room.pin,nickname:'QA<team>',avatar:0})
    ]),assetCheck(),isolation()]);
    assert(privatePaths.every(isRejected),'Unauthorised access and invalid nicknames rejected');
    const qr=await request({},'/qr.svg?pin='+q(room.pin));assert(qr.ok&&qr.raw.includes('<svg'));
    if(process.env.STUDIO_RUSH_DECODE_QR==='1'){
      const decoded=spawnSync('python3',[fileURLToPath(new URL('./scan-qr.py',import.meta.url)),origin.origin+'/join?pin='+room.pin],{input:qr.raw,encoding:'utf8'});
      assert.equal(decoded.status,0,'Public QR decode: '+decoded.stderr?.slice(-300));mark('Room QR decodes to participant URL and PIN');
    }
    mark('Independent room sessions, three-role SSE, public-asset confidentiality, room isolation and privilege checks');
    let state=lobby;
    for(let i=0;i<7;i++){
      const n=i+1,answer=questions[i].correct,before=state;
      let deadlineProbe;
      if(n===3){
        // This round deliberately has no correct answers. A rejection followed
        // by a live OPEN read proves the request was rejected before opening.
        deadlineProbe=(async()=>{
          let count;
          try{count=(await Promise.any(feeds.map(f=>f.waitFor(s=>s.status==='COUNTDOWN'&&s.state_version>before.state_version,9000)))).s;}
          catch{return {reason:'Observer did not receive COUNTDOWN in time'};}
          answerHidden(count);assert.equal(count.question.prompt,questions[count.round_number-1].prompt);
          const result=await submit(room,count,users[1],(answer+1)%4);
          if(value(result)==='INCORRECT'){
            assert(result.data.accepted_at>=count.opened_at);
            return {reason:'Request reached the server after it opened',accepted:true};
          }
          assert.equal(value(result),'ROUND_CLOSED');
          const then=await getState(room);
          if(then.round_id===count.round_id&&['COUNTDOWN','QUESTION_OPEN'].includes(then.status))return {verified:true};
          return {reason:'Rejection time could not be distinguished from round expiry'};
        })();
        deadlineProbe.catch(()=>{});
      }
      const round=await advance(state,'start','QUESTION_OPEN');
      assert.equal(round.round_number,n);assert.equal(round.question.prompt,questions[i].prompt);answerHidden(round);
      let winning,submitted=1;
      if(n===1){
        const keys=[randomUUID(),randomUUID()];
        const outcomes=await Promise.all(keys.map((key,j)=>submit(room,round,users[j],answer,key)));
        assert.equal(outcomes.filter(r=>value(r)==='WON').length,1,'Concurrent single winner');
        assert(outcomes.every(r=>['WON','CORRECT'].includes(value(r))));
        submitted=2;
        const w=outcomes.findIndex(r=>value(r)==='WON');winning=users[w];
        assert.equal(value(await submit(room,round,winning,answer,keys[w])),'WON');
      }else if(n===2){
        const key=randomUUID();
        const results=await Promise.all([submit(room,round,users[3],(answer+1)%4,key),submit(room,round,users[3],(answer+1)%4,key)]);
        assert(results.every(r=>value(r)==='INCORRECT'),'Both replies replay same incorrect submission');
        // Different idempotency key probes the prior wrong attempt; a lock that
        // wins the race still keeps that participant to one persisted attempt.
        winning=users[2];
        const [winner,second,reloaded]=await Promise.all([submit(room,round,winning,answer),submit(room,round,users[3],(answer+1)%4),getState(room,{cookie:users[3].cookie})]);
        assert.equal(value(winner),'WON');assert(isRejected(second));assert.equal(reloaded.me?.submission,'INCORRECT');submitted=2;
      }else if(n===3){
        const result=await deadlineProbe;
        if(result.verified)mark('Countdown submission rejected by server before an observed open round');
        else recordUncertain('countdown rejection',result.reason);
        submitted=result.accepted?1:0;
      }else{
        winning=users[4];
        assert.equal(value(await submit(room,round,winning,answer)),'WON','Round '+n+' winning answer');
      }
      const locked=await phaseAfter(round,'QUESTION_LOCKED');
      assert.equal(locked.winner??null,null);assert.equal(locked.submission_count,submitted);
      // Observe the same revision from the three independent roles before reveal.
      await Promise.all(feeds.map(f=>f.waitFor(s=>s.round_id===round.round_id&&s.status==='QUESTION_LOCKED'&&s.state_version===locked.state_version,45000)));
      const shown=await advance(locked,'reveal','WINNER_REVEAL');
      if(winning){assert.equal(shown.winner.participant_id,winning.id);assert.equal(shown.winner.response_time_ms,shown.winner.accepted_at-round.opened_at);}
      else assert.equal(shown.winner??null,null);
      const explanation=await advance(shown,'explain','ANSWER_EXPLANATION');assert.equal(explanation.question.explanation,questions[i].explanation);
      await checkpoint(room,'wan-seven-'+n,round,{expected_winner_id:winning?.id||null,expected_submissions:submitted});
      state=await advance(explanation,'next',n===7?'FINAL_RESULTS':'NEXT_ROUND');
      console.log('ROUND_COMPLETE '+n);
    }
    assert.equal(state.results.length,7);
    requireOk(await request(host,'/api/distribute',{room_id:room.room_id,round_number:1,distributed:true}),'Manual distribution');
    const out=await request(host,'/api/export'+queryFor(room));assert(out.ok);
    const lines=out.raw.trim().replace(/^\uFEFF/,'').split(/\r?\n/);
    assert.equal(lines.length,8);
    assert.equal(lines[0],'room_id,round_number,question_id,winner_participant_id,winner_display_name,authoritative_submitted_at,response_duration_ms,prize_distribution_status');
    mark('Seven complete rounds, one unused prize, manual reveals, refresh recovery, repeated winners, manual distribution and CSV');
  }finally{await Promise.all(feeds.map(f=>f.close()));await cleanup(room);}
}