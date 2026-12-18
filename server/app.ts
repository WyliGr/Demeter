import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { AppConfig } from './config.ts';
import type { Database } from './db.ts';
import { createApiRouter } from './api.ts';
import { createDavRouter } from './caldav.ts';
import { createMcpRouter } from './mcp.ts';

export function createApp(db: Database, config: AppConfig): express.Express {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.set('etag', false);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use('/api', createApiRouter(db, config));
  app.use('/mcp', createMcpRouter(db, config));
  app.use(createDavRouter(db, config));

  const indexFile = path.join(config.distDir, 'index.html');
  if (fs.existsSync(config.distDir)) {
    app.use(
      express.static(config.distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
  }

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next();
      return;
    }
    if (!req.accepts('html')) {
      next();
      return;
    }
    if (!fs.existsSync(indexFile)) {
      res
        .status(503)
        .type('text/plain')
        .send('Demeter UI is not built yet. Run "npm run build" or use the Docker image.');
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(
    (
      error: unknown,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const status =
        typeof error === 'object' && error && 'status' in error
          ? Number((error as { status?: number }).status) || 500
          : 500;
      if (status >= 500) console.error(`${req.method} ${req.path}:`, error);
      if (res.headersSent) return;
      const message =
        status === 413
          ? 'Request is too large'
          : status === 400
            ? 'Invalid request body'
            : 'Internal server error';
      if (req.path.startsWith('/api')) {
        res.status(status).json({ error: message });
      } else {
        res.status(status).type('text/plain').send(message);
      }
    },
  );

  return app;
}
