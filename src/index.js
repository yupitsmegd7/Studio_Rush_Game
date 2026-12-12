import { studioDatabase } from '../server/supabase.js';
import deferred from '../dist/server/deferred.js';
import { recoveryGate } from '../server/recovery.js';
import { roomFeed } from '../server/room-feed.js';
import { Hono } from 'hono';
import { waitUntil } from '@vercel/functions';
import { registerGame } from '../server/app.js';
import { productionClient } from '../server/database.js';

const config=process.env.STUDIO_SUPABASE;
const database=config?studioDatabase(config):null;
const domain = process.env.VERCEL_PROJECT_PRODUCTION_URL;
const feed = domain && process.env.VERCEL_ENV === 'production'
  ? roomFeed('https://'+domain, config?JSON.parse(config).secret:process.env.TURSO_AUTH_TOKEN) : undefined;
const client=database?null:productionClient(process.env);
const app=new Hono();
if(!database&&deferred){
  const gate=recoveryGate(client,deferred);
  app.use('/api/*',gate);
  app.use('/healthz',gate);
}
registerGame(app, { client, database, waitUntil, feed });
export default app;
