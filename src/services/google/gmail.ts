import { google, type gmail_v1 } from 'googleapis';
import { getEnv } from '../../config/env.js';
import { getAuthenticatedGoogleClient } from './auth.js';
import { downloadDriveFileBuffer } from './drive.js';

function appendEmailSignature(body: string): string {
  const sig = getEnv().EMAIL_SIGNATURE;
  if (!sig) return body;
  if (body.includes(sig)) return body;
  return `${body.trimEnd()}\n\n--\n${sig}`;
}

export interface EmailSummary {
  id: string;
  threadId: string | null;
  from: string;
  to: string;
  subject: string;
  date: string;
  snippet: string;
  isUnread: boolean;
}

export interface EmailDetail extends EmailSummary {
  body: string;
  attachments: Array<{ filename: string; mimeType: string; attachmentId: string | null }>;
}

function getHeader(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string): string {
  const lower = name.toLowerCase();
  return headers?.find((h) => h.name?.toLowerCase() === lower)?.value ?? '';
}

function decodeBase64Url(data?: string | null): string {
  if (!data) return '';
  const normalized = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractBodyFromPayload(payload?: gmail_v1.Schema$MessagePart): string {
  if (!payload) return '';

  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }

  if (payload.parts && payload.parts.length > 0) {
    // Prefere text/plain
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        return decodeBase64Url(part.body.data);
      }
    }
    // Recursão para multipart/alternative ou multipart/related
    for (const part of payload.parts) {
      const nested = extractBodyFromPayload(part);
      if (nested) return nested;
    }
  }

  if (payload.mimeType === 'text/html' && payload.body?.data) {
    return stripHtml(decodeBase64Url(payload.body.data));
  }

  if (payload.body?.data) {
    return decodeBase64Url(payload.body.data);
  }

  return '';
}

function extractAttachments(
  payload?: gmail_v1.Schema$MessagePart
): Array<{ filename: string; mimeType: string; attachmentId: string | null }> {
  const result: Array<{ filename: string; mimeType: string; attachmentId: string | null }> = [];
  if (!payload) return result;

  const visit = (part: gmail_v1.Schema$MessagePart): void => {
    if (part.filename && part.filename.length > 0) {
      result.push({
        filename: part.filename,
        mimeType: part.mimeType ?? 'application/octet-stream',
        attachmentId: part.body?.attachmentId ?? null,
      });
    }
    for (const child of part.parts ?? []) {
      visit(child);
    }
  };

  visit(payload);
  return result;
}

function encodeRfc2047Subject(subject: string): string {
  // Garante acentuação correta em UTF-8 no cabeçalho Subject
  return `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`;
}

function buildRawMimeMessage(params: {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
  attachment?: {
    filename: string;
    mimeType: string;
    buffer: Buffer;
  };
}): string {
  const headers: string[] = [
    `To: ${params.to}`,
    `Subject: ${encodeRfc2047Subject(params.subject)}`,
    'MIME-Version: 1.0',
  ];
  if (params.cc?.trim()) headers.push(`Cc: ${params.cc.trim()}`);
  if (params.bcc?.trim()) headers.push(`Bcc: ${params.bcc.trim()}`);

  let rawMessage: string;

  if (params.attachment) {
    const boundary = `fidus_boundary_${Date.now()}`;
    headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);

    const attachmentBase64 = params.attachment.buffer
      .toString('base64')
      .replace(/(.{76})/g, '$1\r\n');

    rawMessage = [
      ...headers,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(params.body, 'utf8').toString('base64'),
      `--${boundary}`,
      `Content-Type: ${params.attachment.mimeType}; name="${params.attachment.filename}"`,
      `Content-Disposition: attachment; filename="${params.attachment.filename}"`,
      'Content-Transfer-Encoding: base64',
      '',
      attachmentBase64,
      `--${boundary}--`,
    ].join('\r\n');
  } else {
    headers.push('Content-Type: text/plain; charset="UTF-8"');
    headers.push('Content-Transfer-Encoding: base64');

    rawMessage = [
      ...headers,
      '',
      Buffer.from(params.body, 'utf8').toString('base64'),
    ].join('\r\n');
  }

  return Buffer.from(rawMessage, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export async function listEmails(params: {
  query?: string;
  maxResults?: number;
  unreadOnly?: boolean;
}): Promise<EmailSummary[]> {
  const auth = await getAuthenticatedGoogleClient();
  const gmail = google.gmail({ version: 'v1', auth });

  const qParts: string[] = [];
  if (params.unreadOnly) qParts.push('is:unread');
  if (params.query?.trim()) qParts.push(params.query.trim());

  const listResp = await gmail.users.messages.list({
    userId: 'me',
    q: qParts.join(' ') || undefined,
    maxResults: Math.min(params.maxResults ?? 10, 25),
  });

  const messages = listResp.data.messages ?? [];
  if (messages.length === 0) return [];

  const details = await Promise.all(
    messages.map(async (m) => {
      const msg = await gmail.users.messages.get({
        userId: 'me',
        id: m.id!,
        format: 'metadata',
        metadataHeaders: ['From', 'To', 'Subject', 'Date'],
      });
      const headers = msg.data.payload?.headers;
      return {
        id: msg.data.id ?? m.id!,
        threadId: msg.data.threadId ?? null,
        from: getHeader(headers, 'From'),
        to: getHeader(headers, 'To'),
        subject: getHeader(headers, 'Subject') || '(Sem assunto)',
        date: getHeader(headers, 'Date'),
        snippet: msg.data.snippet ?? '',
        isUnread: (msg.data.labelIds ?? []).includes('UNREAD'),
      };
    })
  );

  return details;
}

export async function readEmail(messageId: string): Promise<EmailDetail> {
  const auth = await getAuthenticatedGoogleClient();
  const gmail = google.gmail({ version: 'v1', auth });

  const msg = await gmail.users.messages.get({
    userId: 'me',
    id: messageId,
    format: 'full',
  });

  const headers = msg.data.payload?.headers;
  const fullBody = extractBodyFromPayload(msg.data.payload);

  return {
    id: msg.data.id ?? messageId,
    threadId: msg.data.threadId ?? null,
    from: getHeader(headers, 'From'),
    to: getHeader(headers, 'To'),
    subject: getHeader(headers, 'Subject') || '(Sem assunto)',
    date: getHeader(headers, 'Date'),
    snippet: msg.data.snippet ?? '',
    isUnread: (msg.data.labelIds ?? []).includes('UNREAD'),
    body: fullBody.slice(0, 6000),
    attachments: extractAttachments(msg.data.payload),
  };
}

export async function createEmailDraft(params: {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  attachmentFileId?: string;
}): Promise<{ draftId: string; messageId: string | null }> {
  const auth = await getAuthenticatedGoogleClient();
  const gmail = google.gmail({ version: 'v1', auth });

  const attachment = params.attachmentFileId
    ? await downloadDriveFileBuffer(params.attachmentFileId)
    : undefined;

  const raw = buildRawMimeMessage({
    to: params.to,
    subject: params.subject,
    body: appendEmailSignature(params.body),
    cc: params.cc,
    attachment,
  });

  const resp = await gmail.users.drafts.create({
    userId: 'me',
    requestBody: {
      message: { raw },
    },
  });

  return {
    draftId: resp.data.id ?? '',
    messageId: resp.data.message?.id ?? null,
  };
}

export async function sendEmail(params: {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
  attachmentFileId?: string;
}): Promise<{ messageId: string; threadId: string | null; attachedFilename: string | null }> {
  const auth = await getAuthenticatedGoogleClient();
  const gmail = google.gmail({ version: 'v1', auth });

  const attachment = params.attachmentFileId
    ? await downloadDriveFileBuffer(params.attachmentFileId)
    : undefined;

  const raw = buildRawMimeMessage({
    to: params.to,
    subject: params.subject,
    body: appendEmailSignature(params.body),
    cc: params.cc,
    bcc: params.bcc,
    attachment,
  });

  const resp = await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw },
  });

  return {
    messageId: resp.data.id ?? '',
    threadId: resp.data.threadId ?? null,
    attachedFilename: attachment?.filename ?? null,
  };
}

export async function deleteOrTrashEmail(params: {
  messageId: string;
  permanent?: boolean;
}): Promise<{ messageId: string; permanent: boolean }> {
  const auth = await getAuthenticatedGoogleClient();
  const gmail = google.gmail({ version: 'v1', auth });

  if (params.permanent) {
    await gmail.users.messages.delete({
      userId: 'me',
      id: params.messageId,
    });
  } else {
    await gmail.users.messages.trash({
      userId: 'me',
      id: params.messageId,
    });
  }

  return {
    messageId: params.messageId,
    permanent: Boolean(params.permanent),
  };
}

/**
 * Busca até maxResults (padrão 100) IDs de e-mails por query Gmail + prévia dos primeiros itens.
 */
export async function searchEmailsForBulkAction(params: {
  query: string;
  maxResults?: number;
}): Promise<{
  totalFound: number;
  messageIds: string[];
  sample: Array<{ id: string; from: string; subject: string; date: string }>;
}> {
  const auth = await getAuthenticatedGoogleClient();
  const gmail = google.gmail({ version: 'v1', auth });

  const limit = Math.min(Math.max(params.maxResults ?? 100, 1), 100);
  const listResp = await gmail.users.messages.list({
    userId: 'me',
    q: params.query.trim(),
    maxResults: limit,
  });

  const ids = (listResp.data.messages ?? [])
    .map((m) => m.id)
    .filter((id): id is string => Boolean(id));

  const sampleIds = ids.slice(0, 6);
  const sample = await Promise.all(
    sampleIds.map(async (id) => {
      const msg = await gmail.users.messages.get({
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'Date'],
      });
      const headers = msg.data.payload?.headers;
      return {
        id,
        from: getHeader(headers, 'From'),
        subject: getHeader(headers, 'Subject') || '(Sem assunto)',
        date: getHeader(headers, 'Date'),
      };
    })
  );

  return {
    totalFound: ids.length,
    messageIds: ids,
    sample,
  };
}

/**
 * Move vários e-mails para a lixeira (ou exclui permanentemente) em lote com 1 chamada na Gmail API.
 */
export async function bulkDeleteOrTrashEmails(params: {
  messageIds: string[];
  permanent?: boolean;
}): Promise<{ count: number; permanent: boolean }> {
  const uniqueIds = Array.from(new Set(params.messageIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { count: 0, permanent: Boolean(params.permanent) };
  }

  const auth = await getAuthenticatedGoogleClient();
  const gmail = google.gmail({ version: 'v1', auth });

  // Gmail API batchModify / batchDelete aceita até 1000 IDs por chamada
  const chunkSize = 500;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    if (params.permanent) {
      await gmail.users.messages.batchDelete({
        userId: 'me',
        requestBody: { ids: chunk },
      });
    } else {
      await gmail.users.messages.batchModify({
        userId: 'me',
        requestBody: {
          ids: chunk,
          addLabelIds: ['TRASH'],
          removeLabelIds: ['INBOX', 'UNREAD'],
        },
      });
    }
  }

  return {
    count: uniqueIds.length,
    permanent: Boolean(params.permanent),
  };
}

export async function markEmailAsRead(messageId: string): Promise<{ messageId: string }> {
  const auth = await getAuthenticatedGoogleClient();
  const gmail = google.gmail({ version: 'v1', auth });

  await gmail.users.messages.modify({
    userId: 'me',
    id: messageId,
    requestBody: {
      removeLabelIds: ['UNREAD'],
    },
  });

  return { messageId };
}

export async function archiveEmail(messageId: string): Promise<{ messageId: string }> {
  const auth = await getAuthenticatedGoogleClient();
  const gmail = google.gmail({ version: 'v1', auth });

  await gmail.users.messages.modify({
    userId: 'me',
    id: messageId,
    requestBody: {
      removeLabelIds: ['INBOX'],
    },
  });

  return { messageId };
}
