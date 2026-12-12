import {createHash} from 'node:crypto';
import {neon} from '@neondatabase/serverless';
import {gameOperations} from './supabase.js';

export function gameSecret(url) {
  return createHash('sha256').update('studio-rush/rpc/v1:').update(url).digest('hex');
}

export function neonDatabase(url,sql=neon(url)) {
  const secret=gameSecret(url);
  // A burst of streams must not consume a connection per player.
  const waiters=[];
  let active=0;
  async function query(op,b) {
    if(active>=2)await new Promise(resolve=>waiters.push(resolve));
    else active++;
    try{
      const members=op==='frame' && b.role==='stream-players';
      const [row]=await sql.query(
        'select studio_rush.request_v1($1::text,$2::text,$3::jsonb) as result'+
        (members?`, (select jsonb_object_agg(token_hash,jsonb_build_array(id,last_seen))
          from studio_rush.players where room_id=($3::jsonb->>'room')::uuid and not removed) as sessions`:''),
        [secret,op,JSON.stringify(b)],
        {fetchOptions:{signal:AbortSignal.timeout(5500),cache:'no-store',redirect:'error'}}
      );
      if(members&&row.result)row.result.sessions=row.sessions||{};
      return row.result;
    }finally{
      if(waiters.length)waiters.shift()();else active--;
    }
  }
  const db=gameOperations(async(op,b)=>{
    // Only retry reads and operations protected by participant/request keys.
    const safe=['frame','revision','actor','touch','lookup','join','submit','health','host','projector','results'].includes(op);
    for(let i=0;;i++){
      try{return await query(op,b);}
      catch(e){
        const transient=e['neon:retryable']||/^(08|53|57P0|40001|40P01)/.test(e.code)||
          /timeout|fetch failed|connecting to database|server_login_retry|cannot allocate memory|failed to map segment|out of memory|too many clients|server error .HTTP status 50[0234]/i.test(e.message);
        if(!safe||!transient||i>=3)throw e;
        await new Promise(resolve=>setTimeout(resolve,(300+Math.random()*600)*2**i));
      }
    }
  },{submit:40,join:30,touch:60,actor:24});
  return {...db,provider:'neon'};
}
