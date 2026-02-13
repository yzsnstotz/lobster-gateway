import 'dotenv/config';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyMultipart from '@fastify/multipart';
import { join } from 'path';
import { initDb } from './lib/jobs.js';
import { registerApiRoutes } from './routes/api.js';
import { registerGuiRoutes } from './routes/gui.js';
import { startPollingLoop } from './lib/poller.js';

// Validate required env vars
const requiredEnvVars = [
  'PORT',
  'API_KEYS',
  'GITHUB_OWNER',
  'GITHUB_REPO',
  'GITHUB_TOKEN',
  'VOLC_ACCESS_KEY',
  'VOLC_SECRET_KEY',
];

for (const key of requiredEnvVars) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const PORT = parseInt(process.env.PORT || '8787', 10);
const LISTEN_HOST = process.env.LISTEN_HOST || '127.0.0.1';
const BASE_URL = process.env.BASE_URL || `http://${LISTEN_HOST}:${PORT}`;

const fastify = Fastify({
  logger: true,
});

// Initialize SQLite (sql.js, no native bindings)
await initDb();

// Register plugins
await fastify.register(fastifyMultipart);

// Register routes BEFORE static so GET / is handled by GUI and returns index.html
await fastify.register(registerApiRoutes);
await fastify.register(registerGuiRoutes);

await fastify.register(fastifyStatic, {
  root: join(process.cwd(), 'public'),
  prefix: '/',
});

// Start server
try {
  const addr = await fastify.listen({ port: PORT, host: LISTEN_HOST });
  console.log(`Server listening at ${addr}`);
  console.log(`Open GUI: http://127.0.0.1:${PORT}/ (from this machine)`);

  // Start polling loop (errors logged, never crash process)
  startPollingLoop();
} catch (err) {
  fastify.log.error(err);
  process.exit(1);
}
