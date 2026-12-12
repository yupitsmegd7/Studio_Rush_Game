import {createHash} from 'node:crypto';
import {neon} from '@neondatabase/serverless';
import {gameOperations} from './supabase.js';

export function gameSecret(url) {
  return createHash('sha256').update('studio-rush/rpc/v1:').update(url).digest('hex');
}

export function neonDatabase(url) {
  const sql=neon(url);
  const secret=gameSecret(url);
  const db=gameOperations(async (op,b)=>{
    const [row]=await sql.query(
      'select studio_rush.request_v1($1::text,$2::text,$3::jsonb) as result',
      [secret,op,JSON.stringify(b)],
      {fetchOptions:{signal:AbortSignal.timeout(10000),cache:'no-store',redirect:'error'}}
    );
    return row.result;
  });
  return {...db,provider:'neon'};
}
