import { Type, type FunctionDeclaration } from '@google/genai';
import {
  checkCalendarAvailability,
  createCalendarEvent,
  getCalendarEventById,
  listCalendarEvents,
  updateCalendarEvent,
} from '../google/calendar.js';
import {
  archiveEmail,
  createEmailDraft,
  listEmails,
  markEmailAsRead,
  readEmail,
  searchEmailsForBulkAction,
} from '../google/gmail.js';
import {
  appendToGoogleDoc,
  createGoogleDoc,
  readGoogleDoc,
} from '../google/docs.js';
import {
  createDriveTextFile,
  findOrCreateDriveFolder,
  getDriveFileMetadata,
  moveDriveFileToFolder,
  searchDriveFiles,
} from '../google/drive.js';
import {
  cancelPendingConfirmation,
  executePendingConfirmation,
  requestActionConfirmation,
} from '../confirmations.js';
import {
  listActivePendingConfirmations,
  recordAuditLog,
} from '../supabase/repositories.js';
import { logger } from '../../utils/logger.js';

export const AGENT_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  // ======================== GOOGLE CALENDAR ========================
  {
    name: 'list_calendar_events',
    description:
      'Lista compromissos do Google Calendar em um intervalo de datas ISO-8601. Cada evento retorna sua categoria: Compromisso Profissional (Fidus Connect) ou Compromisso Pessoal.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startIso: {
          type: Type.STRING,
          description: 'Data/hora inicial em ISO-8601 com offset (ex: 2026-12-09T00:00:00-03:00).',
        },
        endIso: {
          type: Type.STRING,
          description: 'Data/hora final em ISO-8601 com offset (ex: 2026-12-09T23:59:59-03:00).',
        },
        category: {
          type: Type.STRING,
          description: 'Opcional: filtrar por "profissional" ou "pessoal".',
        },
        query: {
          type: Type.STRING,
          description: 'Opcional: termo de busca livre no título ou descrição.',
        },
      },
      required: ['startIso', 'endIso'],
    },
  },
  {
    name: 'check_calendar_availability',
    description: 'Verifica se há conflitos na agenda em um intervalo de horário específico.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        startIso: { type: Type.STRING, description: 'Início ISO-8601 com offset.' },
        endIso: { type: Type.STRING, description: 'Fim ISO-8601 com offset.' },
      },
      required: ['startIso', 'endIso'],
    },
  },
  {
    name: 'create_calendar_event',
    description:
      'Cria um novo compromisso no Google Calendar, classificando obrigatoriamente como "profissional" (Fidus Connect: reuniões, clientes, negócios) ou "pessoal".',
    parameters: {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING, description: 'Título do compromisso (sem prefixo; o sistema aplica [Profissional] ou [Pessoal]).' },
        startIso: { type: Type.STRING, description: 'Data/hora de início ISO-8601 com offset.' },
        endIso: { type: Type.STRING, description: 'Data/hora de término ISO-8601 com offset.' },
        category: {
          type: Type.STRING,
          description: 'Obrigatório: "profissional" (relacionado à Fidus Connect) ou "pessoal".',
        },
        description: { type: Type.STRING, description: 'Descrição ou pauta do compromisso.' },
        location: { type: Type.STRING, description: 'Local físico ou endereço.' },
        attendees: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Lista opcional de e-mails dos convidados.',
        },
        createMeetLink: {
          type: Type.BOOLEAN,
          description: 'Se true, cria automaticamente um link do Google Meet.',
        },
      },
      required: ['summary', 'startIso', 'endIso', 'category'],
    },
  },
  {
    name: 'update_calendar_event',
    description: 'Edita um compromisso existente no Google Calendar pelo eventId.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        eventId: { type: Type.STRING, description: 'ID do evento retornado por list_calendar_events.' },
        summary: { type: Type.STRING, description: 'Novo título (opcional).' },
        startIso: { type: Type.STRING, description: 'Novo horário de início ISO-8601 (opcional).' },
        endIso: { type: Type.STRING, description: 'Novo horário de término ISO-8601 (opcional).' },
        category: { type: Type.STRING, description: 'Nova categoria: "profissional" ou "pessoal" (opcional).' },
        description: { type: Type.STRING, description: 'Nova descrição (opcional).' },
        location: { type: Type.STRING, description: 'Novo local (opcional).' },
        attendees: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Nova lista de e-mails de convidados (opcional).',
        },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'delete_calendar_event',
    description:
      'AÇÃO PROTEGIDA: solicita confirmação explícita do usuário antes de excluir um compromisso do Google Calendar.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        eventId: { type: Type.STRING, description: 'ID do evento a excluir.' },
      },
      required: ['eventId'],
    },
  },

  // ======================== GMAIL ========================
  {
    name: 'list_emails',
    description: 'Lista ou pesquisa e-mails na caixa do Gmail.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Termo de busca Gmail (ex: "from:cliente@empresa.com", "Fidus Connect", "newer_than:7d").',
        },
        unreadOnly: {
          type: Type.BOOLEAN,
          description: 'Se true, lista apenas e-mails não lidos.',
        },
        maxResults: {
          type: Type.INTEGER,
          description: 'Quantidade máxima de resultados (padrão 10, máx 25).',
        },
      },
    },
  },
  {
    name: 'read_email',
    description: 'Lê o conteúdo completo, cabeçalhos e anexos de um e-mail específico pelo messageId.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        messageId: { type: Type.STRING, description: 'ID do e-mail obtido em list_emails.' },
      },
      required: ['messageId'],
    },
  },
  {
    name: 'create_email_draft',
    description:
      'Cria um rascunho de e-mail no Gmail (sem enviar). Pode anexar um Google Doc ou arquivo do Drive via attachmentFileId.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        to: { type: Type.STRING, description: 'E-mail(s) de destino.' },
        subject: { type: Type.STRING, description: 'Assunto do e-mail.' },
        body: { type: Type.STRING, description: 'Corpo do e-mail em texto simples.' },
        cc: { type: Type.STRING, description: 'Opcional: e-mails em cópia (Cc).' },
        attachmentFileId: {
          type: Type.STRING,
          description: 'Opcional: ID de um Google Doc (exportado como PDF) ou arquivo do Google Drive para anexar.',
        },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'send_email',
    description:
      'AÇÃO PROTEGIDA: prepara envio de e-mail via Gmail (opcionalmente anexando um Google Doc como PDF ou arquivo do Drive) e solicita confirmação explícita do usuário antes de disparar.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        to: { type: Type.STRING, description: 'E-mail(s) do(s) destinatário(s).' },
        subject: { type: Type.STRING, description: 'Assunto do e-mail.' },
        body: { type: Type.STRING, description: 'Corpo do e-mail.' },
        cc: { type: Type.STRING, description: 'Opcional: cópia (Cc).' },
        bcc: { type: Type.STRING, description: 'Opcional: cópia oculta (Bcc).' },
        attachmentFileId: {
          type: Type.STRING,
          description: 'Opcional: documentId de um Google Doc (anexado como PDF) ou fileId do Google Drive.',
        },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'delete_email',
    description:
      'AÇÃO PROTEGIDA: solicita confirmação explícita antes de mover UM único e-mail para a lixeira (ou apagar permanentemente). Para apagar VÁRIOS e-mails de uma vez (ex: de um remetente ou período), use SEMPRE delete_emails_bulk.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        messageId: { type: Type.STRING, description: 'ID do e-mail a apagar.' },
        permanent: {
          type: Type.BOOLEAN,
          description: 'False (padrão) move para lixeira; true exclui permanentemente.',
        },
      },
      required: ['messageId'],
    },
  },
  {
    name: 'delete_emails_bulk',
    description:
      'AÇÃO PROTEGIDA EM LOTE: busca até 100 e-mails por query Gmail (ex: "from:recargapay newer_than:30d") e cria UMA ÚNICA confirmação para mover todos para a lixeira de uma só vez. USE SEMPRE esta ferramenta quando o usuário pedir para apagar vários e-mails, limpar um remetente ou apagar e-mails de um período.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description:
            'Query de busca Gmail (ex: "RecargaPay newer_than:30d", "from:newsletter@site.com", "category:promotions older_than:30d").',
        },
        maxResults: {
          type: Type.INTEGER,
          description: 'Máximo de e-mails a incluir no lote (padrão 100, máximo 100).',
        },
        permanent: {
          type: Type.BOOLEAN,
          description: 'False (padrão) move para lixeira; true exclui permanentemente.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'manage_email_status',
    description: 'Marca um e-mail como lido ou arquiva na caixa do Gmail.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        messageId: { type: Type.STRING, description: 'ID do e-mail.' },
        action: {
          type: Type.STRING,
          description: '"mark_read" ou "archive".',
        },
      },
      required: ['messageId', 'action'],
    },
  },

  // ======================== GOOGLE DOCS ========================
  {
    name: 'create_google_doc',
    description:
      'Cria um novo documento no Google Docs com título e conteúdo, podendo guardá-lo diretamente em uma pasta do Google Drive (ex: "Fidus Connect" ou "Pessoal").',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Título do documento.' },
        content: { type: Type.STRING, description: 'Conteúdo completo do documento.' },
        folderName: {
          type: Type.STRING,
          description: 'Opcional: nome da pasta no Google Drive onde salvar (cria se não existir).',
        },
        folderId: {
          type: Type.STRING,
          description: 'Opcional: ID da pasta no Google Drive.',
        },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'read_google_doc',
    description: 'Lê o título e conteúdo de texto de um documento do Google Docs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        documentId: { type: Type.STRING, description: 'ID do documento no Google Docs.' },
      },
      required: ['documentId'],
    },
  },
  {
    name: 'append_to_google_doc',
    description: 'Adiciona texto ao final de um documento existente no Google Docs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        documentId: { type: Type.STRING, description: 'ID do documento no Google Docs.' },
        text: { type: Type.STRING, description: 'Texto a acrescentar ao documento.' },
      },
      required: ['documentId', 'text'],
    },
  },

  // ======================== GOOGLE DRIVE ========================
  {
    name: 'search_drive_files',
    description: 'Pesquisa arquivos e pastas no Google Drive.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Nome ou termo dentro do arquivo.' },
        folderId: { type: Type.STRING, description: 'Opcional: listar dentro de uma pasta específica.' },
        maxResults: { type: Type.INTEGER, description: 'Limite de resultados (padrão 15).' },
      },
    },
  },
  {
    name: 'create_drive_folder',
    description: 'Encontra ou cria uma pasta no Google Drive.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Nome da pasta (ex: "Fidus Connect", "Contratos", "Pessoal").' },
        parentFolderId: { type: Type.STRING, description: 'Opcional: ID da pasta pai.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'create_drive_text_file',
    description: 'Cria um arquivo de texto, markdown ou CSV no Google Drive.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Nome do arquivo com extensão (ex: resumo.txt, lista.csv).' },
        content: { type: Type.STRING, description: 'Conteúdo do arquivo.' },
        mimeType: { type: Type.STRING, description: 'MIME type (padrão text/plain).' },
        folderName: { type: Type.STRING, description: 'Opcional: pasta no Drive onde salvar.' },
      },
      required: ['name', 'content'],
    },
  },
  {
    name: 'move_drive_file',
    description: 'Move ou guarda um arquivo/Google Doc em uma pasta do Google Drive.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fileId: { type: Type.STRING, description: 'ID do arquivo ou Google Doc.' },
        targetFolderId: { type: Type.STRING, description: 'ID da pasta de destino (opcional se informar targetFolderName).' },
        targetFolderName: { type: Type.STRING, description: 'Nome da pasta de destino (cria se não existir).' },
      },
      required: ['fileId'],
    },
  },
  {
    name: 'delete_drive_file',
    description:
      'AÇÃO PROTEGIDA: solicita confirmação explícita antes de mover um arquivo do Google Drive para a lixeira (ou excluir permanentemente).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fileId: { type: Type.STRING, description: 'ID do arquivo no Google Drive.' },
        permanent: { type: Type.BOOLEAN, description: 'False (padrão) envia para lixeira; true exclui permanentemente.' },
      },
      required: ['fileId'],
    },
  },

  // ======================== CONFIRMAÇÕES PENDENTES ========================
  {
    name: 'list_pending_confirmations',
    description: 'Lista todas as ações protegidas que estão aguardando confirmação do usuário.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'confirm_pending_action',
    description:
      'Executa uma ação pendente SOMENTE depois que o usuário confirmou explicitamente na conversa.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        code: {
          type: Type.STRING,
          description: 'Código curto da confirmação (ex: A1B2). Opcional se houver apenas uma pendente.',
        },
      },
    },
  },
  {
    name: 'cancel_pending_action',
    description: 'Cancela uma ação pendente quando o usuário recusa ou desiste.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        code: {
          type: Type.STRING,
          description: 'Código curto da confirmação (opcional se houver apenas uma pendente).',
        },
      },
    },
  },
];

export async function executeAgentTool(
  toolName: string,
  args: Record<string, unknown>,
  context: { phoneNumber: string }
): Promise<Record<string, unknown>> {
  const { phoneNumber } = context;
  const startedAt = Date.now();
  logger.info({ toolName, phoneNumber }, 'Executando ferramenta do assessor');

  const logDone = (extra?: Record<string, unknown>) => {
    logger.info(
      { toolName, durationMs: Date.now() - startedAt, ...extra },
      'Ferramenta concluída'
    );
  };

  try {
    switch (toolName) {
      // -------------------- CALENDAR --------------------
      case 'list_calendar_events': {
        const events = await listCalendarEvents({
          startIso: String(args.startIso),
          endIso: String(args.endIso),
          category: args.category ? String(args.category) : undefined,
          query: args.query ? String(args.query) : undefined,
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: args,
          status: 'success',
          resultSummary: `${events.length} eventos encontrados`,
        });
        logDone({ count: events.length });
        return { ok: true, count: events.length, events };
      }

      case 'check_calendar_availability': {
        const res = await checkCalendarAvailability({
          startIso: String(args.startIso),
          endIso: String(args.endIso),
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: args,
          status: 'success',
          resultSummary: res.available ? 'Horário livre' : `${res.conflicts.length} conflito(s)`,
        });
        logDone({ available: res.available });
        return { ok: true, ...res };
      }

      case 'create_calendar_event': {
        const created = await createCalendarEvent({
          summary: String(args.summary),
          startIso: String(args.startIso),
          endIso: String(args.endIso),
          category: args.category ? String(args.category) : undefined,
          description: args.description ? String(args.description) : undefined,
          location: args.location ? String(args.location) : undefined,
          attendees: Array.isArray(args.attendees)
            ? args.attendees.map((a) => String(a))
            : undefined,
          createMeetLink: Boolean(args.createMeetLink),
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: args,
          status: 'success',
          resultSummary: `Criado: ${created.summary} (${created.categoryLabel})`,
        });
        logDone();
        return { ok: true, event: created };
      }

      case 'update_calendar_event': {
        const updated = await updateCalendarEvent({
          eventId: String(args.eventId),
          summary: args.summary ? String(args.summary) : undefined,
          startIso: args.startIso ? String(args.startIso) : undefined,
          endIso: args.endIso ? String(args.endIso) : undefined,
          category: args.category ? String(args.category) : undefined,
          description: args.description !== undefined ? String(args.description) : undefined,
          location: args.location !== undefined ? String(args.location) : undefined,
          attendees: Array.isArray(args.attendees)
            ? args.attendees.map((a) => String(a))
            : undefined,
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: args,
          status: 'success',
          resultSummary: `Atualizado: ${updated.summary}`,
        });
        logDone();
        return { ok: true, event: updated };
      }

      case 'delete_calendar_event': {
        const eventId = String(args.eventId);
        const eventInfo = await getCalendarEventById(eventId);
        const summary = `Excluir evento: "${eventInfo.summary}" (${eventInfo.categoryLabel}) em ${eventInfo.startFormatted}`;
        const pending = await requestActionConfirmation({
          phoneNumber,
          actionType: 'delete_calendar_event',
          summary,
          payload: { eventId, summary: eventInfo.summary, startFormatted: eventInfo.startFormatted },
        });
        return {
          status: 'pending_confirmation',
          code: pending.short_code,
          summary,
          instruction:
            'Ação NÃO executada ainda. Mostre os detalhes acima e peça confirmação explícita ("sim" ou "não").',
        };
      }

      // -------------------- GMAIL --------------------
      case 'list_emails': {
        const emails = await listEmails({
          query: args.query ? String(args.query) : undefined,
          unreadOnly: Boolean(args.unreadOnly),
          maxResults: args.maxResults ? Number(args.maxResults) : undefined,
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: args,
          status: 'success',
          resultSummary: `${emails.length} e-mails listados`,
        });
        logDone({ count: emails.length });
        return { ok: true, count: emails.length, emails };
      }

      case 'read_email': {
        const email = await readEmail(String(args.messageId));
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: args,
          status: 'success',
          resultSummary: `Lido: ${email.subject}`,
        });
        logDone();
        return { ok: true, email };
      }

      case 'create_email_draft': {
        const draft = await createEmailDraft({
          to: String(args.to),
          subject: String(args.subject),
          body: String(args.body),
          cc: args.cc ? String(args.cc) : undefined,
          attachmentFileId: args.attachmentFileId ? String(args.attachmentFileId) : undefined,
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: { to: args.to, subject: args.subject },
          status: 'success',
          resultSummary: `Rascunho criado: ${draft.draftId}`,
        });
        logDone();
        return { ok: true, draft };
      }

      case 'send_email': {
        const to = String(args.to);
        const subject = String(args.subject);
        const body = String(args.body);
        const cc = args.cc ? String(args.cc) : undefined;
        const bcc = args.bcc ? String(args.bcc) : undefined;
        const attachmentFileId = args.attachmentFileId ? String(args.attachmentFileId) : undefined;

        let attachmentName: string | undefined;
        if (attachmentFileId) {
          const fileMeta = await getDriveFileMetadata(attachmentFileId);
          attachmentName = fileMeta.name;
        }

        const preview = body.length > 220 ? `${body.slice(0, 220)}...` : body;
        const summary =
          `Enviar e-mail para ${to} | Assunto: "${subject}"` +
          (attachmentName ? ` | Anexo: ${attachmentName} (PDF/arquivo)` : '');

        const pending = await requestActionConfirmation({
          phoneNumber,
          actionType: 'send_email',
          summary,
          payload: { to, subject, body, cc, bcc, attachmentFileId, attachmentName },
        });

        return {
          status: 'pending_confirmation',
          code: pending.short_code,
          to,
          cc,
          subject,
          bodyPreview: preview,
          attachmentName,
          instruction:
            'E-mail NÃO enviado ainda. Apresente destinatário, assunto, resumo do texto e anexo (se houver) e peça confirmação ("sim" ou "não").',
        };
      }

      case 'delete_email': {
        const messageId = String(args.messageId);
        const permanent = Boolean(args.permanent);
        const email = await readEmail(messageId);
        const mode = permanent ? 'excluir PERMANENTEMENTE' : 'mover para a lixeira';
        const summary = `${mode} o e-mail "${email.subject}" de ${email.from}`;
        const pending = await requestActionConfirmation({
          phoneNumber,
          actionType: 'delete_email',
          summary,
          payload: { messageId, permanent, subject: email.subject, from: email.from },
        });
        return {
          status: 'pending_confirmation',
          code: pending.short_code,
          summary,
          instruction:
            'E-mail NÃO apagado ainda. Peça confirmação explícita do usuário antes de executar.',
        };
      }

      case 'delete_emails_bulk': {
        const query = String(args.query ?? '').trim();
        const permanent = Boolean(args.permanent);
        const maxResults = args.maxResults ? Number(args.maxResults) : 100;

        if (!query) {
          return { ok: false, error: 'Informe uma query de busca Gmail para exclusão em lote.' };
        }

        const found = await searchEmailsForBulkAction({ query, maxResults });
        if (found.totalFound === 0) {
          return {
            ok: true,
            totalFound: 0,
            message: `Nenhum e-mail encontrado para a busca "${query}".`,
          };
        }

        const mode = permanent ? 'excluir PERMANENTEMENTE' : 'mover para a lixeira';
        const summary = `${mode} ${found.totalFound} e-mail(s) encontrados para "${query}"`;
        const pending = await requestActionConfirmation({
          phoneNumber,
          actionType: 'delete_emails_bulk',
          summary,
          payload: {
            query,
            permanent,
            messageIds: found.messageIds,
            totalFound: found.totalFound,
          },
        });

        return {
          status: 'pending_confirmation',
          code: pending.short_code,
          totalFound: found.totalFound,
          sample: found.sample,
          summary,
          instruction:
            'E-mails NÃO apagados ainda. Mostre a quantidade total, alguns assuntos de exemplo e peça UMA confirmação ("sim" ou "não") para executar todo o lote de uma vez.',
        };
      }

      case 'manage_email_status': {
        const messageId = String(args.messageId);
        const action = String(args.action);
        if (action === 'archive') {
          await archiveEmail(messageId);
        } else {
          await markEmailAsRead(messageId);
        }
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: args,
          status: 'success',
          resultSummary: `E-mail ${messageId}: ${action}`,
        });
        logDone();
        return { ok: true, messageId, action };
      }

      // -------------------- GOOGLE DOCS --------------------
      case 'create_google_doc': {
        const doc = await createGoogleDoc({
          title: String(args.title),
          content: String(args.content),
          folderId: args.folderId ? String(args.folderId) : undefined,
          folderName: args.folderName ? String(args.folderName) : undefined,
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: { title: args.title, folderName: args.folderName },
          status: 'success',
          resultSummary: `Google Doc criado: ${doc.documentId}`,
        });
        logDone();
        return { ok: true, document: doc };
      }

      case 'read_google_doc': {
        const doc = await readGoogleDoc(String(args.documentId));
        logDone();
        return { ok: true, document: doc };
      }

      case 'append_to_google_doc': {
        const res = await appendToGoogleDoc({
          documentId: String(args.documentId),
          text: String(args.text),
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: { documentId: args.documentId },
          status: 'success',
          resultSummary: `Texto adicionado ao doc ${res.documentId}`,
        });
        logDone();
        return { ok: true, ...res };
      }

      // -------------------- GOOGLE DRIVE --------------------
      case 'search_drive_files': {
        const files = await searchDriveFiles({
          query: args.query ? String(args.query) : undefined,
          folderId: args.folderId ? String(args.folderId) : undefined,
          maxResults: args.maxResults ? Number(args.maxResults) : undefined,
        });
        logDone({ count: files.length });
        return { ok: true, count: files.length, files };
      }

      case 'create_drive_folder': {
        const folder = await findOrCreateDriveFolder({
          name: String(args.name),
          parentFolderId: args.parentFolderId ? String(args.parentFolderId) : undefined,
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: args,
          status: 'success',
          resultSummary: `Pasta pronta: ${folder.name} (${folder.id})`,
        });
        logDone();
        return { ok: true, folder };
      }

      case 'create_drive_text_file': {
        const file = await createDriveTextFile({
          name: String(args.name),
          content: String(args.content),
          mimeType: args.mimeType ? String(args.mimeType) : undefined,
          folderName: args.folderName ? String(args.folderName) : undefined,
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: { name: args.name, folderName: args.folderName },
          status: 'success',
          resultSummary: `Arquivo criado no Drive: ${file.name}`,
        });
        logDone();
        return { ok: true, file };
      }

      case 'move_drive_file': {
        const moved = await moveDriveFileToFolder({
          fileId: String(args.fileId),
          targetFolderId: args.targetFolderId ? String(args.targetFolderId) : undefined,
          targetFolderName: args.targetFolderName ? String(args.targetFolderName) : undefined,
        });
        void recordAuditLog({
          phoneNumber,
          toolName,
          argumentsObj: args,
          status: 'success',
          resultSummary: `Arquivo movido: ${moved.name}`,
        });
        logDone();
        return { ok: true, file: moved };
      }

      case 'delete_drive_file': {
        const fileId = String(args.fileId);
        const permanent = Boolean(args.permanent);
        const meta = await getDriveFileMetadata(fileId);
        const mode = permanent ? 'excluir PERMANENTEMENTE' : 'mover para a lixeira';
        const summary = `${mode} o arquivo "${meta.name}" do Google Drive`;
        const pending = await requestActionConfirmation({
          phoneNumber,
          actionType: 'delete_drive_file',
          summary,
          payload: { fileId, permanent, name: meta.name },
        });
        return {
          status: 'pending_confirmation',
          code: pending.short_code,
          summary,
          instruction:
            'Arquivo NÃO excluído ainda. Peça confirmação explícita do usuário ("sim" ou "não").',
        };
      }

      // -------------------- CONFIRMAÇÕES --------------------
      case 'list_pending_confirmations': {
        const pending = await listActivePendingConfirmations(phoneNumber);
        return {
          ok: true,
          count: pending.length,
          pending: pending.map((p) => ({
            code: p.short_code,
            actionType: p.action_type,
            summary: p.summary,
            expiresAt: p.expires_at,
          })),
        };
      }

      case 'confirm_pending_action': {
        return await executePendingConfirmation({
          phoneNumber,
          codeOrId: args.code ? String(args.code) : undefined,
        });
      }

      case 'cancel_pending_action': {
        return await cancelPendingConfirmation({
          phoneNumber,
          codeOrId: args.code ? String(args.code) : undefined,
        });
      }

      default:
        return { ok: false, error: `Ferramenta desconhecida: ${toolName}` };
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.error(
      { err, toolName, durationMs: Date.now() - startedAt },
      'Erro ao executar ferramenta do assessor'
    );
    void recordAuditLog({
      phoneNumber,
      toolName,
      argumentsObj: args,
      status: 'error',
      resultSummary: errMsg,
    });
    return { ok: false, error: errMsg };
  }
}
