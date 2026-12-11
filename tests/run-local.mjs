// Launch a fresh disposable server for one complete integration workload.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestServer } from './sqlite-server.mjs';

const site=await startTestServer();
try{
  const child=spawn(process.execPath,[fileURLToPath(new URL('./live.mjs',import.meta.url)),...process.argv.slice(2)],{
    stdio:'inherit',env:{...process.env,STUDIO_RUSH_URL:site.origin,STUDIO_RUSH_PRESENTER_SESSION:'fixture_session='+site.tokens[0],STUDIO_RUSH_DB:site.dbPath},
  });
  process.exitCode=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve(code??1));});
  const counts=site.database.prepare('SELECT (SELECT count(*) FROM rooms) rooms,(SELECT count(*) FROM participants) participants,(SELECT count(*) FROM rounds) rounds,(SELECT count(*) FROM submissions) submissions,(SELECT count(*) FROM receipts) receipts,(SELECT count(*) FROM void_history) void_history').get();
  console.log('Cleanup counts:',JSON.stringify(counts));
  if(Object.values(counts).some(n=>n!==0))process.exitCode=1;
}finally{await site.stop();}
