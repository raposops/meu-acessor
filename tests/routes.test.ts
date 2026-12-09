import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { resetEnvCache } from '../src/config/env.js';

describe('Rotas HTTP e Segurança', () => {
  let server: Server;
  let baseUrl: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      ADMIN_API_KEY: 'chave-admin-super-secreta',
      GEMINI_API_KEY: 'fake-gemini-key',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'fake-service-role-key',
      EVOLUTION_API_URL: 'https://evolution.example.com',
      EVOLUTION_API_KEY: 'fake-evo-key',
      EVOLUTION_INSTANCE_NAME: 'assessor-test',
      EVOLUTION_WEBHOOK_SECRET: 'segredo-webhook-123',
      ALLOWED_WHATSAPP_NUMBERS: '5511999998888',
      GOOGLE_CLIENT_ID: 'fake-google-id',
      GOOGLE_CLIENT_SECRET: 'fake-google-secret',
      GOOGLE_REDIRECT_URI: 'http://localhost:3000/auth/google/callback',
    };
    resetEnvCache();

    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 3000;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.env = originalEnv;
    resetEnvCache();
  });

  it('responde status running na raiz /', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe('running');
  });

  it('bloqueia /auth/google sem ADMIN_API_KEY válida', async () => {
    const res = await fetch(`${baseUrl}/auth/google`);
    expect(res.status).toBe(401);
  });

  it('bloqueia /webhook/evolution quando EVOLUTION_WEBHOOK_SECRET é inválido', async () => {
    const res = await fetch(`${baseUrl}/webhook/evolution`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-webhook-secret': 'errado' },
      body: JSON.stringify({ event: 'messages.upsert' }),
    });
    expect(res.status).toBe(401);
  });

  it('aceita /webhook/evolution com secret válido e responde 200 imediatamente', async () => {
    const res = await fetch(`${baseUrl}/webhook/evolution`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': 'segredo-webhook-123',
      },
      body: JSON.stringify({ event: 'connection.update', data: {} }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { received: boolean };
    expect(body.received).toBe(true);
  });
});
