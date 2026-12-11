import { Hono } from 'hono';
import { waitUntil } from '@vercel/functions';
import { registerGame } from '../server/app.js';
import { productionClient } from '../server/database.js';
import { authSettings, presenterAuth } from '../server/presenter.js';

const client = productionClient(process.env);
const settings = authSettings(process.env);
const app = registerGame(new Hono(), {
  client, auth: presenterAuth(client, settings),
  presenterEmails: [...settings.allowed].join(','), waitUntil,
});

export default app;
