import { GoogleGenAI, type Content, type Part } from '@google/genai';
import { getEnv } from '../../config/env.js';
import {
  getRecentConversationMessages,
  listActivePendingConfirmations,
} from '../supabase/repositories.js';
import { buildSystemPrompt } from './systemPrompt.js';
import { AGENT_TOOL_DECLARATIONS, executeAgentTool } from './tools.js';
import { logger } from '../../utils/logger.js';

export interface AgentTurnInput {
  phoneNumber: string;
  text?: string;
  media?: {
    base64: string;
    mimeType: string;
    kind: 'audio' | 'image' | 'document';
  };
}

const MAX_TOOL_ITERATIONS = 8;

let genAiClient: GoogleGenAI | null = null;

function getGenAiClient(): GoogleGenAI {
  if (genAiClient) return genAiClient;
  const env = getEnv();
  genAiClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  return genAiClient;
}

export async function runGeminiAssistant(input: AgentTurnInput): Promise<string> {
  const env = getEnv();
  const ai = getGenAiClient();

  // Carrega histórico recente do Supabase
  const historyRows = await getRecentConversationMessages(input.phoneNumber, 14);
  const contents: Content[] = historyRows.map((row) => ({
    role: row.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: row.content }],
  }));

  // Monta as partes da mensagem atual (texto e/ou mídia nativa como áudio ou imagem)
  const currentParts: Part[] = [];

  if (input.media) {
    currentParts.push({
      inlineData: {
        data: input.media.base64,
        mimeType: input.media.mimeType,
      },
    });
    if (input.media.kind === 'audio') {
      currentParts.push({
        text:
          input.text?.trim() ||
          'Ouça atentamente este áudio enviado pelo usuário no WhatsApp e execute ou responda exatamente ao que foi solicitado.',
      });
    } else if (input.text?.trim()) {
      currentParts.push({ text: input.text.trim() });
    } else {
      currentParts.push({
        text: 'Analise esta mídia enviada pelo usuário e ajude no que for necessário.',
      });
    }
  } else if (input.text?.trim()) {
    currentParts.push({ text: input.text.trim() });
  } else {
    return 'Não consegui ler o conteúdo da mensagem. Pode enviar em texto ou áudio?';
  }

  // Injeta contexto de confirmações pendentes se houver
  const pending = await listActivePendingConfirmations(input.phoneNumber);
  if (pending.length > 0) {
    const pendingSummary = pending
      .map((p) => `- Código ${p.short_code}: ${p.summary}`)
      .join('\n');
    currentParts.push({
      text: `[Contexto interno do sistema — ações pendentes aguardando confirmação do usuário:\n${pendingSummary}]`,
    });
  }

  contents.push({
    role: 'user',
    parts: currentParts,
  });

  const systemInstruction = buildSystemPrompt();

  for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
    const response = await ai.models.generateContent({
      model: env.GEMINI_MODEL,
      contents,
      config: {
        systemInstruction,
        temperature: 0.3,
        tools: [{ functionDeclarations: AGENT_TOOL_DECLARATIONS }],
      },
    });

    const functionCalls = response.functionCalls;
    const candidateContent = response.candidates?.[0]?.content;

    if (!functionCalls || functionCalls.length === 0) {
      const reply = response.text?.trim();
      if (reply) return reply;
      return 'Pronto! Se precisar de mais alguma coisa na agenda, e-mails ou documentos, é só falar.';
    }

    // Preserva a resposta do modelo (com functionCall parts) no histórico deste turno
    if (candidateContent) {
      contents.push(candidateContent);
    }

    // Executa todas as chamadas de ferramenta solicitadas neste passo
    const toolResponseParts: Part[] = [];
    for (const call of functionCalls) {
      const toolName = call.name ?? '';
      const toolArgs = (call.args ?? {}) as Record<string, unknown>;
      const result = await executeAgentTool(toolName, toolArgs, {
        phoneNumber: input.phoneNumber,
      });

      toolResponseParts.push({
        functionResponse: {
          name: toolName,
          id: call.id,
          response: result,
        },
      });
    }

    contents.push({
      role: 'user',
      parts: toolResponseParts,
    });
  }

  logger.warn({ phoneNumber: input.phoneNumber }, 'Limite de iterações de ferramentas atingido');
  return 'Executei várias etapas para o seu pedido, mas atingi o limite de operações por mensagem. Pode confirmar se deseja que eu continue de onde parei?';
}
