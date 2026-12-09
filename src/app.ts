import express, { type Express } from 'express';
import { createApiRouter } from './routes/api.js';
import { createGoogleAuthRouter } from './routes/googleAuth.js';
import { createWebhookRouter } from './routes/webhook.js';

export function createApp(): Express {
  const app = express();

  // Evolution API pode enviar mídia base64 em webhooks; limite de 15MB
  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.get('/', (_req, res) => {
    res.json({
      name: 'Assessor Fidus — WhatsApp Personal Assistant',
      status: 'running',
      endpoints: {
        health: '/api/health',
        webhook: '/webhook/evolution',
        googleAuth: '/auth/google?key=ADMIN_API_KEY',
        googleStatus: '/auth/google/status?key=ADMIN_API_KEY',
        dailyBriefingTrigger: 'POST /api/briefing/send',
      },
    });
  });

  app.use('/api', createApiRouter());
  app.use('/auth', createGoogleAuthRouter());
  app.use('/webhook', createWebhookRouter());

  return app;
}
