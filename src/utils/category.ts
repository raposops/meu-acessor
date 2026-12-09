/**
 * Classificação de compromissos em:
 * - "profissional" (Compromisso Profissional — relacionado à Fidus Connect)
 * - "pessoal" (Compromisso Pessoal)
 */

export type AppointmentCategory = 'profissional' | 'pessoal';

export interface CategoryMeta {
  category: AppointmentCategory;
  label: string;
  shortTag: string;
  emoji: string;
  googleColorId: string;
}

export const CATEGORY_CONFIG: Record<AppointmentCategory, CategoryMeta> = {
  profissional: {
    category: 'profissional',
    label: 'Compromisso Profissional',
    shortTag: '[Profissional]',
    emoji: '💼',
    // Google Calendar colorId "9" = Blueberry (azul profissional)
    googleColorId: '9',
  },
  pessoal: {
    category: 'pessoal',
    label: 'Compromisso Pessoal',
    shortTag: '[Pessoal]',
    emoji: '🏠',
    // Google Calendar colorId "2" = Sage (verde pessoal)
    googleColorId: '2',
  },
};

const PROFESSIONAL_KEYWORDS = [
  'fidus',
  'fidus connect',
  'fidus tecnologia',
  'baseauto',
  'crm studio',
  'leadcar',
  'planinho',
  'zapblast',
  'authormind',
  'privatecar',
  'poder investidor',
  'du gaucho',
  "du' gaucho",
  "du' gaúcho",
  'du gaúcho',
  'kiteclass',
  'platipecas',
  'platipeças',
  'revenda',
  'easypanel',
  'hostinger',
  'reunião',
  'reuniao',
  'meeting',
  'call',
  'alinhamento',
  'cliente',
  'clientes',
  'proposta',
  'comercial',
  'vendas',
  'venda',
  'contrato',
  'parceiro',
  'parceria',
  'fornecedor',
  'sprint',
  'daily',
  'weekly',
  'review',
  'projeto',
  'equipe',
  'time',
  'onboarding',
  'apresentação',
  'apresentacao',
  'pitch',
  'investidor',
  'financeiro',
  'faturamento',
  'nota fiscal',
  'contabilidade',
  'contador',
  'rh',
  'entrevista',
  'diretoria',
  'sócio',
  'socio',
  'suporte',
  'implantação',
  'implantacao',
  'demo',
  'demonstração',
  'demonstracao',
  'networking',
  'empresa',
  'escritório',
  'escritorio',
  'trabalho',
  'profissional',
];

const PERSONAL_KEYWORDS = [
  'médico',
  'medico',
  'consulta',
  'dentista',
  'exame',
  'academia',
  'treino',
  'personal trainer',
  'família',
  'familia',
  'aniversário',
  'aniversario',
  'almoço em família',
  'jantar com',
  'viagem pessoal',
  'férias',
  'ferias',
  'barbeiro',
  'cabeleireiro',
  'salão',
  'salao',
  'mercado',
  'supermercado',
  'igreja',
  'culto',
  'pastoral',
  'pregação',
  'pregacao',
  'lifan',
  'x60',
  'fiesta',
  'violão',
  'violao',
  'vasco',
  'escola',
  'filho',
  'filha',
  'esposa',
  'marido',
  'namorada',
  'namorado',
  'pais',
  'mãe',
  'mae',
  'pai',
  'futebol',
  'cinema',
  'lazer',
  'veterinário',
  'veterinario',
  'pet',
  'oficina',
  'mecânico',
  'mecanico',
  'pessoal',
];

/**
 * Normaliza entradas variadas de categoria para 'profissional' | 'pessoal'.
 */
export function normalizeCategoryInput(input?: string | null): AppointmentCategory | null {
  if (!input) return null;
  const cleaned = input.trim().toLowerCase();
  if (
    cleaned === 'profissional' ||
    cleaned === 'compromisso profissional' ||
    cleaned === 'professional' ||
    cleaned === 'work' ||
    cleaned === 'trabalho' ||
    cleaned === 'fidus' ||
    cleaned === 'fidus connect'
  ) {
    return 'profissional';
  }
  if (
    cleaned === 'pessoal' ||
    cleaned === 'compromisso pessoal' ||
    cleaned === 'personal'
  ) {
    return 'pessoal';
  }
  return null;
}

/**
 * Classifica um evento como Profissional (Fidus Connect) ou Pessoal com base em:
 * 1) Categoria explícita (extendedProperties ou parâmetro fornecido)
 * 2) Tag no título ([Profissional] / [Pessoal])
 * 3) Heurística por palavras-chave (Fidus Connect, reuniões, clientes, etc.) e convidados externos.
 */
export function classifyAppointment(params: {
  explicitCategory?: string | null;
  summary?: string | null;
  description?: string | null;
  companyName?: string;
  attendeesCount?: number;
}): AppointmentCategory {
  const explicit = normalizeCategoryInput(params.explicitCategory);
  if (explicit) return explicit;

  const summary = (params.summary ?? '').toLowerCase();
  const description = (params.description ?? '').toLowerCase();
  const combined = `${summary} ${description}`;
  const companyLower = (params.companyName ?? 'Fidus Connect').toLowerCase();

  // Tags explícitas no título
  if (summary.includes('[profissional]') || summary.includes('compromisso profissional')) {
    return 'profissional';
  }
  if (summary.includes('[pessoal]') || summary.includes('compromisso pessoal')) {
    return 'pessoal';
  }

  // Menção direta à empresa sempre é profissional
  if (companyLower && combined.includes(companyLower)) {
    return 'profissional';
  }

  let profScore = 0;
  let personalScore = 0;

  for (const kw of PROFESSIONAL_KEYWORDS) {
    if (combined.includes(kw)) profScore += 2;
  }
  for (const kw of PERSONAL_KEYWORDS) {
    if (combined.includes(kw)) personalScore += 2;
  }

  // Presença de convidados tende a ser reunião profissional se não houver sinal forte pessoal
  if ((params.attendeesCount ?? 0) > 0 && personalScore === 0) {
    profScore += 1;
  }

  if (profScore > personalScore) return 'profissional';
  if (personalScore > profScore) return 'pessoal';

  // Padrão conservador quando não há contexto claro
  return 'pessoal';
}

/**
 * Garante que o título no Google Calendar tenha o prefixo padronizado
 * ([Profissional] ou [Pessoal]) sem duplicar tags existentes.
 */
export function formatCategorizedTitle(summary: string, category: AppointmentCategory): string {
  const stripped = summary
    .replace(/^\s*\[(profissional|pessoal|fidus\s*connect)\]\s*/i, '')
    .replace(/^\s*compromisso\s+(profissional|pessoal)\s*[-:]\s*/i, '')
    .trim();

  const meta = CATEGORY_CONFIG[category];
  return `${meta.shortTag} ${stripped || 'Compromisso'}`;
}

export function getCategoryMeta(category: AppointmentCategory): CategoryMeta {
  return CATEGORY_CONFIG[category];
}
