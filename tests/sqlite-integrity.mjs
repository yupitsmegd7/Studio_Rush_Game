// Run after the Worker build: node tests/sqlite-integrity.mjs
// This suite owns its temporary DB and independently reopens it after service restarts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { startTestServer } from './sqlite-server.mjs';
import { verifyPersisted } from './verify-db.mjs';

const bank = JSON.parse(await readFile(new URL('../worker/questions.json', import.meta.url)));
const dir = await mkdtemp(join(tmpdir(),'studio-rush-integrity-'));
const dbPath = join(dir, 'state.sqlite'), organiserToken = randomUUID();
const sqlNow = "CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)";
let server;
const host = {}, primary = {}, other = {};
let room;

async function call(who, path, body, method) {
  const res = await fetch(server.origin+path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: {
      ...(body ? { 'content-type':'application/json', origin:server.origin } : {}),
      ...(who.cookie ? { cookie:who.cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const cookie=res.headers.getSetCookie()[0];
  if(cookie) who.cookie=cookie.split(';')[0];
  const data=res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return {status:res.status, data};
}
function checked(r) { assert(r.status>=200&&r.status<300,JSON.stringify(r)); return r.data; }
const qs = () => '?room_id='+room.room_id;
const state = async (who=host) => checked(await call(who,'/api/state'+qs()));
async function action(type) {
  const s=await state();
  return checked(await call(host,'/api/action',{room_id:room.room_id,round_id:s.round_id,state_version:s.state_version,action:type}));
}
async function submit(who,s,answer,key=randomUUID()) {
  return call(who,'/api/submit',{room_id:room.room_id,round_id:s.round_id,answer,idempotency_key:key});
}
async function waitOpen() {
  let s=await state();
  for(let i=0;s.status==='COUNTDOWN'&&i<15;i++) {
    await delay(Math.max(5,s.opened_at-s.server_now+3)); s=await state();
  }
  assert.equal(s.status,'QUESTION_OPEN'); return s;
}
function query(sql,...params) {
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try{return db.prepare(sql).all(...params);}finally{db.close();}
}

try {
  server=await startTestServer({dbPath,organiserToken});
  host.cookie='fixture_session='+organiserToken;
  room=checked(await call(host,'/api/rooms',{allow_repeat:true}));
  const first=checked(await call(primary,'/api/join',{pin:room.pin,nickname:'Aarav',avatar:1}));
  checked(await call(other,'/api/join',{pin:room.pin,nickname:'Mira',avatar:2}));
  assert.equal(query('SELECT count(*) AS n FROM participants')[0].n,2);
  const again=checked(await call(primary,'/api/join',{pin:room.pin,nickname:'Aarav',avatar:1}));
  assert.equal(again.participant_id,first.participant_id);
  await action('start'); const countdown=await state();
  assert.equal(countdown.status,'COUNTDOWN');
  assert.equal((await submit(primary,countdown,bank[0].correct)).data.error,'ROUND_CLOSED');
  const s=await waitOpen(), key=randomUUID();
  assert.equal(s.deadline_at-s.opened_at,30000);
  const win=checked(await submit(primary,s,bank[0].correct,key));
  assert.equal(win.result,'WON');
  await verifyPersisted(dbPath,{room_id:room.room_id,round_id:s.round_id,round_number:1,expected_submissions:1,expected_winner_id:first.participant_id});
  await server.stop(); server=null;
  server=await startTestServer({dbPath,organiserToken});
  assert.equal((await state()).status,'QUESTION_OPEN');
  assert.equal((await state(primary)).me.submission,'WON');
  assert.deepEqual(checked(await submit(primary,s,bank[0].correct,key)),win);
  assert.equal(checked(await submit(other,s,bank[0].correct)).result,'CORRECT');
  assert.deepEqual((await state()).leaderboard.map(p=>[p.name,p.correct]),[['Aarav',1],['Mira',1]]);
  await delay(5);
  server.database.prepare('UPDATE rounds SET deadline_at='+sqlNow+'-1 WHERE id=?').run(s.round_id);
  console.log('PASS fresh HTTP server and SQLite connection recover room, two sessions and identical committed winner receipt');
  for(const a of ['reveal','explain','next','start'])await action(a);
  const round2=await waitOpen();
  assert.equal(checked(await submit(primary,round2,bank[1].correct)).result,'WON');
  await verifyPersisted(dbPath,{room_id:room.room_id,round_id:round2.round_id,round_number:2,expected_submissions:1,expected_winner_id:first.participant_id});
  await action('void');
  const h=query('SELECT previous_winner_id,previous_submission_id FROM void_history WHERE id=?',round2.round_id)[0];
  assert.equal(h.previous_winner_id,first.participant_id);assert(h.previous_submission_id);
  const voided=query('SELECT * FROM rounds WHERE id=?',round2.round_id)[0];
  assert.equal(voided.outcome,'VOID');assert.equal(voided.winner_id,null);assert.equal(voided.submission_count,0);
  await action('rerun'); const rerun=await state();
  assert.notEqual(rerun.round_id,round2.round_id);
  assert.equal(rerun.round_number,2);
  assert.equal((await state(primary)).me.submission,null);
  assert.equal((await submit(other,round2,bank[1].correct)).data.error,'ROUND_CLOSED');
  console.log('PASS repeat winner allowed, void retains audit record, rerun has fresh identity and attempts');

  // The view and the capture trigger observe the same SQLite clock tick in each UPDATE.
  // All fixture times are rolled back, so no fixture state leaks into the HTTP tests.
  const db=server.database;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TEMP TABLE bound_probe(observed TEXT, now_ms INTEGER, opens INTEGER, deadline INTEGER);');
    db.exec('CREATE TEMP TRIGGER capture_bound AFTER UPDATE OF opened_at ON main.rounds BEGIN INSERT INTO bound_probe SELECT status,'+sqlNow+',opened_at,deadline_at FROM live_rooms WHERE id=NEW.room_id; END;');
    const set=(opening,deadline)=>db.prepare('UPDATE rounds SET opened_at='+sqlNow+'+?,deadline_at='+sqlNow+'+? WHERE id=?').run(opening,deadline,rerun.round_id);
    set(1,30001); set(0,30000); set(-30000,0); set(-30001,-1);
    const samples=db.prepare('SELECT observed,now_ms-opens as from_open,now_ms-deadline as from_deadline FROM bound_probe').all();
    assert.deepEqual(samples.map(r=>[r.observed,r.from_open,r.from_deadline]),[
      ['COUNTDOWN',-1,-30001],['QUESTION_OPEN',0,-30000],['QUESTION_OPEN',30000,0],['QUESTION_LOCKED',30001,1]
    ]);
  } finally {db.exec('ROLLBACK');}
  console.log('PASS direct persisted view at opening minus 1 ms, exact opening, exact deadline and deadline plus 1 ms');
  // Age this disposable round in the persistence layer so the zero-client expiry path can be checked immediately.
  db.prepare('UPDATE rounds SET opened_at='+sqlNow+'-30002,deadline_at='+sqlNow+'-2 WHERE id=?').run(rerun.round_id);
  const late=await submit(other,rerun,bank[1].correct);
  assert.equal(late.data.error,'ROUND_CLOSED');
  const closed=await state();
  assert.equal(closed.status,'QUESTION_LOCKED');assert.equal(closed.winner,null);
  await action('reveal');
  const none=query('SELECT closed_at,deadline_at,winner_id,outcome FROM rounds WHERE id=?',rerun.round_id)[0];
  assert.equal(none.closed_at,none.deadline_at);assert.equal(none.winner_id,null);assert.equal(none.outcome,'NO_WINNER');
  console.log('PASS no-client expired round rejects later submit and records deadline plus NO_WINNER');
  await action('explain');await action('next');
  for(let number=3;number<=7;number++){
    await action('start');await action('void');await action('skip');
  }
  const final=await state();assert.equal(final.status,'FINAL_RESULTS');assert.equal(final.results.length,7);
  checked(await call(host,'/api/distribute',{room_id:room.room_id,round_number:1,distributed:true}));
  const csv=checked(await call(host,'/api/export'+qs()));
  assert.equal(csv.trim().split(/\r?\n/).length,8);
  assert(csv.includes('"'+first.participant_id+'"')&&csv.includes('"distributed"')&&csv.includes('"not_applicable"'));
  const expire=checked(await call(host,'/api/rooms',{allow_repeat:true}));
  db.prepare('UPDATE rooms SET expires_at='+sqlNow+'-1 WHERE id=?').run(expire.room_id);
  const trigger=checked(await call(host,'/api/rooms',{allow_repeat:true}));
  assert.equal(query('SELECT count(*) AS n FROM rooms WHERE id=?',expire.room_id)[0].n,0);
  for(const r of [room,trigger]) checked(await call(host,'/api/rooms',{room_id:r.room_id,confirm:r.pin},'DELETE'));
  for(const table of ['rooms','participants','rounds','submissions','receipts','void_history'])
    assert.equal(query('SELECT count(*) AS n FROM '+table)[0].n,0);
  console.log('PASS seven CSV records, manual distribution, expired-room cleanup and cascade deletion verified directly');
} finally {
  if(server)await server.stop();
  await rm(dir,{recursive:true,force:true});
}
