import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

test('400 PostgreSQL players, one speed bonus, isolated receipts, replay and void', {
  skip:!process.env.GITHUB_ACTIONS&&!existsSync('/usr/bin/pg_virtualenv')
},()=>{
  const run=spawnSync('pg_virtualenv',[process.execPath,'tests/postgres-rehearsal.mjs'],{
    encoding:'utf8',timeout:100000,maxBuffer:4*1024*1024
  });
  assert.equal(run.status,0,String(run.error||'')+' '+run.stderr?.slice(0,2500)+' '+run.stdout?.slice(0,800));
  assert.match(run.stdout,/PASS 400/);
  console.log('PASS 400 isolated PostgreSQL players, 800 submissions, one prize per player, speed bonus, retry, void and export');
});

test('Neon retries the same answer batch after memory pressure and never replays a host action', async()=>{
  const {neonDatabase}=await import('../server/neon.js');
  const payloads=[];
  const db=neonDatabase('test',{async query(_sql,[,op,body]){
    payloads.push(body);
    if(payloads.length===1||op==='action')throw new Error('plpgsql.so: failed to map segment from shared object');
    return [{result:JSON.parse(body).items.map(item=>({key:item.key}))}];
  }});
  const answers=Array.from({length:40},(_,key)=>({key}));
  const results=await Promise.all(answers.map(a=>db.batch('submit','test',a)));
  assert.deepEqual(results,answers);
  assert.equal(payloads.length,2);
  assert.equal(payloads[0],payloads[1]);
  await assert.rejects(db.call('action',{action:'start'}),/failed to map/);
  assert.equal(payloads.length,3);
});
