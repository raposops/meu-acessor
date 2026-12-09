import { getEnv } from '../src/config/env.js';

async function main(): Promise<void> {
  const env = getEnv();
  const baseUrlArg = process.argv[2]?.replace(/\/+$/, '');
  const appBase = baseUrlArg || env.APP_BASE_URL.replace(/\/+$/, '');
  const webhookUrl = env.EVOLUTION_WEBHOOK_SECRET
    ? `${appBase}/webhook/evolution?secret=${encodeURIComponent(env.EVOLUTION_WEBHOOK_SECRET)}`
    : `${appBase}/webhook/evolution`;

  const evoBase = env.EVOLUTION_API_URL.replace(/\/+$/, '');
  const instance = encodeURIComponent(env.EVOLUTION_INSTANCE_NAME);

  console.log(`🔍 Verificando instância "${env.EVOLUTION_INSTANCE_NAME}" em ${evoBase}...`);

  const stateRes = await fetch(`${evoBase}/instance/connectionState/${instance}`, {
    headers: { apikey: env.EVOLUTION_API_KEY },
  });
  const stateBody = await stateRes.text();
  console.log(`📡 Status da conexão (${stateRes.status}): ${stateBody}`);

  // Evolution API v2 usa { webhook: { enabled, url, ... } }; v1 aceita formato plano
  const v2Payload = {
    webhook: {
      enabled: true,
      url: webhookUrl,
      webhookByEvents: false,
      webhookBase64: true,
      events: ['MESSAGES_UPSERT'],
    },
  };

  let setRes = await fetch(`${evoBase}/webhook/set/${instance}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: env.EVOLUTION_API_KEY,
    },
    body: JSON.stringify(v2Payload),
  });

  if (setRes.status === 400) {
    // Fallback para Evolution API v1
    setRes = await fetch(`${evoBase}/webhook/set/${instance}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: env.EVOLUTION_API_KEY,
      },
      body: JSON.stringify(v2Payload.webhook),
    });
  }

  const setText = await setRes.text();
  const safeOutput = setText.replace(/secret=[^"&]+/g, 'secret=***');
  console.log(`✅ Webhook configurado (${setRes.status}): ${safeOutput.slice(0, 400)}`);
  console.log(`🌐 URL pública base: ${appBase}/webhook/evolution`);
}

main().catch((err) => {
  console.error('❌ Erro ao configurar webhook na Evolution API:', err instanceof Error ? err.message : err);
  process.exit(1);
});
