import './build.mjs';
import { productionClient } from '../server/database.js';
import { writeFile } from 'node:fs/promises';
import { migrate, readSchema } from '../server/migrations.js';

if (process.env.VERCEL_ENV === 'production') {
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
