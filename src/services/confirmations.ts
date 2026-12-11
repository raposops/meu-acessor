import {
  createPendingConfirmation,
  findPendingConfirmationByCodeOrId,
  listActivePendingConfirmations,
  recordAuditLog,
  updatePendingConfirmationStatus,
  type PendingConfirmation,
  type ProtectedActionType,
} from './supabase/repositories.js';
import { deleteCalendarEvent } from './google/calendar.js';
import { bulkDeleteOrTrashEmails, deleteOrTrashEmail, sendEmail } from './google/gmail.js';
import { deleteDriveFile } from './google/drive.js';
import { logger } from '../utils/logger.js';

export type DirectConfirmationDecision =
  | { intent: 'confirm'; code?: string; all?: boolean }
  | { intent: 'cancel'; code?: string; all?: boolean }
  | { intent: 'none' };

/**
 * Detecta respostas curtas e diretas do usuário no WhatsApp para confirmar ou cancelar
 * uma ação pendente (ex: "sim", "sim todos", "confirmo A1B2", "não", "cancelar todos").
 */
export function parseDirectConfirmationReply(text: string): DirectConfirmationDecision {
  const normalized = text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[!.,?]+$/g, '')
    .trim();

  if (!normalized || normalized.length > 45) {
    return { intent: 'none' };
  }

  const confirmAllMatch = normalized.match(
    /^(sim|confirmo|confirmar|ok|pode|pode enviar|pode apagar|pode excluir|pode fazer|autorizo|aprovado)\s+(todos|todas|tudo)$/
  );
  if (confirmAllMatch) {
    return { intent: 'confirm', all: true };
  }

  const cancelAllMatch = normalized.match(
    /^(nao|cancelar|cancela|aborta|abortar)\s+(todos|todas|tudo)$/
  );
  if (cancelAllMatch) {
    return { intent: 'cancel', all: true };
  }

  const confirmMatch = normalized.match(
    /^(sim|confirmo|confirmar|ok|pode|pode enviar|pode apagar|pode excluir|pode fazer|autorizo|aprovado)(?:\s+([a-z0-9]{4}))?$/
  );
  if (confirmMatch) {
    return {
      intent: 'confirm',
      code: confirmMatch[2]?.toUpperCase(),
    };
  }

  const cancelMatch = normalized.match(
    /^(nao|cancelar|cancela|aborta|abortar|deixa quieto|nao faz|nao envia|nao apaga)(?:\s+([a-z0-9]{4}))?$/
  );
  if (cancelMatch) {
    return {
      intent: 'cancel',
      code: cancelMatch[2]?.toUpperCase(),
    };
  }

  return { intent: 'none' };
}

export async function requestActionConfirmation(params: {
  phoneNumber: string;
  actionType: ProtectedActionType;
  summary: string;
  payload: Record<string, unknown>;
}): Promise<PendingConfirmation> {
  const pending = await createPendingConfirmation({
    phoneNumber: params.phoneNumber,
    actionType: params.actionType,
    summary: params.summary,
    payload: params.payload,
    ttlMinutes: 60,
  });

  await recordAuditLog({
    phoneNumber: params.phoneNumber,
    toolName: params.actionType,
    argumentsObj: params.payload,
    status: 'pending_confirmation',
    resultSummary: `Aguardando confirmação [${pending.short_code}]: ${params.summary}`,
  });

  return pending;
}

export async function executePendingConfirmation(params: {
  phoneNumber: string;
  codeOrId?: string;
}): Promise<{
  ok: boolean;
  message: string;
  data?: unknown;
}> {
  const pending = await findPendingConfirmationByCodeOrId(params.phoneNumber, params.codeOrId);
  if (!pending) {
    return {
      ok: false,
      message: 'Não encontrei nenhuma ação pendente de confirmação (ou o prazo de 60 minutos expirou).',
    };
  }

  try {
    let resultData: unknown;
    let message: string;

    switch (pending.action_type) {
      case 'delete_calendar_event': {
        const eventId = String(pending.payload.eventId ?? '');
        resultData = await deleteCalendarEvent(eventId);
        message = `✅ Evento removido do Google Calendar com sucesso.\n${pending.summary}`;
        break;
      }

      case 'send_email': {
        const to = String(pending.payload.to ?? '');
        const subject = String(pending.payload.subject ?? '');
        const body = String(pending.payload.body ?? '');
        const cc = pending.payload.cc ? String(pending.payload.cc) : undefined;
        const bcc = pending.payload.bcc ? String(pending.payload.bcc) : undefined;
        const attachmentFileId = pending.payload.attachmentFileId
          ? String(pending.payload.attachmentFileId)
          : undefined;

        const sent = await sendEmail({ to, subject, body, cc, bcc, attachmentFileId });
        resultData = sent;
        const attachNote = sent.attachedFilename ? `\n📎 Anexo: ${sent.attachedFilename}` : '';
        message = `✅ E-mail enviado com sucesso para *${to}*!\nAssunto: ${subject}${attachNote}`;
        break;
      }

      case 'delete_email': {
        const messageId = String(pending.payload.messageId ?? '');
        const permanent = Boolean(pending.payload.permanent);
        resultData = await deleteOrTrashEmail({ messageId, permanent });
        message = permanent
          ? `✅ E-mail excluído permanentemente.\n${pending.summary}`
          : `✅ E-mail movido para a lixeira do Gmail.\n${pending.summary}`;
        break;
      }

      case 'delete_emails_bulk': {
        const messageIds = Array.isArray(pending.payload.messageIds)
          ? pending.payload.messageIds.map((id) => String(id))
          : [];
        const permanent = Boolean(pending.payload.permanent);
        const res = await bulkDeleteOrTrashEmails({ messageIds, permanent });
        resultData = res;
        message = permanent
          ? `✅ *${res.count} e-mails* excluídos permanentemente.\n${pending.summary}`
          : `✅ *${res.count} e-mails* movidos para a lixeira do Gmail em lote.\n${pending.summary}`;
        break;
      }

      case 'delete_drive_file': {
        const fileId = String(pending.payload.fileId ?? '');
        const permanent = Boolean(pending.payload.permanent);
        resultData = await deleteDriveFile({ fileId, permanent });
        message = permanent
          ? `✅ Arquivo excluído permanentemente do Google Drive.\n${pending.summary}`
          : `✅ Arquivo movido para a lixeira do Google Drive.\n${pending.summary}`;
        break;
      }

      default:
        throw new Error(`Tipo de ação protegida não suportado: ${String(pending.action_type)}`);
    }

    await updatePendingConfirmationStatus({
      id: pending.id,
      status: 'confirmed',
      resultSummary: message,
    });

    await recordAuditLog({
      phoneNumber: params.phoneNumber,
      toolName: pending.action_type,
      argumentsObj: pending.payload,
      status: 'success',
      resultSummary: message,
    });

    return { ok: true, message, data: resultData };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error({ err, pendingId: pending.id }, 'Erro ao executar ação confirmada');

    await updatePendingConfirmationStatus({
      id: pending.id,
      status: 'failed',
      resultSummary: errMsg,
    });

    await recordAuditLog({
      phoneNumber: params.phoneNumber,
      toolName: pending.action_type,
      argumentsObj: pending.payload,
      status: 'error',
      resultSummary: errMsg,
    });

    return {
      ok: false,
      message: `❌ Não foi possível concluir a ação confirmada: ${errMsg}`,
    };
  }
}

export async function cancelPendingConfirmation(params: {
  phoneNumber: string;
  codeOrId?: string;
}): Promise<{ ok: boolean; message: string }> {
  const pending = await findPendingConfirmationByCodeOrId(params.phoneNumber, params.codeOrId);
  if (!pending) {
    return {
      ok: false,
      message: 'Não havia nenhuma ação pendente para cancelar.',
    };
  }

  await updatePendingConfirmationStatus({
    id: pending.id,
    status: 'cancelled',
    resultSummary: 'Cancelado pelo usuário',
  });

  await recordAuditLog({
    phoneNumber: params.phoneNumber,
    toolName: pending.action_type,
    argumentsObj: pending.payload,
    status: 'blocked',
    resultSummary: `Cancelado pelo usuário [${pending.short_code}]`,
  });

  return {
    ok: true,
    message: `🛑 Ação cancelada (${pending.short_code}). Nada foi alterado ou enviado.`,
  };
}

/**
 * Interceptador determinístico no webhook: se o usuário responder apenas "sim"/"não"
 * enquanto houver uma ação pendente, executa/cancela diretamente sem risco de alucinação.
 */
export async function tryHandleDirectConfirmation(
  phoneNumber: string,
  text: string
): Promise<{ handled: boolean; reply?: string }> {
  const decision = parseDirectConfirmationReply(text);
  if (decision.intent === 'none') {
    return { handled: false };
  }

  const active = await listActivePendingConfirmations(phoneNumber);
  if (active.length === 0) {
    return { handled: false };
  }

  // Execução ou cancelamento em lote ("sim todos" / "cancelar todos")
  if (decision.all) {
    if (decision.intent === 'confirm') {
      const results: string[] = [];
      for (const item of active) {
        const res = await executePendingConfirmation({
          phoneNumber,
          codeOrId: item.id,
        });
        results.push(res.message);
      }
      return {
        handled: true,
        reply: `✅ *${active.length} ações processadas:*\n\n${results.join('\n\n')}`,
      };
    }

    for (const item of active) {
      await cancelPendingConfirmation({
        phoneNumber,
        codeOrId: item.id,
      });
    }
    return {
      handled: true,
      reply: `🛑 Todas as ${active.length} ações pendentes foram canceladas. Nada foi alterado ou enviado.`,
    };
  }

  // Se houver múltiplas confirmações e o usuário não informou o código, lista para ele escolher
  if (active.length > 1 && !decision.code) {
    const lines = active.map((p) => `• *${p.short_code}* — ${p.summary}`);
    return {
      handled: true,
      reply:
        `Você tem ${active.length} ações aguardando confirmação:\n\n` +
        `${lines.join('\n')}\n\n` +
        `Responda com *"sim todos"* / *"cancelar todos"*, ou informe um código específico (ex: _sim ${active[0]!.short_code}_).`,
    };
  }

  if (decision.intent === 'confirm') {
    const res = await executePendingConfirmation({
      phoneNumber,
      codeOrId: decision.code,
    });
    return { handled: true, reply: res.message };
  }

  const res = await cancelPendingConfirmation({
    phoneNumber,
    codeOrId: decision.code,
  });
  return { handled: true, reply: res.message };
}
