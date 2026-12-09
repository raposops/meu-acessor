import { Router, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { getEnv } from '../config/env.js';
import { generateAndSendDailySummary } from '../services/scheduler/dailySummary.js';
import { getGoogleConnectionStatus } from '../services/google/auth.js';
import { logger } from '../utils/logger.js';

function isAdminKeyValid(req: Request): boolean {
  const env = getEnv();
  const provided =
    (typeof req.headers['x-admin-key'] === 'string' ? req.headers['x-admin-key'] : undefined) ??
    (typeof req.query.key === 'string' ? req.query.key : undefined);

  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(env.ADMIN_API_KEY);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createApiRouter(): Router {
  const router = Router();

  router.get('/health', async (_req: Request, res: Response) => {
    try {
      const google = await getGoogleConnectionStatus().catch(() => ({
        connected: false,
        email: null,
        updatedAt: null,
      }));
      res.json({
        status: 'ok',
        service: 'assessor-fidus-whatsapp',
        googleConnected: google.connected,
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.json({
        status: 'ok',
        service: 'assessor-fidus-whatsapp',
        timestamp: new Date().toISOString(),
      });
    }
  });

  router.post('/briefing/send', async (req: Request, res: Response) => {
    if (!isAdminKeyValid(req)) {
      res.status(401).json({ error: 'Não autorizado' });
      return;
    }

    try {
      const targetPhone =
        typeof req.body?.phone === 'string' && req.body.phone.trim()
          ? req.body.phone.trim()
          : undefined;
      const result = await generateAndSendDailySummary(targetPhone);
      res.json({ ok: true, ...result });
    } catch (err) {
      logger.error({ err }, 'Erro ao disparar resumo diário via API');
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Erro interno ao enviar resumo diário',
      });
    }
  });

  return router;
}
