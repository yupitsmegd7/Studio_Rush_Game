import { migrate } from './migrations.js';

// During a provider suspension, coalesce recovery probes and keep the API closed.
// No alternate room state is created. Concurrent deploys share the migration ledger.
export function recoveryGate(client,schema,now=Date.now){
  let ready=false,pending,retryAt=0;
  async function probe(){
    const result=await client.execute('SELECT name FROM studio_migrations');
    const installed=new Set(result.rows.map(r=>r.name));
    const missing=schema.filter(m=>!installed.has(m.name));
    if(missing.length)await migrate(client,missing);
    await client.execute('SELECT l.id FROM live_rooms l LEFT JOIN score_totals t ON t.participant_id=l.winner_id LIMIT 1');
    ready=true;
  }
  return async function gate(c,next){
    if(!ready&&now()>=retryAt){
      pending??=probe().catch(e=>{
        retryAt=now()+15000;
        console.error('Studio Rush recovery pending',e.code||'SERVICE_UNAVAILABLE');
      }).finally(()=>{pending=null;});
      await pending;
    }
    if(ready)return next();
    return Response.json({error:'STORAGE_BLOCKED'},{status:503,headers:{'cache-control':'no-store','retry-after':'15'}});
  };
}
