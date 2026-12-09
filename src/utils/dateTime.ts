/**
 * Utilitários de data e hora com suporte a fuso horário (padrão America/Sao_Paulo).
 */

export function formatDateTimeBr(isoOrDate: string | Date, timeZone = 'America/Sao_Paulo'): string {
  const date = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(date.getTime())) {
    return String(isoOrDate);
  }

  return new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatTimeBr(isoOrDate: string | Date, timeZone = 'America/Sao_Paulo'): string {
  const date = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(date.getTime())) {
    return String(isoOrDate);
  }

  return new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatDateBr(isoOrDate: string | Date, timeZone = 'America/Sao_Paulo'): string {
  const date = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(date.getTime())) {
    return String(isoOrDate);
  }

  return new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

/**
 * Retorna o offset atual do fuso horário no formato ±HH:MM (ex: -03:00).
 */
export function getTimezoneOffsetString(timeZone = 'America/Sao_Paulo', referenceDate = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'longOffset',
  }).formatToParts(referenceDate);

  const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-03:00';
  const match = tzPart.match(/GMT([+-]\d{2}:\d{2})/);
  if (match?.[1]) return match[1];
  if (tzPart === 'GMT' || tzPart === 'UTC') return '+00:00';
  return '-03:00';
}

/**
 * Retorna a data local (YYYY-MM-DD) em um fuso horário específico.
 */
export function getLocalDateString(timeZone = 'America/Sao_Paulo', referenceDate = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(referenceDate);

  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Retorna início e fim do dia atual no fuso configurado em ISO-8601 com offset.
 */
export function getDayBoundsIso(
  timeZone = 'America/Sao_Paulo',
  dateString?: string
): { startIso: string; endIso: string; dateString: string } {
  const localDate = dateString || getLocalDateString(timeZone);
  const offset = getTimezoneOffsetString(timeZone);
  return {
    dateString: localDate,
    startIso: `${localDate}T00:00:00${offset}`,
    endIso: `${localDate}T23:59:59${offset}`,
  };
}

/**
 * Retorna timestamp ISO atual no fuso horário configurado (útil para contextualizar o LLM).
 */
export function getCurrentContextDateTime(timeZone = 'America/Sao_Paulo'): {
  localDate: string;
  formattedBr: string;
  offset: string;
  isoNow: string;
} {
  const now = new Date();
  const localDate = getLocalDateString(timeZone, now);
  const offset = getTimezoneOffsetString(timeZone, now);
  const timePart = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);

  return {
    localDate,
    formattedBr: formatDateTimeBr(now, timeZone),
    offset,
    isoNow: `${localDate}T${timePart}${offset}`,
  };
}
