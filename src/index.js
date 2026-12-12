import deferred from '../dist/server/deferred.js';
import { recoveryGate } from '../server/recovery.js';
import { roomFeed } from '../server/room-feed.js';
import { Hono } from 'hono';
import { waitUntil } from '@vercel/functions';
import { registerGame } from '../server/app.js';
import { productionClient } from '../server/database.js';

const domain = process.env.VERCEL_PROJECT_PRODUCTION_URL;
const feed = domain && process.env.VERCEL_ENV === 'production'
  ? roomFeed('https://'+domain, process.env.TURSO_AUTH_TOKEN) : undefined;
const client=productionClient(process.env);
const app=new Hono();
if(deferred){
  const gate=recoveryGate(client,deferred);
  app.use('/api/*',gate);
  app.use('/healthz',gate);
}
registerGame(app, { client, waitUntil, feed });
export default app;
