import { GoogleGenAI, type Content, type Part } from '@google/genai';
import { getEnv } from '../../config/env.js';
import {
  getRecentConversationMessages,
  listActivePendingConfirmations,
  type ConversationMessage,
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

const MAX_TOOL_ITERATIONS = 12;
const FALLBACK_MODELS = ['gemini-flash-latest', 'gemini-3.1-flash-lite'];

let genAiClient: GoogleGenAI | null = null;

function getGenAiClient(): GoogleGenAI {
  if (genAiClient) return genAiClient;
  const env = getEnv();
  genAiClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  return genAiClient;
}

/**
 * Normaliza o histórico vindo do Supabase para garantir alternância estrita
 * entre 'user' e 'model' (exigida pela API Gemini), evitando falhas após turnos com erro.
 */
export function normalizeHistoryForGemini(rows: ConversationMessage[]): Content[] {
  const contents: Content[] = [];

  for (const row of rows) {
    const text = (row.content ?? '').trim();
    if (!text) continue;

    const role: 'user' | 'model' = row.role === 'assistant' ? 'model' : 'user';
    const prev = contents[contents.length - 1];

    // Se o primeiro item for 'model', pula para começar sempre com 'user'
    if (!prev && role === 'model') {
      continue;
    }

    if (prev && prev.role === role && prev.parts?.[0]?.text) {
      prev.parts[0].text = `${prev.parts[0].text}\n\n${text}`;
    } else {
      contents.push({
        role,
        parts: [{ text }],
      });
    }
  }

  // Se o histórico terminar com uma mensagem 'user' sem resposta anterior (por falha prévia),
  // descarta esse 'user' órfão para não misturar com o pedido atual do usuário.
  while (contents.length > 0 && contents[contents.length - 1]?.role === 'user') {
    contents.pop();
  }

  return contents;
}

function isRetryableGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number } | null)?.status;

  if (status && [429, 500, 502, 503, 504].includes(status)) {
    return true;
  }

  return /429|500|502|503|504|UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|overloaded|fetch failed|ECONNRESET|ETIMEDOUT|timeout/i.test(
    msg
  );
}

async function generateContentWithRetry(params: {
  ai: GoogleGenAI;
  primaryModel: string;
  contents: Content[];
  systemInstruction: string;
}) {
  const modelsToTry = Array.from(
    new Set([params.primaryModel, ...FALLBACK_MODELS].filter(Boolean))
  );

  let lastError: unknown;

  for (const model of modelsToTry) {
    const maxAttempts = model === params.primaryModel ? 3 : 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await params.ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            temperature: 0.3,
            tools: [{ functionDeclarations: AGENT_TOOL_DECLARATIONS }],
          },
        });
      } catch (err) {
        lastError = err;
        const retryable = isRetryableGeminiError(err);
        logger.warn(
          {
            model,
            attempt,
            maxAttempts,
            retryable,
            errMessage: err instanceof Error ? err.message.slice(0, 260) : String(err),
          },
          'Falha na chamada à API Gemini'
        );

        if (!retryable) {
          // Se o modelo fallback não existir (404), tenta o próximo modelo da lista
          const status = (err as { status?: number } | null)?.status;
          if (status === 404) break;
          throw err;
        }

        if (attempt < maxAttempts) {
          const delayMs = attempt * 2000;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }
  }

  throw lastError;
}

export async function runGeminiAssistant(input: AgentTurnInput): Promise<string> {
  const env = getEnv();
  const ai = getGenAiClient();

  // Carrega histórico recente do Supabase (excluindo a mensagem atual se já tiver sido salva)
  const historyRows = await getRecentConversationMessages(input.phoneNumber, 14);
  const trimmedRows =
    historyRows.length > 0 &&
    historyRows[historyRows.length - 1]?.role === 'user' &&
    input.text &&
    historyRows[historyRows.length - 1]?.content.trim() === input.text.trim()
      ? historyRows.slice(0, -1)
      : historyRows;

  const contents = normalizeHistoryForGemini(trimmedRows);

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
    const response = await generateContentWithRetry({
      ai,
      primaryModel: env.GEMINI_MODEL,
      contents,
      systemInstruction,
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
