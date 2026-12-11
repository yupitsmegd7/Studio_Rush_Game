import worker from '../dist/server/index.js';
import { gameDatabase } from './database.js';

export function registerGame(app, { client, waitUntil, feed }) {
  const env = { DB: gameDatabase(client), feed };
  if (feed) app.get('/api/room-feed/:room/:ticket', c => feed.response(
    c.req.param('room'), c.req.param('ticket'), room => worker.roomFrame(env.DB, room)
  ));
  app.get('/healthz', async () => {
    // Resolve real schema objects, including the room view used to adjudicate rounds.
    await client.execute('SELECT id FROM live_rooms LIMIT 0');
    return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
  });
  app.all('*', c => worker.fetch(c.req.raw, env, { waitUntil }));
  app.onError(() => Response.json({ error: 'SERVICE_UNAVAILABLE' }, { status: 503, headers: { 'cache-control': 'no-store' } }));
  return app;
}
