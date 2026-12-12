import worker from '../dist/server/index.js';
import { gameDatabase } from './database.js';

export function registerGame(app, { client, database, waitUntil, feed }) {
  const env = { DB: database ?? gameDatabase(client), feed };
  if (feed) app.get('/api/room-feed/:room/:ticket', c => feed.response(
    c.req.param('room'), c.req.param('ticket'), room => worker.roomFrame(env.DB, room)
  ));
  app.get('/healthz', async () => {
    // Resolve real schema objects, including the room view used to adjudicate rounds.
    if(database){
      if((await database.call('health'))?.schema!==1)throw new Error('Unexpected database schema');
    }else await client.execute('SELECT l.id FROM live_rooms l LEFT JOIN score_totals t ON t.participant_id=l.winner_id LIMIT 1');
    return Response.json({ status: 'ok', storage: database?.provider, ...(database?.provider==='neon'?{shared:!!feed}:{}) }, { headers: { 'cache-control': 'no-store' } });
  });
  app.all('*', c => worker.fetch(c.req.raw, env, { waitUntil }));
  app.onError(() => Response.json({ error: 'SERVICE_UNAVAILABLE' }, { status: 503, headers: { 'cache-control': 'no-store' } }));
  return app;
}
