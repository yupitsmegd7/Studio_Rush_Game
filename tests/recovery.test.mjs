import assert from 'node:assert/strict';
import {test} from 'node:test';
import {recoveryGate} from '../server/recovery.js';
test('a suspended deployment fails closed, coalesces probes and recovers only after migration',async()=>{
  let probes=0,time=1,applied=0;
  const client={
    async execute(sql){
      if(sql.startsWith('SELECT name')){
        probes++;
        if(time===1)throw Object.assign(new Error('blocked'),{code:'BLOCKED'});
        return {rows:[{name:'already.sql'}]};
      }
      if(sql.includes('live_rooms'))assert.equal(applied,1);
    },
    async transaction(){
      return {
        execute:async()=>({rows:[]}),
        batch:async ops=>{assert.equal(ops[0],'pending');applied++;},
        commit:async()=>{},close:()=>{}
      };
    }
  };
  const gate=recoveryGate(client,[{name:'already.sql',sql:'existing'},{name:'new.sql',sql:'pending'}],()=>time);
  const run=()=>gate({},()=>new Response('OK'));
  const requests=await Promise.all(Array.from({length:400},run));
  assert(requests.every(r=>r.status===503));assert.equal((await run()).status,503);
  assert.equal(probes,1);assert.equal(applied,0);
  time+=16000;
  assert((await Promise.all(Array.from({length:400},run))).every(r=>r.status===200));
  assert.equal(probes,2);assert.equal(applied,1);
});
