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

  invalidateGoogleClientCache();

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

const GOOGLE_CLIENT_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedGoogleClient: GoogleOAuth2Client | null = null;
let cachedGoogleClientAt = 0;

export function invalidateGoogleClientCache(): void {
  cachedGoogleClient = null;
  cachedGoogleClientAt = 0;
}

/**
 * Retorna um OAuth2Client autenticado com cache em memória (evita consultar o Supabase
 * em toda chamada Google) e renovação automática persistida no Supabase.
 */
export async function getAuthenticatedGoogleClient(): Promise<GoogleOAuth2Client> {
  if (cachedGoogleClient && Date.now() - cachedGoogleClientAt < GOOGLE_CLIENT_CACHE_TTL_MS) {
    return cachedGoogleClient;
  }

  const env = getEnv();
  const record = await getGoogleTokensRecord();

  if (!record) {
    throw new Error(
      `Conta Google ainda não conectada. Acesse ${env.APP_BASE_URL}/auth/google?key=${env.ADMIN_API_KEY} para autorizar Google Calendar, Gmail, Docs e Drive.`
    );
  }

  let currentAccessToken = decryptSecret(
    record.access_token,
    record.encrypted,
    env.TOKEN_ENCRYPTION_KEY
  );
  let currentRefreshToken = decryptSecret(
    record.refresh_token,
    record.encrypted,
    env.TOKEN_ENCRYPTION_KEY
  );
  let currentScope = record.scope;
  let currentTokenType = record.token_type;
  let currentExpiryDate = record.expiry_date;

  const client = createBaseOAuth2Client();
  client.setCredentials({
    access_token: currentAccessToken,
    refresh_token: currentRefreshToken,
    scope: currentScope ?? undefined,
    token_type: currentTokenType ?? 'Bearer',
    expiry_date: currentExpiryDate ?? undefined,
  });

  // Sempre que o Google renovar o access_token automaticamente, persiste no Supabase
  client.on('tokens', async (newTokens) => {
    try {
      currentAccessToken = newTokens.access_token ?? currentAccessToken;
      currentRefreshToken = newTokens.refresh_token ?? currentRefreshToken;
      currentScope = newTokens.scope ?? currentScope;
      currentTokenType = newTokens.token_type ?? currentTokenType;
      currentExpiryDate = newTokens.expiry_date ?? currentExpiryDate;
      cachedGoogleClientAt = Date.now();

      const encAccess = encryptSecret(currentAccessToken, env.TOKEN_ENCRYPTION_KEY);
      const encRefresh = encryptSecret(currentRefreshToken, env.TOKEN_ENCRYPTION_KEY);

      await upsertGoogleTokensRecord({
        email: record.email,
        access_token: encAccess.value,
        refresh_token: encRefresh.value,
        scope: currentScope,
        token_type: currentTokenType,
        expiry_date: currentExpiryDate,
        encrypted: encAccess.encrypted,
      });
      logger.debug('Google access_token renovado e atualizado no Supabase');
    } catch (err) {
      logger.error({ err }, 'Falha ao persistir token Google renovado');
    }
  });

  cachedGoogleClient = client;
  cachedGoogleClientAt = Date.now();
  return client;
}
