import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const booleanFromEnv = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    if (!val) return false;
    return ['true', '1', 'yes', 'sim'].includes(val.trim().toLowerCase());
  });

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_BASE_URL: z.string().url().default('http://localhost:3000'),
  TIMEZONE: z.string().min(1).default('America/Sao_Paulo'),

  ADMIN_API_KEY: z.string().min(8).default('dev-admin-key-change-me'),
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .refine(
      (v) => !v || /^[0-9a-fA-F]{64}$/.test(v),
      'TOKEN_ENCRYPTION_KEY deve ter exatamente 64 caracteres hexadecimais (32 bytes).'
    ),

  OWNER_NAME: z.string().min(1).default('Proprietário'),
  COMPANY_NAME: z.string().min(1).default('Fidus Connect'),
  ASSISTANT_NAME: z.string().min(1).default('Assessor Fidus'),
  EMAIL_SIGNATURE: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.replace(/\\n/g, '\n').trim() : undefined)),
  DRIVE_FOLDER_PROFESSIONAL: z.string().min(1).default('Fidus Connect'),
  DRIVE_FOLDER_PERSONAL: z.string().min(1).default('Pessoal'),

  GEMINI_API_KEY: z.string().min(1, 'GEMINI_API_KEY é obrigatório'),
  GEMINI_MODEL: z.string().min(1).default('gemini-3.5-flash'),
  GEMINI_THINKING_MODE: z.enum(['off', 'minimal', 'low', 'medium']).default('minimal'),
  GEMINI_TIMEOUT_MS: z.coerce.number().int().positive().default(25000),
  GEMINI_HISTORY_LIMIT: z.coerce.number().int().min(2).max(30).default(10),

  SUPABASE_URL: z.string().url('SUPABASE_URL deve ser uma URL válida'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1, 'SUPABASE_SERVICE_ROLE_KEY é obrigatório'),

  EVOLUTION_API_URL: z
    .string()
    .url('EVOLUTION_API_URL deve ser uma URL válida')
    .transform((u) => u.replace(/\/+$/, '')),
  EVOLUTION_API_KEY: z.string().min(1, 'EVOLUTION_API_KEY é obrigatório'),
  EVOLUTION_INSTANCE_NAME: z.string().min(1, 'EVOLUTION_INSTANCE_NAME é obrigatório'),
  EVOLUTION_WEBHOOK_SECRET: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),

  ALLOWED_WHATSAPP_NUMBERS: z
    .string()
    .min(1, 'ALLOWED_WHATSAPP_NUMBERS deve conter ao menos um número autorizado')
    .transform((raw) =>
      raw
        .split(',')
        .map((n) => normalizePhoneNumber(n))
        .filter((n) => n.length >= 10)
    )
    .refine(
      (list) => list.length > 0,
      'ALLOWED_WHATSAPP_NUMBERS precisa ter ao menos um número válido (ex: 5511999999999)'
    ),

  OWNER_WHATSAPP_NUMBER: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? normalizePhoneNumber(v) : undefined)),

  ALLOW_SELF_CHAT: booleanFromEnv,

  GOOGLE_CLIENT_ID: z.string().min(1, 'GOOGLE_CLIENT_ID é obrigatório'),
  GOOGLE_CLIENT_SECRET: z.string().min(1, 'GOOGLE_CLIENT_SECRET é obrigatório'),
  GOOGLE_REDIRECT_URI: z.string().url('GOOGLE_REDIRECT_URI deve ser uma URL válida'),
  GOOGLE_CALENDAR_ID: z.string().min(1).default('primary'),

  DAILY_SUMMARY_ENABLED: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((val) => {
      if (val === undefined) return true;
      if (typeof val === 'boolean') return val;
      return ['true', '1', 'yes', 'sim'].includes(val.trim().toLowerCase());
    }),
  DAILY_SUMMARY_CRON: z.string().min(1).default('30 7 * * *'),
});

export type AppEnv = z.infer<typeof envSchema>;

/**
 * Remove caracteres não numéricos e sufixos JID do WhatsApp (@s.whatsapp.net, :device).
 */
export function normalizePhoneNumber(input: string): string {
  const withoutJid = input.split('@')[0] ?? '';
  const withoutDevice = withoutJid.split(':')[0] ?? '';
  return withoutDevice.replace(/\D/g, '');
}

/**
 * Compara dois números de WhatsApp brasileiros levando em conta a variação do 9º dígito
 * (ex: 5511999999999 vs 551199999999).
 */
export function phoneNumbersMatch(a: string, b: string): boolean {
  const normA = normalizePhoneNumber(a);
  const normB = normalizePhoneNumber(b);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  // Variação do 9º dígito em números brasileiros (55 + DDD(2) + 9 + 8 dígitos = 13 vs 12)
  const stripBrNine = (n: string): string => {
    if (n.startsWith('55') && n.length === 13 && n[4] === '9') {
      return n.slice(0, 4) + n.slice(5);
    }
    return n;
  };

  return stripBrNine(normA) === stripBrNine(normB);
}

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (cachedEnv) return cachedEnv;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Configuração de ambiente inválida (.env):\n${issues}`);
  }
  cachedEnv = parsed.data;
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}

export function isAuthorizedPhone(phone: string, env: AppEnv = getEnv()): boolean {
  return env.ALLOWED_WHATSAPP_NUMBERS.some((allowed) => phoneNumbersMatch(allowed, phone));
}

export function getPrimaryOwnerPhone(env: AppEnv = getEnv()): string {
  return env.OWNER_WHATSAPP_NUMBER || env.ALLOWED_WHATSAPP_NUMBERS[0]!;
}
