import { google, type Auth } from 'googleapis';
import { getEnv } from '../../config/env.js';

export type GoogleOAuth2Client = Auth.OAuth2Client;
import { decryptSecret, encryptSecret } from '../../utils/crypto.js';
import {
  getGoogleTokensRecord,
  upsertGoogleTokensRecord,
} from '../supabase/repositories.js';
import { logger } from '../../utils/logger.js';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/userinfo.email',
];

export function createBaseOAuth2Client(): GoogleOAuth2Client {
  const env = getEnv();
  return new google.auth.OAuth2(
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
    env.GOOGLE_REDIRECT_URI
  );
}

export function generateGoogleAuthUrl(state?: string): string {
  const client = createBaseOAuth2Client();
  return client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: GOOGLE_SCOPES,
    include_granted_scopes: true,
    state,
  });
}

export async function handleGoogleAuthCallback(code: string): Promise<{
  email: string | null;
  scopes: string[];
}> {
  const env = getEnv();
  const client = createBaseOAuth2Client();
  const { tokens } = await client.getToken(code);

  if (!tokens.access_token) {
    throw new Error('Google OAuth não retornou access_token.');
  }

  // Preserva refresh_token anterior se o Google não reenviou um novo
  let refreshToken = tokens.refresh_token ?? null;
  if (!refreshToken) {
    const existing = await getGoogleTokensRecord();
    if (existing?.refresh_token) {
      refreshToken = decryptSecret(
        existing.refresh_token,
        existing.encrypted,
        env.TOKEN_ENCRYPTION_KEY
      );
    }
  }

  if (!refreshToken) {
    throw new Error(
      'Google OAuth não retornou refresh_token. Revogue o acesso do app em myaccount.google.com/permissions e autentique novamente.'
    );
  }

  client.setCredentials({
    ...tokens,
    refresh_token: refreshToken,
  });

  let email: string | null = null;
  try {
    const oauth2 = google.oauth2({ version: 'v2', auth: client });
    const userInfo = await oauth2.userinfo.get();
    email = userInfo.data.email ?? null;
  } catch (err) {
    logger.warn({ err }, 'Não foi possível obter e-mail do perfil Google');
  }

  const encAccess = encryptSecret(tokens.access_token, env.TOKEN_ENCRYPTION_KEY);
  const encRefresh = encryptSecret(refreshToken, env.TOKEN_ENCRYPTION_KEY);

  await upsertGoogleTokensRecord({
    email,
    access_token: encAccess.value,
    refresh_token: encRefresh.value,
    scope: tokens.scope ?? GOOGLE_SCOPES.join(' '),
    token_type: tokens.token_type ?? 'Bearer',
    expiry_date: tokens.expiry_date ?? null,
    encrypted: encAccess.encrypted,
  });

  logger.info({ email }, 'Conta Google conectada e tokens salvos no Supabase');

  return {
    email,
    scopes: (tokens.scope ?? '').split(' ').filter(Boolean),
  };
}

export async function getGoogleConnectionStatus(): Promise<{
  connected: boolean;
  email: string | null;
  updatedAt: string | null;
}> {
  const record = await getGoogleTokensRecord();
  if (!record) {
    return { connected: false, email: null, updatedAt: null };
  }
  return {
    connected: true,
    email: record.email,
    updatedAt: record.updated_at,
  };
}

/**
 * Retorna um OAuth2Client autenticado com renovação automática persistida no Supabase.
 */
export async function getAuthenticatedGoogleClient(): Promise<GoogleOAuth2Client> {
  const env = getEnv();
  const record = await getGoogleTokensRecord();

  if (!record) {
    throw new Error(
      `Conta Google ainda não conectada. Acesse ${env.APP_BASE_URL}/auth/google?key=${env.ADMIN_API_KEY} para autorizar Google Calendar, Gmail, Docs e Drive.`
    );
  }

  const accessToken = decryptSecret(
    record.access_token,
    record.encrypted,
    env.TOKEN_ENCRYPTION_KEY
  );
  const refreshToken = decryptSecret(
    record.refresh_token,
    record.encrypted,
    env.TOKEN_ENCRYPTION_KEY
  );

  const client = createBaseOAuth2Client();
  client.setCredentials({
    access_token: accessToken,
    refresh_token: refreshToken,
    scope: record.scope ?? undefined,
    token_type: record.token_type ?? 'Bearer',
    expiry_date: record.expiry_date ?? undefined,
  });

  // Sempre que o Google renovar o access_token automaticamente, persiste no Supabase
  client.on('tokens', async (newTokens) => {
    try {
      const nextAccess = newTokens.access_token ?? accessToken;
      const nextRefresh = newTokens.refresh_token ?? refreshToken;
      const encAccess = encryptSecret(nextAccess, env.TOKEN_ENCRYPTION_KEY);
      const encRefresh = encryptSecret(nextRefresh, env.TOKEN_ENCRYPTION_KEY);

      await upsertGoogleTokensRecord({
        email: record.email,
        access_token: encAccess.value,
        refresh_token: encRefresh.value,
        scope: newTokens.scope ?? record.scope,
        token_type: newTokens.token_type ?? record.token_type,
        expiry_date: newTokens.expiry_date ?? record.expiry_date,
        encrypted: encAccess.encrypted,
      });
      logger.debug('Google access_token renovado e atualizado no Supabase');
    } catch (err) {
      logger.error({ err }, 'Falha ao persistir token Google renovado');
    }
  });

  return client;
}
