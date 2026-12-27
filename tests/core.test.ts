import { describe, expect, it } from 'vitest';
import {
  classifyAppointment,
  formatCategorizedTitle,
  normalizeCategoryInput,
} from '../src/utils/category.js';
import { normalizePhoneNumber, phoneNumbersMatch } from '../src/config/env.js';
import { decryptSecret, encryptSecret } from '../src/utils/crypto.js';
import { parseDirectConfirmationReply } from '../src/services/confirmations.js';
import {
  formatForWhatsApp,
  parseEvolutionWebhook,
  splitWhatsAppMessage,
} from '../src/services/whatsapp/evolution.js';
import {
  buildThinkingConfig,
  normalizeHistoryForGemini,
} from '../src/services/agent/geminiAgent.js';
import { formatDailyBriefingMessage } from '../src/services/scheduler/dailySummary.js';

describe('Classificação de Compromissos (Fidus Connect vs Pessoal)', () => {
  it('classifica compromissos da Fidus Connect como profissional', () => {
    expect(
      classifyAppointment({
        summary: 'Alinhamento Fidus Connect com novo cliente',
        companyName: 'Fidus Connect',
      })
    ).toBe('profissional');

    expect(
      classifyAppointment({
        summary: 'Reunião comercial de proposta',
        companyName: 'Fidus Connect',
      })
    ).toBe('profissional');

    expect(
      classifyAppointment({
        summary: 'Demo do BaseAuto para revenda',
        companyName: 'Fidus Connect',
      })
    ).toBe('profissional');

    expect(
      classifyAppointment({
        summary: 'Gravação de Shorts Poder Investidor',
        companyName: 'Fidus Connect',
      })
    ).toBe('profissional');
  });

  it('classifica compromissos médicos, família, igreja e carros pessoais como pessoal', () => {
    expect(
      classifyAppointment({
        summary: 'Consulta médica com cardiologista',
        companyName: 'Fidus Connect',
      })
    ).toBe('pessoal');

    expect(
      classifyAppointment({
        summary: 'Aniversário da família',
        companyName: 'Fidus Connect',
      })
    ).toBe('pessoal');

    expect(
      classifyAppointment({
        summary: 'Revisão do Lifan X60',
        companyName: 'Fidus Connect',
      })
    ).toBe('pessoal');

    expect(
      classifyAppointment({
        summary: 'Culto de domingo na igreja',
        companyName: 'Fidus Connect',
      })
    ).toBe('pessoal');
  });

  it('respeita categoria explícita e formata título sem duplicar prefixo', () => {
    expect(normalizeCategoryInput('Compromisso Profissional')).toBe('profissional');
    expect(normalizeCategoryInput('Compromisso Pessoal')).toBe('pessoal');

    expect(formatCategorizedTitle('Reunião Fidus Connect', 'profissional')).toBe(
      '[Profissional] Reunião Fidus Connect'
    );
    expect(formatCategorizedTitle('[Profissional] Reunião Fidus Connect', 'profissional')).toBe(
      '[Profissional] Reunião Fidus Connect'
    );
    expect(formatCategorizedTitle('[Profissional] Dentista', 'pessoal')).toBe(
      '[Pessoal] Dentista'
    );
  });
});

describe('Segurança de Números WhatsApp e Criptografia', () => {
  it('normaliza JIDs e compara números brasileiros com/sem 9º dígito', () => {
    expect(normalizePhoneNumber('5511988887777@s.whatsapp.net')).toBe('5511988887777');
    expect(phoneNumbersMatch('5511988887777@s.whatsapp.net', '551188887777')).toBe(true);
    expect(phoneNumbersMatch('5511988887777', '5521988887777')).toBe(false);
  });

  it('criptografa e descriptografa tokens OAuth com AES-256-GCM', () => {
    const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const secret = 'ya29.a0AfH6SMC_super_secret_token';
    const enc = encryptSecret(secret, key);
    expect(enc.encrypted).toBe(true);
    expect(enc.value).not.toContain(secret);
    expect(decryptSecret(enc.value, enc.encrypted, key)).toBe(secret);
  });
});

describe('Confirmações Explícitas (Human-in-the-Loop)', () => {
  it('reconhece respostas curtas de confirmação e cancelamento', () => {
    expect(parseDirectConfirmationReply('sim')).toEqual({ intent: 'confirm', code: undefined });
    expect(parseDirectConfirmationReply('sim todos')).toEqual({ intent: 'confirm', all: true });
    expect(parseDirectConfirmationReply('pode apagar todas')).toEqual({ intent: 'confirm', all: true });
    expect(parseDirectConfirmationReply('cancelar tudo')).toEqual({ intent: 'cancel', all: true });
    expect(parseDirectConfirmationReply('Confirmo A1B2!')).toEqual({
      intent: 'confirm',
      code: 'A1B2',
    });
    expect(parseDirectConfirmationReply('pode enviar')).toEqual({
      intent: 'confirm',
      code: undefined,
    });
    expect(parseDirectConfirmationReply('não')).toEqual({ intent: 'cancel', code: undefined });
    expect(parseDirectConfirmationReply('cancelar FF10')).toEqual({
      intent: 'cancel',
      code: 'FF10',
    });
    expect(parseDirectConfirmationReply('sim, mas antes muda o assunto para Proposta 2')).toEqual({
      intent: 'none',
    });
  });
});

describe('Evolution API Webhook & Mensagens', () => {
  it('faz parse de mensagem de texto e mensagem de áudio', () => {
    const textMsg = parseEvolutionWebhook({
      event: 'messages.upsert',
      instance: 'meu-assessor',
      data: {
        key: {
          remoteJid: '5511999998888@s.whatsapp.net',
          fromMe: false,
          id: 'MSG123',
        },
        pushName: 'Usuário',
        message: {
          conversation: 'Quais reuniões tenho hoje?',
        },
      },
    });

    expect(textMsg).not.toBeNull();
    expect(textMsg?.mediaType).toBe('text');
    expect(textMsg?.senderPhone).toBe('5511999998888');
    expect(textMsg?.text).toBe('Quais reuniões tenho hoje?');

    const audioMsg = parseEvolutionWebhook({
      event: 'messages.upsert',
      instance: 'meu-assessor',
      data: {
        key: {
          remoteJid: '5511999998888@s.whatsapp.net',
          fromMe: false,
          id: 'AUD456',
        },
        message: {
          audioMessage: {
            mimetype: 'audio/ogg; codecs=opus',
          },
        },
      },
    });

    expect(audioMsg?.mediaType).toBe('audio');
    expect(audioMsg?.mimeType).toBe('audio/ogg');
  });

  it('divide mensagens muito longas preservando quebras', () => {
    const longText = Array.from({ length: 120 }, (_, i) => `Linha de exemplo número ${i + 1}`).join('\n');
    const chunks = splitWhatsAppMessage(longText, 500);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(500);
    }
  });
  it('converte Markdown padrão para formatação nativa do WhatsApp preservando blocos de código', () => {
    const input = '### Título\nTexto com **negrito** e ```**codigo**```';
    const formatted = formatForWhatsApp(input);
    expect(formatted).toBe('*Título*\nTexto com *negrito* e ```**codigo**```');
  });

  it('normaliza histórico do Supabase garantindo alternância estrita user/model para o Gemini', () => {
    const normalized = normalizeHistoryForGemini([
      { id: '0', phone_number: '1', role: 'assistant', content: 'solta', whatsapp_message_id: null, media_type: 'text', created_at: '' },
      { id: '1', phone_number: '1', role: 'user', content: 'pergunta 1', whatsapp_message_id: null, media_type: 'text', created_at: '' },
      { id: '2', phone_number: '1', role: 'user', content: 'pergunta 2', whatsapp_message_id: null, media_type: 'text', created_at: '' },
      { id: '3', phone_number: '1', role: 'assistant', content: 'resposta 1', whatsapp_message_id: null, media_type: 'text', created_at: '' },
      { id: '4', phone_number: '1', role: 'user', content: 'Sim (falhou antes)', whatsapp_message_id: null, media_type: 'text', created_at: '' },
    ]);

    expect(normalized).toHaveLength(2);
    expect(normalized[0]?.role).toBe('user');
    expect(normalized[0]?.parts?.[0]?.text).toContain('pergunta 1');
    expect(normalized[0]?.parts?.[0]?.text).toContain('pergunta 2');
    expect(normalized[1]?.role).toBe('model');
    expect(normalized[1]?.parts?.[0]?.text).toBe('resposta 1');
  });

  it('compacta mensagens antigas longas no histórico mantendo turnos recentes intactos', () => {
    const veryLong = 'A'.repeat(2500);
    const normalized = normalizeHistoryForGemini([
      { id: '1', phone_number: '1', role: 'user', content: 'resumo antigo', whatsapp_message_id: null, media_type: 'text', created_at: '' },
      { id: '2', phone_number: '1', role: 'assistant', content: veryLong, whatsapp_message_id: null, media_type: 'text', created_at: '' },
      { id: '3', phone_number: '1', role: 'user', content: 'turno recente 1', whatsapp_message_id: null, media_type: 'text', created_at: '' },
      { id: '4', phone_number: '1', role: 'assistant', content: 'ok 1', whatsapp_message_id: null, media_type: 'text', created_at: '' },
      { id: '5', phone_number: '1', role: 'user', content: 'turno recente 2', whatsapp_message_id: null, media_type: 'text', created_at: '' },
      { id: '6', phone_number: '1', role: 'assistant', content: veryLong, whatsapp_message_id: null, media_type: 'text', created_at: '' },
    ]);

    expect(normalized).toHaveLength(6);
    expect(normalized[1]?.parts?.[0]?.text).toContain('[truncado]');
    expect((normalized[1]?.parts?.[0]?.text ?? '').length).toBeLessThan(1300);
    expect(normalized[5]?.parts?.[0]?.text).toBe(veryLong);
  });

  it('configura thinkingConfig compatível por família de modelo Gemini', () => {
    expect(buildThinkingConfig('gemini-3.5-flash', 'minimal')).toEqual({
      thinkingLevel: 'MINIMAL',
    });
    expect(buildThinkingConfig('gemini-3.1-flash-lite', 'low')).toEqual({
      thinkingLevel: 'LOW',
    });
    expect(buildThinkingConfig('gemini-2.5-flash', 'minimal')).toEqual({
      thinkingBudget: 0,
    });
    expect(buildThinkingConfig('gemini-flash-latest', 'low')).toEqual({
      thinkingBudget: 512,
    });
    expect(buildThinkingConfig('gemini-2.0-flash', 'minimal')).toBeUndefined();
  });
});

describe('Resumo Diário da Agenda', () => {
  it('separa compromissos profissionais (Fidus Connect) e pessoais', () => {
    const message = formatDailyBriefingMessage({
      ownerName: 'Carlos',
      companyName: 'Fidus Connect',
      dateLabel: 'quarta-feira, 09 de dezembro de 2026',
      timeZone: 'America/Sao_Paulo',
      events: [
        {
          id: '1',
          summary: '[Profissional] Reunião comercial Fidus Connect',
          description: null,
          location: null,
          start: '2026-12-09T10:00:00-03:00',
          end: '2026-12-09T11:00:00-03:00',
          startFormatted: '09/12 10:00',
          endFormatted: '09/12 11:00',
          allDay: false,
          category: 'profissional',
          categoryLabel: 'Compromisso Profissional',
          attendees: [],
          meetLink: 'https://meet.google.com/abc-defg-hij',
          htmlLink: null,
        },
        {
          id: '2',
          summary: '[Pessoal] Dentista',
          description: null,
          location: 'Av. Paulista, 1000',
          start: '2026-12-09T18:00:00-03:00',
          end: '2026-12-09T19:00:00-03:00',
          startFormatted: '09/12 18:00',
          endFormatted: '09/12 19:00',
          allDay: false,
          category: 'pessoal',
          categoryLabel: 'Compromisso Pessoal',
          attendees: [],
          meetLink: null,
          htmlLink: null,
        },
      ],
      unreadEmails: [
        {
          id: 'm1',
          threadId: 't1',
          from: 'Cliente VIP <vip@cliente.com>',
          to: 'eu@fidusconnect.com',
          subject: 'Aprovação da proposta',
          date: 'Wed, 9 Dec 2026 07:00:00 -0300',
          snippet: 'Olá, aprovamos...',
          isUnread: true,
        },
      ],
    });

    expect(message).toContain('Compromissos Profissionais (Fidus Connect)');
    expect(message).toContain('Reunião comercial Fidus Connect');
    expect(message).toContain('Compromissos Pessoais');
    expect(message).toContain('Dentista');
    expect(message).toContain('Aprovação da proposta');
  });
});
