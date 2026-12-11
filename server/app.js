import worker from '../dist/server/index.js';
import { gameDatabase } from './database.js';

export function registerGame(app, { client, auth, presenterEmails, waitUntil }) {
  const env = { DB: gameDatabase(client), PRESENTER_EMAILS: presenterEmails, PRESENTER_AUTH: 'google' };
  app.get('/auth/login', c => auth.login(c.req.raw));
  app.get('/auth/callback', c => auth.callback(c.req.raw));
  app.post('/auth/logout', c => auth.logout(c.req.raw));
  app.get('/healthz', async () => {
    // Resolve real schema objects, including the room view used to adjudicate rounds.
    await client.execute('SELECT id FROM live_rooms LIMIT 0');
    await client.execute('SELECT subject FROM presenter_sessions LIMIT 0');
    return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
  });
  app.all('*', async c => {
    const request = c.req.raw;
    const headers = new Headers(request.headers);
    headers.delete('oai-authenticated-user-id');
    headers.delete('oai-authenticated-user-email');
    if (c.req.path.startsWith('/api/')) {
      const user = await auth.identity(request);
      if (user) {
        headers.set('oai-authenticated-user-id', user.subject);
        headers.set('oai-authenticated-user-email', user.email);
      }
    }
    return worker.fetch(new Request(request, { headers }), env, { waitUntil });
  });
  app.onError(() => Response.json({ error: 'SERVICE_UNAVAILABLE' }, { status: 503, headers: { 'cache-control': 'no-store' } }));
  return app;
}
