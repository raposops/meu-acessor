import { getEnv } from '../src/config/env.js';
import { getGoogleConnectionStatus } from '../src/services/google/auth.js';
import { getSupabase } from '../src/services/supabase/client.js';

async function main(): Promise<void> {
  console.log('🔍 Verificando configuração do Assessor Fidus...\n');

  const env = getEnv();
  console.log('✅ Variáveis de ambiente (.env) válidas');
  console.log(`   - Empresa: ${env.COMPANY_NAME}`);
  console.log(`   - Modelo Gemini: ${env.GEMINI_MODEL}`);
  console.log(`   - Números autorizados: ${env.ALLOWED_WHATSAPP_NUMBERS.join(', ')}`);

  // Teste Supabase
  const supabase = getSupabase();
  const { error } = await supabase.from('google_oauth_tokens').select('id').limit(1);
  if (error) {
    console.error(`❌ Erro ao consultar Supabase (execute supabase/migrations/001_initial_schema.sql): ${error.message}`);
    process.exitCode = 1;
  } else {
    console.log('✅ Conexão com Supabase e tabelas verificadas');
  }

  // Teste Google OAuth
  const google = await getGoogleConnectionStatus();
  if (google.connected) {
    console.log(`✅ Google conectado: ${google.email ?? 'OK'} (atualizado em ${google.updatedAt})`);
  } else {
    console.log('⚠️  Conta Google ainda não conectada.');
    console.log(`   👉 Abra no navegador com o servidor rodando: ${env.APP_BASE_URL}/auth/google?key=${env.ADMIN_API_KEY}`);
  }

  console.log('\n📌 Webhook para configurar na Evolution API:');
  console.log(`   ${env.APP_BASE_URL}/webhook/evolution`);
}

main().catch((err) => {
  console.error('❌ Falha na verificação:', err instanceof Error ? err.message : err);
  process.exit(1);
});
