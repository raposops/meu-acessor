-- =============================================================================
-- Schema inicial do Assessor Pessoal WhatsApp (Fidus Connect)
-- Execute este SQL no SQL Editor do seu projeto Supabase.
-- =============================================================================

-- Extensão para UUIDs
create extension if not exists "pgcrypto";

-- 1. Tokens OAuth 2.0 do Google (Calendar, Gmail, Docs, Drive)
create table if not exists public.google_oauth_tokens (
  id text primary key default 'primary',
  email text,
  access_token text not null,
  refresh_token text not null,
  scope text,
  token_type text,
  expiry_date bigint,
  encrypted boolean not null default false,
  updated_at timestamptz not null default now()
);

-- 2. Histórico de conversas e idempotência de mensagens do WhatsApp
create table if not exists public.conversation_messages (
  id uuid primary key default gen_random_uuid(),
  phone_number text not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  whatsapp_message_id text unique,
  media_type text default 'text',
  created_at timestamptz not null default now()
);

create index if not exists idx_conversation_messages_phone_created
  on public.conversation_messages (phone_number, created_at desc);

-- 3. Fila de confirmações explícitas (ações destrutivas ou envios externos)
create table if not exists public.pending_confirmations (
  id uuid primary key default gen_random_uuid(),
  short_code text not null,
  phone_number text not null,
  action_type text not null,
  summary text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'cancelled', 'expired', 'failed')),
  expires_at timestamptz not null,
  resolved_at timestamptz,
  result_summary text,
  created_at timestamptz not null default now()
);

create index if not exists idx_pending_confirmations_phone_status
  on public.pending_confirmations (phone_number, status, created_at desc);

-- 4. Log de auditoria de todas as ações executadas pelo agente
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  phone_number text not null,
  tool_name text not null,
  arguments jsonb,
  status text not null check (status in ('success', 'pending_confirmation', 'error', 'blocked')),
  result_summary text,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_logs_created
  on public.audit_logs (created_at desc);

-- Habilita RLS (Row Level Security). O backend usa SERVICE_ROLE_KEY que ignora RLS,
-- bloqueando acesso público acidental via anon key.
alter table public.google_oauth_tokens enable row level security;
alter table public.conversation_messages enable row level security;
alter table public.pending_confirmations enable row level security;
alter table public.audit_logs enable row level security;
