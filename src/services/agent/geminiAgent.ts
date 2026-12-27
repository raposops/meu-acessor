import {
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type Part,
  type ThinkingConfig,
} from '@google/genai';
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
  currentWhatsappMessageId?: string;
  media?: {
    base64: string;
    mimeType: string;
    kind: 'audio' | 'image' | 'document';
  };
}

export type ThinkingMode = 'off' | 'minimal' | 'low' | 'medium';

const MAX_TOOL_ITERATIONS = 12;
const FALLBACK_MODELS = ['gemini-flash-latest', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];
const UNAVAILABLE_MODEL_TTL_MS = 30 * 60 * 1000;
const OLD_HISTORY_MAX_CHARS = 1200;

let genAiClient: GoogleGenAI | null = null;
const unavailableModels = new Map<string, number>();
const modelsWithoutThinkingConfig = new Set<string>();

function getGenAiClient(): GoogleGenAI {
  if (genAiClient) return genAiClient;
  const env = getEnv();
  genAiClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  return genAiClient;
}

/**
 * Monta o thinkingConfig compatível com a família do modelo Gemini para reduzir latência.
 * - Gemini 3.x: usa thinkingLevel (MINIMAL/LOW/MEDIUM)
 * - Gemini 2.5 / gemini-flash-latest: usa thinkingBudget (0 para off/minimal)
 * - Outros modelos: omite thinkingConfig para evitar HTTP 400
 */
export function buildThinkingConfig(
  model: string,
  mode: ThinkingMode = 'minimal'
): ThinkingConfig | undefined {
  if (modelsWithoutThinkingConfig.has(model)) {
    return undefined;
  }

  if (/^gemini-3/i.test(model)) {
    const levelMap: Record<ThinkingMode, ThinkingLevel> = {
      off: ThinkingLevel.MINIMAL,
      minimal: ThinkingLevel.MINIMAL,
      low: ThinkingLevel.LOW,
      medium: ThinkingLevel.MEDIUM,
    };
    return { thinkingLevel: levelMap[mode] };
  }

  if (/^gemini-2\.5|gemini-flash-latest/i.test(model)) {
    const budgetMap: Record<ThinkingMode, number> = {
      off: 0,
      minimal: 0,
      low: 512,
      medium: 2048,
    };
    return { thinkingBudget: budgetMap[mode] };
  }

  return undefined;
}

function isModelMarkedUnavailable(model: string): boolean {
  const markedAt = unavailableModels.get(model);
  if (!markedAt) return false;
  if (Date.now() - markedAt > UNAVAILABLE_MODEL_TTL_MS) {
    unavailableModels.delete(model);
    return false;
  }
  return true;
}

function isThinkingConfigError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    status === 400 &&
    /thinking|thinkingConfig|thinking_config|thinkingLevel|thinking_level|thinkingBudget|thinking_budget/i.test(
      msg
    )
  );
}

/**
 * Normaliza o histórico vindo do Supabase para garantir alternância estrita
 * entre 'user' e 'model' (exigida pela API Gemini), evitando falhas após turnos com erro
 * e compactando mensagens antigas muito longas para reduzir tokens de entrada.
 */
export function normalizeHistoryForGemini(rows: ConversationMessage[]): Content[] {
  const contents: Content[] = [];
  const keepFullFromIndex = Math.max(0, rows.length - 4);

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    let text = (row.content ?? '').trim();
    if (!text) continue;

    if (i < keepFullFromIndex && text.length > OLD_HISTORY_MAX_CHARS) {
      text = `${text.slice(0, OLD_HISTORY_MAX_CHARS)}… [truncado]`;
    }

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

  if (status && [408, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }

  return /408|429|500|502|503|504|UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|overloaded|fetch failed|ECONNRESET|ETIMEDOUT|TimeoutError|AbortError|aborted|timeout/i.test(
    msg
  );
}

async function generateContentWithRetry(params: {
  ai: GoogleGenAI;
  primaryModel: string;
  thinkingMode: ThinkingMode;
  timeoutMs: number;
  contents: Content[];
  systemInstruction: string;
}) {
  const allCandidates = Array.from(
    new Set([params.primaryModel, ...FALLBACK_MODELS].filter(Boolean))
  );
  const availableCandidates = allCandidates.filter((m) => !isModelMarkedUnavailable(m));
  const modelsToTry = availableCandidates.length > 0 ? availableCandidates : allCandidates;

  let lastError: unknown;

  for (const model of modelsToTry) {
    const maxAttempts = model === params.primaryModel ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const callStartedAt = Date.now();
      const thinkingConfig = buildThinkingConfig(model, params.thinkingMode);

      try {
        const response = await params.ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            temperature: 0.3,
            tools: [{ functionDeclarations: AGENT_TOOL_DECLARATIONS }],
            abortSignal: AbortSignal.timeout(params.timeoutMs),
            ...(thinkingConfig ? { thinkingConfig } : {}),
          },
        });

        logger.info(
          {
            model,
            durationMs: Date.now() - callStartedAt,
            hasThinkingConfig: Boolean(thinkingConfig),
            functionCallsCount: response.functionCalls?.length ?? 0,
          },
          'Resposta da API Gemini recebida'
        );

        return response;
      } catch (err) {
        lastError = err;
        const status = (err as { status?: number } | null)?.status;
        const durationMs = Date.now() - callStartedAt;

        // Se o modelo não suportar thinkingConfig (400), desativa para ele e tenta novamente na hora
        if (thinkingConfig && isThinkingConfigError(err)) {
          logger.warn(
            { model, durationMs },
            'Modelo rejeitou thinkingConfig; repetindo imediatamente sem thinkingConfig'
          );
          modelsWithoutThinkingConfig.add(model);
          try {
            const retryResp = await params.ai.models.generateContent({
              model,
              contents: params.contents,
              config: {
                systemInstruction: params.systemInstruction,
                temperature: 0.3,
                tools: [{ functionDeclarations: AGENT_TOOL_DECLARATIONS }],
                abortSignal: AbortSignal.timeout(params.timeoutMs),
              },
            });
            logger.info(
              { model, durationMs: Date.now() - callStartedAt, hasThinkingConfig: false },
              'Resposta da API Gemini recebida (sem thinkingConfig)'
            );
            return retryResp;
          } catch (retryErr) {
            lastError = retryErr;
            err = retryErr;
          }
        }

        const retryable = isRetryableGeminiError(err);
        logger.warn(
          {
            model,
            attempt,
            maxAttempts,
            durationMs,
            retryable,
            errMessage: err instanceof Error ? err.message.slice(0, 260) : String(err),
          },
          'Falha na chamada à API Gemini'
        );

        if (!retryable) {
          // Se o modelo não existir (404), memoriza por 30 min para não perder tempo nos próximos turnos
          if (status === 404 || /NOT_FOUND|is not found/i.test(String(err))) {
            unavailableModels.set(model, Date.now());
            break;
          }
          throw err;
        }

        if (attempt < maxAttempts) {
          const delayMs = attempt * 1000;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }
  }

  throw lastError;
}

export async function runGeminiAssistant(input: AgentTurnInput): Promise<string> {
  const startedAt = Date.now();
  const env = getEnv();
  const ai = getGenAiClient();

  // Carrega histórico recente e confirmações pendentes em paralelo no Supabase
  const dbStart = Date.now();
  const [historyRows, pending] = await Promise.all([
    getRecentConversationMessages(input.phoneNumber, env.GEMINI_HISTORY_LIMIT),
    listActivePendingConfirmations(input.phoneNumber),
  ]);
  const dbDurationMs = Date.now() - dbStart;

  // Exclui a mensagem atual caso já tenha sido persistida antes da leitura
  const filteredRows = historyRows.filter((row, idx) => {
    if (
      input.currentWhatsappMessageId &&
      row.whatsapp_message_id === input.currentWhatsappMessageId
    ) {
      return false;
    }
    if (
      idx === historyRows.length - 1 &&
      row.role === 'user' &&
      input.text &&
      row.content.trim() === input.text.trim()
    ) {
      return false;
    }
    return true;
  });

  const contents = normalizeHistoryForGemini(filteredRows);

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
      thinkingMode: env.GEMINI_THINKING_MODE,
      timeoutMs: env.GEMINI_TIMEOUT_MS,
      contents,
      systemInstruction,
    });

    const functionCalls = response.functionCalls;
    const candidateContent = response.candidates?.[0]?.content;

    if (!functionCalls || functionCalls.length === 0) {
      const reply = response.text?.trim();
      logger.info(
        {
          phoneNumber: input.phoneNumber,
          iterations: iteration + 1,
          dbDurationMs,
          totalAgentMs: Date.now() - startedAt,
        },
        'Turno do agente Gemini concluído'
      );
      if (reply) return reply;
      return 'Pronto! Se precisar de mais alguma coisa na agenda, e-mails ou documentos, é só falar.';
    }

    // Preserva a resposta do modelo (com functionCall parts) no histórico deste turno
    if (candidateContent) {
      contents.push(candidateContent);
    }

    // Executa todas as chamadas de ferramenta solicitadas neste passo em paralelo
    const toolResponseParts: Part[] = await Promise.all(
      functionCalls.map(async (call) => {
        const toolName = call.name ?? '';
        const toolArgs = (call.args ?? {}) as Record<string, unknown>;
        const result = await executeAgentTool(toolName, toolArgs, {
          phoneNumber: input.phoneNumber,
        });

        return {
          functionResponse: {
            name: toolName,
            id: call.id,
            response: result,
          },
        };
      })
    );

    contents.push({
      role: 'user',
      parts: toolResponseParts,
    });
  }

  logger.warn(
    { phoneNumber: input.phoneNumber, totalAgentMs: Date.now() - startedAt },
    'Limite de iterações de ferramentas atingido'
  );
  return 'Executei várias etapas para o seu pedido, mas atingi o limite de operações por mensagem. Pode confirmar se deseja que eu continue de onde parei?';
}
