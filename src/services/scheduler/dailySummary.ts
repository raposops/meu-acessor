import cron, { type ScheduledTask } from 'node-cron';
import { getEnv, getPrimaryOwnerPhone } from '../../config/env.js';
import { formatDateBr, formatTimeBr, getDayBoundsIso } from '../../utils/dateTime.js';
import { listCalendarEvents, type FormattedCalendarEvent } from '../google/calendar.js';
import { listEmails, type EmailSummary } from '../google/gmail.js';
import { EvolutionApiClient } from '../whatsapp/evolution.js';
import { logger } from '../../utils/logger.js';

export function formatDailyBriefingMessage(params: {
  ownerName: string;
  companyName: string;
  dateLabel: string;
  timeZone: string;
  events: FormattedCalendarEvent[];
  unreadEmails: EmailSummary[];
}): string {
  const professional = params.events.filter((e) => e.category === 'profissional');
  const personal = params.events.filter((e) => e.category === 'pessoal');

  const formatEventLine = (ev: FormattedCalendarEvent): string => {
    const timeRange = ev.allDay
      ? 'Dia inteiro'
      : `${formatTimeBr(ev.start, params.timeZone)} - ${formatTimeBr(ev.end, params.timeZone)}`;
    const cleanTitle = ev.summary.replace(/^\[(Profissional|Pessoal)\]\s*/i, '');
    const extras: string[] = [];
    if (ev.location) extras.push(`📍 ${ev.location}`);
    if (ev.meetLink) extras.push(`🔗 Meet: ${ev.meetLink}`);
    const extraSuffix = extras.length > 0 ? `\n    ${extras.join(' | ')}` : '';
    return `• *${timeRange}* — ${cleanTitle}${extraSuffix}`;
  };

  const lines: string[] = [
    `☀️ *Bom dia, ${params.ownerName}!*`,
    `📅 *Resumo da sua agenda — ${params.dateLabel}*`,
    '',
    `💼 *Compromissos Profissionais (${params.companyName})* (${professional.length})`,
  ];

  if (professional.length === 0) {
    lines.push('_Nenhum compromisso profissional agendado para hoje._');
  } else {
    lines.push(...professional.map(formatEventLine));
  }

  lines.push('');
  lines.push(`🏠 *Compromissos Pessoais* (${personal.length})`);

  if (personal.length === 0) {
    lines.push('_Nenhum compromisso pessoal agendado para hoje._');
  } else {
    lines.push(...personal.map(formatEventLine));
  }

  lines.push('');
  lines.push(`📧 *E-mails não lidos recentes* (${params.unreadEmails.length})`);

  if (params.unreadEmails.length === 0) {
    lines.push('_Caixa de entrada em dia! Sem e-mails não lidos._');
  } else {
    for (const mail of params.unreadEmails.slice(0, 5)) {
      const fromShort = mail.from.replace(/<[^>]+>/g, '').trim() || mail.from;
      lines.push(`• *${mail.subject}* — _${fromShort}_`);
    }
    if (params.unreadEmails.length > 5) {
      lines.push(`_...e mais ${params.unreadEmails.length - 5} não lidos._`);
    }
  }

  lines.push('');
  lines.push('Se quiser reagendar algo, responder algum e-mail ou criar um documento, é só me chamar por texto ou áudio! 👍');

  return lines.join('\n');
}

export async function generateAndSendDailySummary(targetPhone?: string): Promise<{
  sentTo: string;
  eventsCount: number;
  unreadEmailsCount: number;
  message: string;
}> {
  const env = getEnv();
  const phone = targetPhone || getPrimaryOwnerPhone(env);
  const { startIso, endIso } = getDayBoundsIso(env.TIMEZONE);
  const dateLabel = formatDateBr(new Date(), env.TIMEZONE);

  const [events, unreadEmails] = await Promise.all([
    listCalendarEvents({ startIso, endIso }),
    listEmails({ unreadOnly: true, maxResults: 10 }).catch((err) => {
      logger.warn({ err }, 'Não foi possível buscar e-mails para o resumo diário');
      return [] as EmailSummary[];
    }),
  ]);

  const message = formatDailyBriefingMessage({
    ownerName: env.OWNER_NAME,
    companyName: env.COMPANY_NAME,
    dateLabel,
    timeZone: env.TIMEZONE,
    events,
    unreadEmails,
  });

  const evolution = new EvolutionApiClient();
  await evolution.sendText(phone, message);

  logger.info(
    { phone, eventsCount: events.length, unreadEmailsCount: unreadEmails.length },
    'Resumo diário enviado com sucesso no WhatsApp'
  );

  return {
    sentTo: phone,
    eventsCount: events.length,
    unreadEmailsCount: unreadEmails.length,
    message,
  };
}

let scheduledTask: ScheduledTask | null = null;

export function startDailySummaryScheduler(): ScheduledTask | null {
  const env = getEnv();
  if (!env.DAILY_SUMMARY_ENABLED) {
    logger.info('Resumo diário automático desabilitado (DAILY_SUMMARY_ENABLED=false)');
    return null;
  }

  if (!cron.validate(env.DAILY_SUMMARY_CRON)) {
    logger.error(
      { expression: env.DAILY_SUMMARY_CRON },
      'Expressão DAILY_SUMMARY_CRON inválida — resumo diário não agendado'
    );
    return null;
  }

  scheduledTask = cron.schedule(
    env.DAILY_SUMMARY_CRON,
    async () => {
      logger.info('Iniciando envio automático do resumo diário da agenda...');
      try {
        await generateAndSendDailySummary();
      } catch (err) {
        logger.error({ err }, 'Falha ao enviar resumo diário automático');
      }
    },
    {
      timezone: env.TIMEZONE,
    }
  );

  logger.info(
    { cron: env.DAILY_SUMMARY_CRON, timezone: env.TIMEZONE },
    'Agendador de resumo diário iniciado'
  );

  return scheduledTask;
}

export function stopDailySummaryScheduler(): void {
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
  }
}
