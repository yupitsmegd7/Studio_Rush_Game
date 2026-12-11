import './build.mjs';
import { productionClient } from '../server/database.js';
import { migrate } from '../server/migrations.js';

if (process.env.VERCEL_ENV === 'production') {
  const client = productionClient(process.env);
  try {
    await migrate(client);
    console.log('Studio Rush production schema is ready.');
  } finally {
    client.close();
  }
}
