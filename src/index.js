import { studioDatabase } from '../server/supabase.js';
import deferred from '../dist/server/deferred.js';
import { recoveryGate } from '../server/recovery.js';
import { roomFeed } from '../server/room-feed.js';
import { Hono } from 'hono';
import { waitUntil } from '@vercel/functions';
import { registerGame } from '../server/app.js';
import { productionClient } from '../server/database.js';

import { neonDatabase } from '../server/neon.js';

const url=process.env.DATABASE_URL;
const config=process.env.STUDIO_SUPABASE;
const database=url?neonDatabase(url):config?studioDatabase(config):null;
const domain = process.env.VERCEL_PROJECT_PRODUCTION_URL ||
  (process.env.VERCEL_PROJECT_ID==='prj_2hqqMeOCVMsv3pvKvJ40ujX1BPdQ'?'studio-rush-game.vercel.app':undefined);
const feed = domain && process.env.VERCEL_ENV === 'production'
  ? roomFeed('https://'+domain, url || (config?JSON.parse(config).secret:process.env.TURSO_AUTH_TOKEN)) : undefined;
const client=database?null:productionClient(process.env);
const app=new Hono();
if(!database&&deferred){
  const gate=recoveryGate(client,deferred);
  app.use('/api/*',gate);
  app.use('/healthz',gate);
}
registerGame(app, { client, database, waitUntil, feed });
export default app;
