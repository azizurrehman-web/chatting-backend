import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import cors from 'cors';
import { attachSocketServer, type ChatRealtimeController } from './server/socket.ts';
import { createApiRouter } from './server/routes.ts';

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const isProd = process.env.NODE_ENV === 'production';

function getAllowedOrigins(): string[] | true {
  const configured = process.env.CORS_ORIGINS?.trim();
  if (!configured) {
    // Same-origin / preview host reflection when not explicitly restricted
    return true;
  }
  return configured
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);

  const allowedOrigins = getAllowedOrigins();

  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    })
  );

  // Baseline security headers (avoid X-Frame-Options so iframe preview works)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const httpServer = http.createServer(app);
  const realtime: ChatRealtimeController = attachSocketServer(httpServer, allowedOrigins);

  app.use('/api', createApiRouter(() => realtime));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
          res.status(404).json({ error: 'Endpoint not found.' });
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(`PulseWire server running on http://${HOST}:${PORT} (${isProd ? 'production' : 'development'})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start PulseWire server:', err);
  process.exit(1);
});
