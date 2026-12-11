import { Router, type Request, type Response } from 'express';
import { getEnv, isAuthorizedPhone } from '../config/env.js';
import {
  EvolutionApiClient,
  parseEvolutionWebhook,
  type ParsedEvolutionMessage,
} from '../services/whatsapp/evolution.js';
import {
  hasProcessedMessage,
  recordAuditLog,
  saveConversationMessage,
} from '../services/supabase/repositories.js';
import { tryHandleDirectConfirmation } from '../services/confirmations.js';
import { runGeminiAssistant } from '../services/agent/geminiAgent.js';
import { logger } from '../utils/logger.js';

function isWebhookSecretValid(req: Request): boolean {
  const env = getEnv();
  if (!env.EVOLUTION_WEBHOOK_SECRET) return true;

  const provided =
    (typeof req.headers['x-webhook-secret'] === 'string' ? req.headers['x-webhook-secret'] : undefined) ??
    (typeof req.headers['apikey'] === 'string' ? req.headers['apikey'] : undefined) ??
    (typeof req.query.secret === 'string' ? req.query.secret : undefined);

  return provided === env.EVOLUTION_WEBHOOK_SECRET;
}

// Cache em memória dos IDs de mensagens enviadas pelo próprio assessor para evitar loop em ALLOW_SELF_CHAT
const recentOutboundMessageIds = new Set<string>();

function rememberOutboundIds(ids: string[]): void {
  for (const id of ids) {
    recentOutboundMessageIds.add(id);
  }
  if (recentOutboundMessageIds.size > 500) {
    const first = recentOutboundMessageIds.values().next().value;
    if (first) recentOutboundMessageIds.delete(first);
  }
}

async function processIncomingMessage(msg: ParsedEvolutionMessage): Promise<void> {
  const env = getEnv();

  logger.info(
    {
      event: msg.event,
      messageId: msg.messageId,
      remoteJid: msg.remoteJid,
      senderPhone: msg.senderPhone,
      fromMe: msg.fromMe,
      isGroup: msg.isGroup,
      mediaType: msg.mediaType,
    },
    '📩 Mensagem recebida no webhook Evolution API'
  );

  // Evita loop quando ALLOW_SELF_CHAT=true e o próprio assessor responde
  if (recentOutboundMessageIds.has(msg.messageId)) {
    logger.debug({ messageId: msg.messageId }, 'Mensagem enviada pelo próprio assessor ignorada');
    return;
  }

  // Ignora grupos e broadcasts
  if (msg.isGroup) {
    logger.debug({ remoteJid: msg.remoteJid }, 'Mensagem de grupo ignorada');
    return;
  }

  // Ignora mensagens enviadas pelo próprio bot, exceto se ALLOW_SELF_CHAT estiver ativo
  if (msg.fromMe && !env.ALLOW_SELF_CHAT) {
    logger.info(
      { senderPhone: msg.senderPhone, messageId: msg.messageId },
      'Mensagem ignorada porque fromMe=true e ALLOW_SELF_CHAT=false'
    );
    return;
  }

  // Restrição rigorosa por número de WhatsApp autorizado
  if (!isAuthorizedPhone(msg.senderPhone, env)) {
    logger.warn(
      { senderPhone: msg.senderPhone, messageId: msg.messageId },
      'Mensagem bloqueada: número não autorizado'
    );
    return;
  }

  // Deduplicação contra reenvios do webhook da Evolution API
  const alreadyProcessed = await hasProcessedMessage(msg.messageId);
  if (alreadyProcessed) {
    logger.debug({ messageId: msg.messageId }, 'Mensagem já processada anteriormente');
    return;
  }

  const evolution = new EvolutionApiClient();

  if (msg.mediaType === 'unsupported') {
    logger.debug({ messageId: msg.messageId }, 'Tipo de mensagem não suportado ignorado');
    return;
  }

  await evolution.sendTypingPresence(msg.senderPhone);

  try {
    // 1. Intercepta confirmações diretas ("sim", "confirmo", "não", "cancelar")
    if (msg.mediaType === 'text' && msg.text) {
      const confirmationResult = await tryHandleDirectConfirmation(msg.senderPhone, msg.text);
      if (confirmationResult.handled && confirmationResult.reply) {
        await saveConversationMessage({
          phoneNumber: msg.senderPhone,
          role: 'user',
          content: msg.text,
          whatsappMessageId: msg.messageId,
          mediaType: 'text',
        });
        const sentIds = await evolution.sendText(msg.senderPhone, confirmationResult.reply);
        rememberOutboundIds(sentIds);
        await saveConversationMessage({
          phoneNumber: msg.senderPhone,
          role: 'assistant',
          content: confirmationResult.reply,
          whatsappMessageId: sentIds[0] ?? null,
          mediaType: 'text',
        });
        return;
      }
    }

    // 2. Baixa mídia se for áudio, imagem ou documento
    let mediaPayload:
      | { base64: string; mimeType: string; kind: 'audio' | 'image' | 'document' }
      | undefined;

    if (msg.mediaType === 'audio' || msg.mediaType === 'image' || msg.mediaType === 'document') {
      const media = await evolution.getBase64FromMediaMessage(msg);
      mediaPayload = {
        base64: media.base64,
        mimeType: media.mimeType,
        kind: msg.mediaType,
      };
    }

    // Salva a mensagem recebida antes de chamar o agente (garante idempotência)
    const storedUserText =
      msg.text ||
      (msg.mediaType === 'audio'
        ? '[Áudio enviado pelo usuário]'
        : `[${msg.mediaType} enviado pelo usuário]`);

    await saveConversationMessage({
      phoneNumber: msg.senderPhone,
      role: 'user',
      content: storedUserText,
      whatsappMessageId: msg.messageId,
      mediaType: msg.mediaType,
    });

    // 3. Executa o agente Gemini com ferramentas Google Workspace
    const reply = await runGeminiAssistant({
      phoneNumber: msg.senderPhone,
      text: msg.text || undefined,
      media: mediaPayload,
    });

    const sentIds = await evolution.sendText(msg.senderPhone, reply);
    rememberOutboundIds(sentIds);

    await saveConversationMessage({
      phoneNumber: msg.senderPhone,
      role: 'assistant',
      content: reply,
      whatsappMessageId: sentIds[0] ?? null,
      mediaType: 'text',
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    logger.error(
      { err, messageId: msg.messageId, senderPhone: msg.senderPhone },
      'Erro ao processar mensagem WhatsApp'
    );

    await recordAuditLog({
      phoneNumber: msg.senderPhone,
      toolName: 'agent_runtime',
      argumentsObj: { messageId: msg.messageId, mediaType: msg.mediaType },
      status: 'error',
      resultSummary: rawMsg.slice(0, 900),
    });

    let safeError =
      '⚠️ Tive um problema técnico ao processar seu pedido agora. Pode tentar novamente em alguns instantes?';

    if (rawMsg.includes('Conta Google ainda não conectada')) {
      safeError = `⚠️ ${rawMsg}`;
    } else if (/429|RESOURCE_EXHAUSTED|quota/i.test(rawMsg)) {
      safeError =
        '⚠️ A API do Gemini atingiu temporariamente o limite de requisições por minuto (429). Aguarde 30 segundos e tente novamente.';
    } else if (/503|UNAVAILABLE|overloaded|timeout|DEADLINE_EXCEEDED/i.test(rawMsg)) {
      safeError =
        '⚠️ Os servidores da IA (Gemini) estão temporariamente instáveis/lentos agora. Pode reenviar sua mensagem em alguns segundos?';
    } else if (/invalid_grant|Token has been expired or revoked/i.test(rawMsg)) {
      safeError = `⚠️ A conexão com sua conta Google expirou. Reconecte em: ${env.APP_BASE_URL}/auth/google?key=${env.ADMIN_API_KEY}`;
    }

    const errSentIds = await evolution.sendText(msg.senderPhone, safeError).catch((sendErr) => {
      logger.error({ sendErr }, 'Falha ao enviar mensagem de erro no WhatsApp');
      return [] as string[];
    });
    rememberOutboundIds(errSentIds);
  }
}

export function createWebhookRouter(): Router {
  const router = Router();

  router.post('/evolution', (req: Request, res: Response) => {
    const rawEvent =
      req.body && typeof req.body === 'object' ? String((req.body as Record<string, unknown>).event ?? '') : '';

    if (!isWebhookSecretValid(req)) {
      logger.warn({ rawEvent }, '❌ Webhook Evolution rejeitado: EVOLUTION_WEBHOOK_SECRET inválido ou ausente');
      res.status(401).json({ error: 'Webhook secret inválido' });
      return;
    }

    const parsed = parseEvolutionWebhook(req.body);
    if (!parsed) {
      logger.debug({ rawEvent }, 'Evento Evolution ignorado (não é messages.upsert)');
    }

    // Responde 200 imediatamente para evitar timeout/retentativas da Evolution API
    res.status(200).json({ received: true });

    if (!parsed) {
      return;
    }

    void processIncomingMessage(parsed);
  });

  return router;
}
