import crypto from 'node:crypto';
import { getSupabase } from './client.js';
import { logger } from '../../utils/logger.js';

// =============================================================================
// Tipos
// =============================================================================

export interface StoredGoogleTokens {
  id: string;
  email: string | null;
  access_token: string;
  refresh_token: string;
  scope: string | null;
  token_type: string | null;
  expiry_date: number | null;
  encrypted: boolean;
  updated_at: string;
}

export interface ConversationMessage {
  id: string;
  phone_number: string;
  role: 'user' | 'assistant';
  content: string;
  whatsapp_message_id: string | null;
  media_type: string | null;
  created_at: string;
}

export type ProtectedActionType =
  | 'delete_calendar_event'
  | 'send_email'
  | 'delete_email'
  | 'delete_emails_bulk'
  | 'delete_drive_file';

export interface PendingConfirmation {
  id: string;
  short_code: string;
  phone_number: string;
  action_type: ProtectedActionType;
  summary: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'confirmed' | 'cancelled' | 'expired' | 'failed';
  expires_at: string;
  resolved_at: string | null;
  result_summary: string | null;
  created_at: string;
}

// =============================================================================
// Google OAuth Tokens
// =============================================================================

export async function getGoogleTokensRecord(): Promise<StoredGoogleTokens | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('google_oauth_tokens')
    .select('*')
    .eq('id', 'primary')
    .maybeSingle();

  if (error) {
    logger.error({ error }, 'Erro ao ler google_oauth_tokens no Supabase');
    throw new Error(`Erro ao acessar tokens Google no Supabase: ${error.message}`);
  }
  return data as StoredGoogleTokens | null;
}

export async function upsertGoogleTokensRecord(record: {
  email?: string | null;
  access_token: string;
  refresh_token: string;
  scope?: string | null;
  token_type?: string | null;
  expiry_date?: number | null;
  encrypted: boolean;
}): Promise<void> {
  const supabase = getSupabase();
  const { error } = await supabase.from('google_oauth_tokens').upsert(
    {
      id: 'primary',
      email: record.email ?? null,
      access_token: record.access_token,
      refresh_token: record.refresh_token,
      scope: record.scope ?? null,
      token_type: record.token_type ?? null,
      expiry_date: record.expiry_date ?? null,
      encrypted: record.encrypted,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'id' }
  );

  if (error) {
    logger.error({ error }, 'Erro ao salvar google_oauth_tokens no Supabase');
    throw new Error(`Erro ao salvar tokens Google no Supabase: ${error.message}`);
  }
}

// =============================================================================
// Conversas & Deduplicação de Mensagens WhatsApp
// =============================================================================

export async function hasProcessedMessage(whatsappMessageId: string): Promise<boolean> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('conversation_messages')
    .select('id')
    .eq('whatsapp_message_id', whatsappMessageId)
    .maybeSingle();

  if (error) {
    logger.warn({ error, whatsappMessageId }, 'Falha ao checar deduplicação de mensagem');
    return false;
  }
  return Boolean(data);
}

export async function saveConversationMessage(params: {
  phoneNumber: string;
  role: 'user' | 'assistant';
  content: string;
  whatsappMessageId?: string | null;
  mediaType?: string;
}): Promise<void> {
  const supabase = getSupabase();
  const { error } = await supabase.from('conversation_messages').insert({
    phone_number: params.phoneNumber,
    role: params.role,
    content: params.content,
    whatsapp_message_id: params.whatsappMessageId ?? null,
    media_type: params.mediaType ?? 'text',
  });

  if (error) {
    // Ignora conflito de chave única caso webhook duplicado chegue em paralelo
    if (error.code === '23505') {
      logger.debug({ whatsappMessageId: params.whatsappMessageId }, 'Mensagem duplicada ignorada');
      return;
    }
    logger.error({ error }, 'Erro ao salvar mensagem da conversa no Supabase');
  }
}

export async function getRecentConversationMessages(
  phoneNumber: string,
  limit = 16
): Promise<ConversationMessage[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('conversation_messages')
    .select('*')
    .eq('phone_number', phoneNumber)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    logger.error({ error }, 'Erro ao buscar histórico de conversa');
    return [];
  }

  return ((data as ConversationMessage[]) ?? []).reverse();
}

// =============================================================================
// Confirmações Pendentes (Human-in-the-Loop)
// =============================================================================

function generateShortCode(): string {
  return crypto.randomBytes(2).toString('hex').toUpperCase();
}

export async function createPendingConfirmation(params: {
  phoneNumber: string;
  actionType: ProtectedActionType;
  summary: string;
  payload: Record<string, unknown>;
  ttlMinutes?: number;
}): Promise<PendingConfirmation> {
  const supabase = getSupabase();
  const ttlMs = (params.ttlMinutes ?? 60) * 60 * 1000;
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  const shortCode = generateShortCode();

  const { data, error } = await supabase
    .from('pending_confirmations')
    .insert({
      short_code: shortCode,
      phone_number: params.phoneNumber,
      action_type: params.actionType,
      summary: params.summary,
      payload: params.payload,
      status: 'pending',
      expires_at: expiresAt,
    })
    .select('*')
    .single();

  if (error || !data) {
    logger.error({ error }, 'Erro ao criar confirmação pendente');
    throw new Error(`Erro ao registrar confirmação pendente: ${error?.message ?? 'desconhecido'}`);
  }

  return data as PendingConfirmation;
}

// Controle em memória de expiração de confirmações para evitar UPDATE redundante a cada turno
const lastExpirationSweepByPhone = new Map<string, number>();
const EXPIRATION_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

export async function listActivePendingConfirmations(
  phoneNumber: string
): Promise<PendingConfirmation[]> {
  const supabase = getSupabase();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  // Faz limpeza de confirmações vencidas em background (no máximo 1x a cada 5 min por número),
  // pois o SELECT abaixo já filtra por expires_at >= nowIso.
  const lastSweep = lastExpirationSweepByPhone.get(phoneNumber) ?? 0;
  if (now - lastSweep > EXPIRATION_SWEEP_INTERVAL_MS) {
    lastExpirationSweepByPhone.set(phoneNumber, now);
    void (async () => {
      try {
        await supabase
          .from('pending_confirmations')
          .update({ status: 'expired', resolved_at: nowIso })
          .eq('phone_number', phoneNumber)
          .eq('status', 'pending')
          .lt('expires_at', nowIso);
      } catch (sweepErr) {
        logger.debug({ sweepErr }, 'Falha não crítica ao expirar confirmações antigas');
      }
    })();
  }

  const { data, error } = await supabase
    .from('pending_confirmations')
    .select('*')
    .eq('phone_number', phoneNumber)
    .eq('status', 'pending')
    .gte('expires_at', nowIso)
    .order('created_at', { ascending: false });

  if (error) {
    logger.error({ error }, 'Erro ao listar confirmações pendentes');
    return [];
  }

  return (data as PendingConfirmation[]) ?? [];
}

export async function findPendingConfirmationByCodeOrId(
  phoneNumber: string,
  codeOrId?: string
): Promise<PendingConfirmation | null> {
  const active = await listActivePendingConfirmations(phoneNumber);
  if (active.length === 0) return null;

  if (!codeOrId) {
    return active[0] ?? null;
  }

  const normalized = codeOrId.trim().toUpperCase();
  return (
    active.find(
      (item) => item.short_code.toUpperCase() === normalized || item.id.toUpperCase() === normalized
    ) ?? null
  );
}

export async function updatePendingConfirmationStatus(params: {
  id: string;
  status: 'confirmed' | 'cancelled' | 'expired' | 'failed';
  resultSummary?: string;
}): Promise<void> {
  const supabase = getSupabase();
  const { error } = await supabase
    .from('pending_confirmations')
    .update({
      status: params.status,
      resolved_at: new Date().toISOString(),
      result_summary: params.resultSummary ?? null,
    })
    .eq('id', params.id);

  if (error) {
    logger.error({ error, id: params.id }, 'Erro ao atualizar status da confirmação pendente');
  }
}

// =============================================================================
// Logs de Auditoria
// =============================================================================

export async function recordAuditLog(params: {
  phoneNumber: string;
  toolName: string;
  argumentsObj?: Record<string, unknown>;
  status: 'success' | 'pending_confirmation' | 'error' | 'blocked';
  resultSummary?: string;
}): Promise<void> {
  try {
    const supabase = getSupabase();
    const { error } = await supabase.from('audit_logs').insert({
      phone_number: params.phoneNumber,
      tool_name: params.toolName,
      arguments: params.argumentsObj ?? {},
      status: params.status,
      result_summary: params.resultSummary?.slice(0, 1000) ?? null,
    });

    if (error) {
      logger.warn({ error }, 'Falha ao gravar audit_log no Supabase');
    }
  } catch (err) {
    logger.warn({ err }, 'Exceção ao gravar audit_log no Supabase');
  }
}
