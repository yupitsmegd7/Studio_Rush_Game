import {readFileSync} from 'node:fs';
import {neon} from '@neondatabase/serverless';
import {gameSecret,neonDatabase} from '../server/neon.js';

// Keep the same quiz rules on both Postgres hosts. Exclude PostgREST roles
// and the public RPC wrapper. Only the database owner can use this schema.
export function installSQL() {
  const source=readFileSync(new URL('../supabase/studio.sql',import.meta.url),'utf8');
  const [schema,grants]=source.split('grant usage on schema studio_rush to anon;');
  if(!grants || schema.includes('public.studio_rush_v1'))throw new Error('Unexpected game schema');
  return `do $install$
  begin
    perform pg_advisory_xact_lock(71750102);
    if to_regprocedure('studio_rush.request_v1(text,text,jsonb)') is null then
      ${schema.replaceAll('from public,anon,authenticated;', 'from public;')}
    end if;
  end $install$;`;
}

export const credentialSQL=`insert into studio_rush.credential(digest)
  values(sha256(convert_to($1::text,'UTF8'))) on conflict(singleton)
  do update set digest=excluded.digest where credential.digest<>excluded.digest`;

export async function prepareNeon(url) {
  const sql=neon(url);
  await sql.transaction([sql.query(installSQL(),[]),sql.query(credentialSQL,[gameSecret(url)])]);
  if((await neonDatabase(url).call('health'))?.schema!==1)throw new Error('Unexpected game schema');
}
