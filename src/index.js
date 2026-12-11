import { Hono } from 'hono';
import { waitUntil } from '@vercel/functions';
import { registerGame } from '../server/app.js';
import { productionClient } from '../server/database.js';

const app = registerGame(new Hono(), { client: productionClient(process.env), waitUntil });
export default app;
