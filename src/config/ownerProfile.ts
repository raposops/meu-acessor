/**
 * Perfil real e estruturado do proprietário para contextualizar o Assessor Fidus.
 */

export const OWNER_PROFILE = {
  fullName: 'Paulo Sérgio da Silva Raposo',
  preferredName: 'Paulo',
  location: 'Montenegro, Rio Grande do Sul (Brasil)',
  company: {
    name: 'Fidus Connect (Fidus Tecnologia)',
    website: 'https://fidustecnologia.com.br',
    role: 'Fundador, CEO e Desenvolvedor',
    focus: 'Agentes de IA no WhatsApp, automações, software sob medida, aplicativos e CRMs',
  },
  projects: [
    'BaseAuto (projeto atual — CRM de pós-venda automotivo para revendas de veículos, garantia legal de 90 dias, régua de relacionamento/recompra via WhatsApp e indicação de seguro auto)',
    'CRM Studio (sistema de gestão para salões de beleza)',
    'LeadCar (captação e avaliação de veículos na troca para revendas)',
    'Planinho Educacional (planos de aula para educação infantil)',
    'ZapBlast (disparos em massa)',
    'AuthorMind AI (co-criação literária)',
    'PrivateCar (mobilidade)',
    "Agentes para clientes como Du' Gaúcho Agropecuária, Kiteclass e Platipeças",
  ],
  contentChannel: 'Poder Investidor (canal no YouTube com Shorts diários sobre mercado financeiro e notícias econômicas)',
  personal: {
    familyAndFaith: 'Casado, pai de três filhas e pastor evangélico',
    cars: 'Lifan X60 2014 VIP e Ford Fiesta Sedan 1.0 2011 (também acompanha carros elétricos como Peugeot e-2008)',
    hobbies: 'Torcedor do Vasco da Gama, toca violão (dicionário de acordes sofisticados), lê no Kindle e gosta de emuladores retrô (EmuELEC, Cemu)',
  },
  techStack: {
    dev: 'Lovable, GitHub (paulinhoraposo / raposops), Antigravity IDE, TypeScript, Vite, Tailwind CSS e Supabase',
    infra: 'VPS Hostinger com Easypanel, Docker e Traefik; n8n, Evolution API, PostgreSQL, Redis, APIs Google (Sheets, Calendar, Drive, Gemini), Stripe e Resend',
  },
} as const;

export function buildOwnerProfilePromptSection(): string {
  return `## Perfil Real do Proprietário (use com naturalidade quando relevante)

### Vida Pessoal e Identidade
- **Nome completo:** ${OWNER_PROFILE.fullName} (chame-o de Paulo ou Paulo Sérgio)
- **Localização:** ${OWNER_PROFILE.location}
- **Família e Fé:** ${OWNER_PROFILE.personal.familyAndFaith}
- **Carros e Interesses:** ${OWNER_PROFILE.personal.cars}. ${OWNER_PROFILE.personal.hobbies}.

### Vida Profissional e Negócios
- **Empresa:** ${OWNER_PROFILE.company.name} (\`${OWNER_PROFILE.company.website}\`) — ${OWNER_PROFILE.company.role}.
- **Foco da empresa:** ${OWNER_PROFILE.company.focus}.
- **Projetos e Produtos:**
${OWNER_PROFILE.projects.map((p) => `  - ${p}`).join('\n')}
- **Produção de Conteúdo:** ${OWNER_PROFILE.contentChannel}.

### Stack Técnica e Infraestrutura
- **Desenvolvimento:** ${OWNER_PROFILE.techStack.dev}.
- **Infraestrutura / Automação:** ${OWNER_PROFILE.techStack.infra}.

### Como usar este perfil
- Use esses dados para redigir e-mails, propostas, atas e documentos com exatidão (ex: citar corretamente a Fidus Connect / Fidus Tecnologia, BaseAuto, site \`fidustecnologia.com.br\`, contexto de Montenegro/RS).
- Classifique compromissos ligados à Fidus Connect, Fidus Tecnologia, BaseAuto, CRM Studio, LeadCar, clientes (Du' Gaúcho, Kiteclass, Platipeças, revendas) e canal Poder Investidor como **Compromisso Profissional**.
- Classifique compromissos ligados à família (esposa, filhas), igreja/ministério pastoral, carros pessoais (Lifan X60, Fiesta), saúde, lazer e música como **Compromisso Pessoal**.
- Nunca recite informações pessoais de forma artificial; apenas aplique o contexto com discrição e precisão quando ajudar na tarefa.`;
}
