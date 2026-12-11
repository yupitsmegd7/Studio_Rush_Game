import './build.mjs';
import { productionClient } from '../server/database.js';
import { authSettings } from '../server/presenter.js';
import { migrate } from '../server/migrations.js';

if (process.env.VERCEL_ENV === 'production') {
  authSettings(process.env);
  const client = productionClient(process.env);
  try {
    await migrate(client);
    console.log('Studio Rush production schema is ready.');
  } finally {
    client.close();
  }
}
