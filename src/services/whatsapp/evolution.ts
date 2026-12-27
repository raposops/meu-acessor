import { getEnv, normalizePhoneNumber } from '../../config/env.js';
import { logger } from '../../utils/logger.js';

export interface ParsedEvolutionMessage {
  event: string;
  instance: string;
  messageId: string;
  remoteJid: string;
  senderPhone: string;
  pushName: string | null;
  fromMe: boolean;
  isGroup: boolean;
  mediaType: 'text' | 'audio' | 'image' | 'document' | 'unsupported';
  text: string;
  mimeType?: string;
  inlineBase64?: string;
  rawMessageKey: Record<string, unknown>;
  rawMessageObject: Record<string, unknown>;
}

/**
 * Faz o parse de payloads de webhook da Evolution API (v1 e v2) para eventos messages.upsert.
 */
export function parseEvolutionWebhook(body: unknown): ParsedEvolutionMessage | null {
  if (!body || typeof body !== 'object') return null;
  const payload = body as Record<string, unknown>;

  const eventRaw = String(payload.event ?? '').toLowerCase();
  // Evolution API v2 usa "messages.upsert"; v1 às vezes envia "MESSAGES_UPSERT"
  if (eventRaw !== 'messages.upsert' && eventRaw !== 'messages_upsert') {
    return null;
  }

  const data = payload.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object') return null;

  const key = (data.key ?? {}) as Record<string, unknown>;
  const rawRemoteJid = String(key.remoteJid ?? '');
  const remoteJidAlt = typeof key.remoteJidAlt === 'string' ? key.remoteJidAlt : '';
  const remoteJid = rawRemoteJid.endsWith('@lid') && remoteJidAlt ? remoteJidAlt : rawRemoteJid;
  const messageId = String(key.id ?? '');
  const fromMe = Boolean(key.fromMe);

  if (!remoteJid || !messageId) return null;

  const isGroup = remoteJid.endsWith('@g.us') || remoteJid.includes('status@broadcast');
  const participant = key.participant ? String(key.participant) : '';
  const participantAlt = typeof key.participantAlt === 'string' ? key.participantAlt : '';
  const effectiveParticipant =
    participant.endsWith('@lid') && participantAlt ? participantAlt : participant;
  const senderPhone = normalizePhoneNumber(
    isGroup && effectiveParticipant ? effectiveParticipant : remoteJid
  );

  const messageObj = (data.message ?? {}) as Record<string, unknown>;
  const pushName = typeof data.pushName === 'string' ? data.pushName : null;
  const instance = String(payload.instance ?? '');

  // Desembrulha mensagens efêmeras ou viewOnce se presentes
  const unwrapped =
    ((messageObj.ephemeralMessage as Record<string, unknown> | undefined)?.message as
      | Record<string, unknown>
      | undefined) ??
    ((messageObj.viewOnceMessage as Record<string, unknown> | undefined)?.message as
      | Record<string, unknown>
      | undefined) ??
    messageObj;

  let mediaType: ParsedEvolutionMessage['mediaType'] = 'unsupported';
  let text = '';
  let mimeType: string | undefined;

  if (typeof unwrapped.conversation === 'string') {
    mediaType = 'text';
    text = unwrapped.conversation;
  } else if (
    unwrapped.extendedTextMessage &&
    typeof (unwrapped.extendedTextMessage as Record<string, unknown>).text === 'string'
  ) {
    mediaType = 'text';
    text = String((unwrapped.extendedTextMessage as Record<string, unknown>).text);
  } else if (unwrapped.audioMessage && typeof unwrapped.audioMessage === 'object') {
    mediaType = 'audio';
    const audio = unwrapped.audioMessage as Record<string, unknown>;
    mimeType = typeof audio.mimetype === 'string' ? audio.mimetype.split(';')[0] : 'audio/ogg';
  } else if (unwrapped.imageMessage && typeof unwrapped.imageMessage === 'object') {
    mediaType = 'image';
    const img = unwrapped.imageMessage as Record<string, unknown>;
    text = typeof img.caption === 'string' ? img.caption : '';
    mimeType = typeof img.mimetype === 'string' ? img.mimetype.split(';')[0] : 'image/jpeg';
  } else if (unwrapped.documentMessage && typeof unwrapped.documentMessage === 'object') {
    mediaType = 'document';
    const doc = unwrapped.documentMessage as Record<string, unknown>;
    text = typeof doc.caption === 'string' ? doc.caption : '';
    mimeType = typeof doc.mimetype === 'string' ? doc.mimetype.split(';')[0] : 'application/pdf';
  }

  // Algumas versões da Evolution API já incluem base64 diretamente em data.message.base64
  const inlineBase64 =
    typeof unwrapped.base64 === 'string'
      ? unwrapped.base64
      : typeof (data as Record<string, unknown>).base64 === 'string'
        ? String((data as Record<string, unknown>).base64)
        : undefined;

  return {
    event: eventRaw,
    instance,
    messageId,
    remoteJid,
    senderPhone,
    pushName,
    fromMe,
    isGroup,
    mediaType,
    text: text.trim(),
    mimeType,
    inlineBase64,
    rawMessageKey: key,
    rawMessageObject: messageObj,
  };
}

/**
 * Converte Markdown padrão (**negrito**, ### Título) para formatação nativa do WhatsApp (*negrito*),
 * preservando blocos de código cercados por ```.
 */
export function formatForWhatsApp(text: string): string {
  const segments = text.split(/(```[\s\S]*?```)/g);
  return segments
    .map((seg, idx) => {
      // Blocos de código ficam intactos
      if (idx % 2 === 1) return seg;
      return seg
        .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
        .replace(/\*\*(.+?)\*\*/g, '*$1*')
        .replace(/^---+\s*$/gm, '────────────');
    })
    .join('');
}

/**
 * Divide mensagens longas em blocos adequados ao limite visual do WhatsApp.
 */
export function splitWhatsAppMessage(text: string, maxLength = 3800): string[] {
  const trimmed = formatForWhatsApp(text).trim();
  if (trimmed.length <= maxLength) return [trimmed];

  const chunks: string[] = [];
  let remaining = trimmed;

  while (remaining.length > maxLength) {
    let splitIndex = remaining.lastIndexOf('\n\n', maxLength);
    if (splitIndex < maxLength * 0.4) {
      splitIndex = remaining.lastIndexOf('\n', maxLength);
    }
    if (splitIndex < maxLength * 0.4) {
      splitIndex = remaining.lastIndexOf(' ', maxLength);
    }
    if (splitIndex <= 0) {
      splitIndex = maxLength;
    }

    chunks.push(remaining.slice(0, splitIndex).trim());
    remaining = remaining.slice(splitIndex).trim();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }

  return chunks;
}

/**
 * Cliente HTTP para a Evolution API (v2).
 */
export class EvolutionApiClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly instanceName: string;

  constructor(config?: { baseUrl?: string; apiKey?: string; instanceName?: string }) {
    const env = getEnv();
    this.baseUrl = (config?.baseUrl ?? env.EVOLUTION_API_URL).replace(/\/+$/, '');
    this.apiKey = config?.apiKey ?? env.EVOLUTION_API_KEY;
    this.instanceName = config?.instanceName ?? env.EVOLUTION_INSTANCE_NAME;
  }

  private async request<T>(
    path: string,
    body: Record<string, unknown>,
    timeoutMs = 15000
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: this.apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`Evolution API erro ${response.status} em ${path}: ${errorText.slice(0, 300)}`);
    }

    return (await response.json().catch(() => ({}))) as T;
  }

  async sendText(number: string, text: string): Promise<string[]> {
    const cleanNumber = normalizePhoneNumber(number);
    const chunks = splitWhatsAppMessage(text);
    const sentIds: string[] = [];

    for (const chunk of chunks) {
      const resp = await this.request<{ key?: { id?: string } }>(
        `/message/sendText/${encodeURIComponent(this.instanceName)}`,
        {
          number: cleanNumber,
          text: chunk,
        }
      );
      if (resp?.key?.id) {
        sentIds.push(resp.key.id);
      }
    }

    return sentIds;
  }

  async sendTypingPresence(number: string, durationMs = 4500): Promise<void> {
    try {
      const cleanNumber = normalizePhoneNumber(number);
      await this.request(
        `/chat/sendPresence/${encodeURIComponent(this.instanceName)}`,
        {
          number: cleanNumber,
          presence: 'composing',
          delay: durationMs,
        },
        durationMs + 5000
      );
    } catch (err) {
      logger.debug({ err }, 'Falha não crítica ao enviar presença de digitação');
    }
  }

  /**
   * Inicia indicador contínuo de "digitando..." em background (sem bloquear o fluxo)
   * e retorna uma função para encerrar o loop assim que a resposta estiver pronta.
   */
  startTypingLoop(number: string, intervalMs = 4500): () => void {
    let active = true;
    let ticks = 0;
    const maxTicks = 20; // limite de segurança (~90s)

    const sendOnce = () => {
      if (!active) return;
      ticks += 1;
      if (ticks > maxTicks) {
        stop();
        return;
      }
      void this.sendTypingPresence(number, intervalMs);
    };

    const timer = setInterval(sendOnce, intervalMs);
    timer.unref?.();
    sendOnce();

    const stop = () => {
      if (!active) return;
      active = false;
      clearInterval(timer);
    };

    return stop;
  }

  async getBase64FromMediaMessage(
    message: ParsedEvolutionMessage
  ): Promise<{ base64: string; mimeType: string }> {
    if (message.inlineBase64) {
      return {
        base64: message.inlineBase64.replace(/^data:[^;]+;base64,/, ''),
        mimeType: message.mimeType ?? 'audio/ogg',
      };
    }

    const resp = await this.request<{ base64?: string; mimetype?: string }>(
      `/chat/getBase64FromMediaMessage/${encodeURIComponent(this.instanceName)}`,
      {
        message: {
          key: message.rawMessageKey,
          message: message.rawMessageObject,
        },
        convertToMp4: false,
      }
    );

    if (!resp.base64) {
      throw new Error('Evolution API não retornou o conteúdo base64 da mídia.');
    }

    return {
      base64: resp.base64.replace(/^data:[^;]+;base64,/, ''),
      mimeType: (resp.mimetype ?? message.mimeType ?? 'audio/ogg').split(';')[0]!,
    };
  }
}
