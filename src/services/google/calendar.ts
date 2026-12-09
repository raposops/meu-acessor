import { google, type calendar_v3 } from 'googleapis';
import { getEnv } from '../../config/env.js';
import {
  classifyAppointment,
  formatCategorizedTitle,
  getCategoryMeta,
  normalizeCategoryInput,
  type AppointmentCategory,
} from '../../utils/category.js';
import { formatDateTimeBr } from '../../utils/dateTime.js';
import { getAuthenticatedGoogleClient } from './auth.js';

export interface FormattedCalendarEvent {
  id: string;
  summary: string;
  description: string | null;
  location: string | null;
  start: string;
  end: string;
  startFormatted: string;
  endFormatted: string;
  allDay: boolean;
  category: AppointmentCategory;
  categoryLabel: string;
  attendees: string[];
  meetLink: string | null;
  htmlLink: string | null;
}

function mapGoogleEvent(
  event: calendar_v3.Schema$Event,
  timeZone: string,
  companyName: string
): FormattedCalendarEvent {
  const explicitCategory = event.extendedProperties?.private?.category ?? null;
  const attendees = (event.attendees ?? [])
    .map((a) => a.email)
    .filter((e): e is string => Boolean(e));

  const category = classifyAppointment({
    explicitCategory,
    summary: event.summary,
    description: event.description,
    companyName,
    attendeesCount: attendees.length,
  });

  const meta = getCategoryMeta(category);
  const startRaw = event.start?.dateTime ?? event.start?.date ?? '';
  const endRaw = event.end?.dateTime ?? event.end?.date ?? '';
  const allDay = Boolean(event.start?.date && !event.start?.dateTime);

  return {
    id: event.id ?? '',
    summary: event.summary ?? '(Sem título)',
    description: event.description ?? null,
    location: event.location ?? null,
    start: startRaw,
    end: endRaw,
    startFormatted: allDay ? startRaw : formatDateTimeBr(startRaw, timeZone),
    endFormatted: allDay ? endRaw : formatDateTimeBr(endRaw, timeZone),
    allDay,
    category,
    categoryLabel: meta.label,
    attendees,
    meetLink: event.hangoutLink ?? null,
    htmlLink: event.htmlLink ?? null,
  };
}

export async function listCalendarEvents(params: {
  startIso: string;
  endIso: string;
  category?: string;
  query?: string;
  maxResults?: number;
}): Promise<FormattedCalendarEvent[]> {
  const env = getEnv();
  const auth = await getAuthenticatedGoogleClient();
  const calendar = google.calendar({ version: 'v3', auth });

  const response = await calendar.events.list({
    calendarId: env.GOOGLE_CALENDAR_ID,
    timeMin: params.startIso,
    timeMax: params.endIso,
    q: params.query || undefined,
    singleEvents: true,
    orderBy: 'startTime',
    maxResults: Math.min(params.maxResults ?? 30, 100),
    timeZone: env.TIMEZONE,
  });

  const items = response.data.items ?? [];
  const mapped = items.map((ev) => mapGoogleEvent(ev, env.TIMEZONE, env.COMPANY_NAME));

  const filterCat = normalizeCategoryInput(params.category);
  if (filterCat) {
    return mapped.filter((e) => e.category === filterCat);
  }

  return mapped;
}

export async function getCalendarEventById(eventId: string): Promise<FormattedCalendarEvent> {
  const env = getEnv();
  const auth = await getAuthenticatedGoogleClient();
  const calendar = google.calendar({ version: 'v3', auth });

  const response = await calendar.events.get({
    calendarId: env.GOOGLE_CALENDAR_ID,
    eventId,
  });

  return mapGoogleEvent(response.data, env.TIMEZONE, env.COMPANY_NAME);
}

export async function createCalendarEvent(params: {
  summary: string;
  startIso: string;
  endIso: string;
  category?: string;
  description?: string;
  location?: string;
  attendees?: string[];
  createMeetLink?: boolean;
}): Promise<FormattedCalendarEvent> {
  const env = getEnv();
  const auth = await getAuthenticatedGoogleClient();
  const calendar = google.calendar({ version: 'v3', auth });

  const category = classifyAppointment({
    explicitCategory: params.category,
    summary: params.summary,
    description: params.description,
    companyName: env.COMPANY_NAME,
    attendeesCount: params.attendees?.length ?? 0,
  });

  const meta = getCategoryMeta(category);
  const categorizedTitle = formatCategorizedTitle(params.summary, category);

  const descriptionLines: string[] = [];
  if (params.description?.trim()) {
    descriptionLines.push(params.description.trim());
  }
  const tagNote =
    category === 'profissional'
      ? `Categoria: ${meta.label} (${env.COMPANY_NAME})`
      : `Categoria: ${meta.label}`;
  if (!descriptionLines.some((l) => l.includes('Categoria:'))) {
    descriptionLines.push(tagNote);
  }

  const requestBody: calendar_v3.Schema$Event = {
    summary: categorizedTitle,
    description: descriptionLines.join('\n\n'),
    location: params.location || undefined,
    colorId: meta.googleColorId,
    start: {
      dateTime: params.startIso,
      timeZone: env.TIMEZONE,
    },
    end: {
      dateTime: params.endIso,
      timeZone: env.TIMEZONE,
    },
    attendees: params.attendees?.map((email) => ({ email })),
    extendedProperties: {
      private: {
        category,
        categoryLabel: meta.label,
        company: category === 'profissional' ? env.COMPANY_NAME : '',
      },
    },
  };

  if (params.createMeetLink) {
    requestBody.conferenceData = {
      createRequest: {
        requestId: `fidus-${Date.now()}`,
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    };
  }

  const response = await calendar.events.insert({
    calendarId: env.GOOGLE_CALENDAR_ID,
    requestBody,
    conferenceDataVersion: params.createMeetLink ? 1 : 0,
    sendUpdates: params.attendees && params.attendees.length > 0 ? 'all' : 'none',
  });

  return mapGoogleEvent(response.data, env.TIMEZONE, env.COMPANY_NAME);
}

export async function updateCalendarEvent(params: {
  eventId: string;
  summary?: string;
  startIso?: string;
  endIso?: string;
  category?: string;
  description?: string;
  location?: string;
  attendees?: string[];
}): Promise<FormattedCalendarEvent> {
  const env = getEnv();
  const auth = await getAuthenticatedGoogleClient();
  const calendar = google.calendar({ version: 'v3', auth });

  const existing = await calendar.events.get({
    calendarId: env.GOOGLE_CALENDAR_ID,
    eventId: params.eventId,
  });

  const currentData = existing.data;
  const nextCategory = classifyAppointment({
    explicitCategory: params.category ?? currentData.extendedProperties?.private?.category,
    summary: params.summary ?? currentData.summary,
    description: params.description ?? currentData.description,
    companyName: env.COMPANY_NAME,
    attendeesCount: params.attendees?.length ?? currentData.attendees?.length ?? 0,
  });

  const meta = getCategoryMeta(nextCategory);
  const rawTitle = params.summary ?? currentData.summary ?? 'Compromisso';
  const categorizedTitle = formatCategorizedTitle(rawTitle, nextCategory);

  const patchBody: calendar_v3.Schema$Event = {
    summary: categorizedTitle,
    colorId: meta.googleColorId,
    description: params.description !== undefined ? params.description : currentData.description,
    location: params.location !== undefined ? params.location : currentData.location,
    extendedProperties: {
      private: {
        ...(currentData.extendedProperties?.private ?? {}),
        category: nextCategory,
        categoryLabel: meta.label,
        company: nextCategory === 'profissional' ? env.COMPANY_NAME : '',
      },
    },
  };

  if (params.startIso) {
    patchBody.start = { dateTime: params.startIso, timeZone: env.TIMEZONE };
  }
  if (params.endIso) {
    patchBody.end = { dateTime: params.endIso, timeZone: env.TIMEZONE };
  }
  if (params.attendees) {
    patchBody.attendees = params.attendees.map((email) => ({ email }));
  }

  const response = await calendar.events.patch({
    calendarId: env.GOOGLE_CALENDAR_ID,
    eventId: params.eventId,
    requestBody: patchBody,
    sendUpdates: params.attendees && params.attendees.length > 0 ? 'all' : 'none',
  });

  return mapGoogleEvent(response.data, env.TIMEZONE, env.COMPANY_NAME);
}

export async function deleteCalendarEvent(eventId: string): Promise<{ deletedEventId: string }> {
  const env = getEnv();
  const auth = await getAuthenticatedGoogleClient();
  const calendar = google.calendar({ version: 'v3', auth });

  await calendar.events.delete({
    calendarId: env.GOOGLE_CALENDAR_ID,
    eventId,
    sendUpdates: 'all',
  });

  return { deletedEventId: eventId };
}

export async function checkCalendarAvailability(params: {
  startIso: string;
  endIso: string;
}): Promise<{
  available: boolean;
  conflicts: FormattedCalendarEvent[];
}> {
  const events = await listCalendarEvents({
    startIso: params.startIso,
    endIso: params.endIso,
  });
  return {
    available: events.length === 0,
    conflicts: events,
  };
}
