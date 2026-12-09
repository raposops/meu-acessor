import { Router, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { getEnv } from '../config/env.js';
import {
  generateGoogleAuthUrl,
  getGoogleConnectionStatus,
  handleGoogleAuthCallback,
} from '../services/google/auth.js';
import { logger } from '../utils/logger.js';

// Estados OAuth temporários em memória para proteção contra CSRF
const pendingOAuthStates = new Map<string, number>();

function isAdminAuthorized(req: Request): boolean {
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

export function createGoogleAuthRouter(): Router {
  const router = Router();

  router.get('/google/status', async (req: Request, res: Response) => {
    if (!isAdminAuthorized(req)) {
      res.status(401).json({ error: 'Não autorizado. Informe ?key=ADMIN_API_KEY ou header x-admin-key.' });
      return;
    }

    try {
      const status = await getGoogleConnectionStatus();
      res.json(status);
    } catch (err) {
      logger.error({ err }, 'Erro ao consultar status OAuth Google');
      res.status(500).json({ error: 'Falha ao consultar status do Google OAuth.' });
    }
  });

  router.get('/google', (req: Request, res: Response) => {
    if (!isAdminAuthorized(req)) {
      res
        .status(401)
        .send('Não autorizado. Acesse com ?key=SUA_ADMIN_API_KEY conforme configurado no .env.');
      return;
    }

    const state = crypto.randomBytes(16).toString('hex');
    pendingOAuthStates.set(state, Date.now() + 10 * 60 * 1000);

    // Limpeza simples de states expirados
    for (const [k, exp] of pendingOAuthStates.entries()) {
      if (exp < Date.now()) pendingOAuthStates.delete(k);
    }

    const url = generateGoogleAuthUrl(state);
    res.redirect(url);
  });

  router.get('/google/callback', async (req: Request, res: Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const errorParam = typeof req.query.error === 'string' ? req.query.error : '';

    if (errorParam) {
      res.status(400).send(`Autorização Google cancelada ou recusada: ${errorParam}`);
      return;
    }

    if (!code) {
      res.status(400).send('Parâmetro "code" ausente no callback do Google.');
      return;
    }

    const expiresAt = pendingOAuthStates.get(state);
    if (!state || !expiresAt || expiresAt < Date.now()) {
      res
        .status(400)
        .send('Estado OAuth inválido ou expirado. Inicie o processo novamente em /auth/google.');
      return;
    }
    pendingOAuthStates.delete(state);

    try {
      const result = await handleGoogleAuthCallback(code);
      res.status(200).send(`
        <!doctype html>
        <html lang="pt-BR">
          <head>
            <meta charset="utf-8" />
            <title>Google Conectado — Assessor Fidus</title>
            <style>
              body { font-family: system-ui, sans-serif; max-width: 560px; margin: 64px auto; padding: 0 20px; color: #111827; }
              .card { border: 1px solid #d1d5db; border-radius: 12px; padding: 28px; background: #f9fafb; }
              h1 { color: #059669; margin-top: 0; }
              code { background: #e5e7eb; padding: 2px 6px; border-radius: 4px; }
            </style>
          </head>
          <body>
            <div class="card">
              <h1>✅ Conta Google conectada!</h1>
              <p>Conta autenticada: <strong>${result.email ?? 'Conectada com sucesso'}</strong></p>
              <p>Tokens salvos no Supabase com renovação automática para Google Calendar, Gmail, Google Docs e Google Drive.</p>
              <p>Você já pode fechar esta aba e conversar com seu assessor pelo WhatsApp!</p>
            </div>
          </body>
        </html>
      `);
    } catch (err) {
      logger.error({ err }, 'Erro no callback Google OAuth');
      const msg = err instanceof Error ? err.message : 'Erro interno';
      res.status(500).send(`Erro ao concluir autenticação Google: ${msg}`);
    }
  });

  return router;
}
