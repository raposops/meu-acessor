import { getEnv } from './config/env.js';
import { createApp } from './app.js';
import {
  startDailySummaryScheduler,
  stopDailySummaryScheduler,
} from './services/scheduler/dailySummary.js';
import { logger } from './utils/logger.js';

async function bootstrap(): Promise<void> {
  const env = getEnv();
  const app = createApp();

  const server = app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        company: env.COMPANY_NAME,
        assistant: env.ASSISTANT_NAME,
        geminiModel: env.GEMINI_MODEL,
        allowedNumbersCount: env.ALLOWED_WHATSAPP_NUMBERS.length,
      },
      '🚀 Assessor pessoal WhatsApp iniciado com sucesso!'
    );
    logger.info(`Webhook Evolution API: ${env.APP_BASE_URL}/webhook/evolution`);
    logger.info(`Conectar Google OAuth: ${env.APP_BASE_URL}/auth/google?key=<ADMIN_API_KEY>`);
  });

  startDailySummaryScheduler();

  const shutdown = (signal: string): void => {
    logger.info({ signal }, 'Encerrando servidor...');
    stopDailySummaryScheduler();
    server.close(() => {
      logger.info('Servidor encerrado com segurança.');
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.fatal({ err }, 'Falha crítica ao iniciar o servidor');
  process.exit(1);
});
