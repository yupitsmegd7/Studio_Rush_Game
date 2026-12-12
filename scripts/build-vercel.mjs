import './build.mjs';
import { productionClient } from '../server/database.js';
import { writeFile } from 'node:fs/promises';
import { migrate, readSchema } from '../server/migrations.js';

if (process.env.VERCEL_ENV === 'production' && process.env.DATABASE_URL) {
  const {prepareNeon}=await import('./neon-schema.mjs');
  await prepareNeon(process.env.DATABASE_URL);
  console.log('Studio Rush Neon schema verified.');
} else if (process.env.VERCEL_ENV === 'production' && process.env.STUDIO_SUPABASE) {
  const {studioDatabase}=await import('../server/supabase.js');
  const db=studioDatabase(process.env.STUDIO_SUPABASE);
  if((await db.call('health'))?.schema!==1)throw new Error('Studio Rush Supabase is not ready');
  console.log('Studio Rush Supabase schema verified.');
} else if (process.env.VERCEL_ENV === 'production') {
  const client = productionClient(process.env);
  try {
    await client.execute('SELECT 1 FROM sqlite_schema LIMIT 1');
    await migrate(client);
    console.log('Studio Rush production schema is ready.');
  } catch(error) {
    // Only a confirmed provider read suspension can use maintenance mode.
    // Syntax, connectivity, and configuration failures must still fail the build.
    if(error.code!=='BLOCKED'||!/read operations are forbidden|reads are blocked/i.test(error.message))throw error;
    console.warn('Turso reads blocked. Serving maintenance responses until the schema can be verified.');
    await writeFile('dist/server/deferred.js','export default '+JSON.stringify(await readSchema())+';\n');
  } finally {
    client.close();
  }
}
