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
