# 🤖 Assessor Pessoal no WhatsApp — Fidus Connect

Assessor pessoal executivo rodando via **WhatsApp (Evolution API)** com inteligência **Google Gemini**, persistência no **Supabase** e integração completa com **Google Calendar, Gmail, Google Docs e Google Drive**.

---

## ✨ O que o Assessor faz

- **📅 Google Calendar (Profissional vs Pessoal)**
  - Consulta, verifica disponibilidade, agenda, edita e cancela compromissos.
  - Classifica automaticamente todo compromisso como:
    - **💼 Compromisso Profissional** (cor azul, prefixo `[Profissional]` e metadados para a **Fidus Connect** — reuniões, clientes, calls, propostas, comercial, equipe, etc.)
    - **🏠 Compromisso Pessoal** (cor verde, prefixo `[Pessoal]` — médico, família, academia, lazer, etc.)
  - Pode gerar link do Google Meet e enviar convites para participantes.
- **📧 Gmail**
  - Lista, busca e lê e-mails na sua caixa de entrada.
  - Cria rascunhos, marca como lido, arquiva, envia e-mails (inclusive anexando Google Docs exportados em PDF ou arquivos do Drive) e apaga/move para lixeira quando solicitado.
- **📝 Google Docs & 📁 Google Drive**
  - Cria documentos no Google Docs (atas, propostas, relatórios, pautas), edita/complementa e guarda em pastas organizadas no Google Drive (ex: `Fidus Connect`, `Pessoal`).
  - Busca arquivos, cria pastas, cria arquivos de texto/CSV, move e apaga arquivos sob demanda.
- **🎙️ Áudio nativo no WhatsApp**
  - Você pode mandar notas de voz no WhatsApp e o Gemini entende diretamente o áudio e executa as ações.
- **🛡️ Segurança em Camadas**
  - **Restrição por número autorizado**: ignora mensagens de desconhecidos e grupos.
  - **Confirmação explícita (Human-in-the-Loop)**: nunca envia e-mail, exclui evento, apaga e-mail ou apaga arquivo sem antes mostrar o resumo e receber seu **"sim"** no WhatsApp.
  - **Criptografia AES-256-GCM opcional** para os tokens OAuth salvos no Supabase.
  - **Log de auditoria** completo no Supabase (`audit_logs`).
- **☀️ Resumo Diário Automático**
  - Todo dia no horário configurado (padrão `07:30`), envia no seu WhatsApp a agenda do dia separada entre **Compromissos Profissionais (Fidus Connect)** e **Compromissos Pessoais**, além dos e-mails não lidos recentes.

---

## 🚀 Passo a Passo de Configuração

### 1. Configurar o Banco no Supabase
1. Acesse seu projeto no [Supabase](https://supabase.com/dashboard).
2. Abra o **SQL Editor**.
3. Cole e execute todo o conteúdo do arquivo `supabase/migrations/001_initial_schema.sql`.
4. Em **Project Settings → API**, copie:
   - `Project URL` → `SUPABASE_URL`
   - `service_role` secret key → `SUPABASE_SERVICE_ROLE_KEY`

---

### 2. Configurar o Google Cloud (OAuth 2.0)
1. Acesse o [Google Cloud Console](https://console.cloud.google.com/) e crie (ou selecione) um projeto.
2. Em **APIs e Serviços → Biblioteca**, ative estas **4 APIs**:
   - **Google Calendar API**
   - **Gmail API**
   - **Google Docs API**
   - **Google Drive API**
3. Em **APIs e Serviços → Tela de permissão OAuth (OAuth Consent Screen)**:
   - Escolha **Externo** (ou **Interno** se usar Google Workspace próprio).
   - Preencha nome do app (ex: `Assessor Fidus`) e seu e-mail.
   - Em **Usuários de teste (Test users)**, adicione o **seu e-mail Google** (essencial enquanto o app estiver em modo Teste!).
4. Em **APIs e Serviços → Credenciais → Criar credenciais → ID do cliente OAuth**:
   - Tipo: **Aplicativo da Web**.
   - Em **URIs de redirecionamento autorizados**, adicione:
     - Local: `http://localhost:3000/auth/google/callback`
     - Produção: `https://seu-dominio.com/auth/google/callback`
5. Copie o **ID do cliente** (`GOOGLE_CLIENT_ID`) e a **Chave secreta** (`GOOGLE_CLIENT_SECRET`).

---

### 3. Obter a chave da API do Google Gemini
1. Acesse o [Google AI Studio](https://aistudio.google.com/apikey).
2. Crie uma API Key e coloque em `GEMINI_API_KEY`.

---

### 4. Configurar variáveis de ambiente (`.env`)
Copie o arquivo de exemplo e preencha seus dados:

```bash
cp .env.example .env
```

Dica: gere uma chave forte para `TOKEN_ENCRYPTION_KEY` (64 caracteres hex) rodando:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Preencha também seu número em `ALLOWED_WHATSAPP_NUMBERS` (formato DDI + DDD + número, ex: `5511999999999`).

---

### 5. Rodar o Servidor
Localmente em desenvolvimento:
```bash
npm install
npm run dev
```

Ou via Docker (VPS / EasyPanel / Coolify / Railway):
```bash
docker compose up -d --build
```

---

### 6. Conectar sua Conta Google (1 clique)
Com o servidor rodando, abra no navegador:

```
http://localhost:3000/auth/google?key=SUA_ADMIN_API_KEY
```
*(Em produção, troque `http://localhost:3000` pela sua URL pública HTTPS).*

Faça login com sua conta Google e aceite as permissões. Os tokens (incluindo `refresh_token`) serão salvos no Supabase e renovados automaticamente.

---

### 7. Configurar o Webhook na Evolution API
No painel da sua **Evolution API** (ou via API), na instância escolhida (`EVOLUTION_INSTANCE_NAME`):
- **Webhook URL**: `https://sua-url-publica/webhook/evolution`
  - *(Se estiver testando localmente no seu PC, use um túnel como `ngrok http 3000` ou Cloudflare Tunnel).*
- **Events**: marque **`MESSAGES_UPSERT`**
- **Webhook Base64**: opcional (o código aceita tanto base64 embutido quanto busca via `/chat/getBase64FromMediaMessage`).
- Se definir `EVOLUTION_WEBHOOK_SECRET` no `.env`, envie-o no header `x-webhook-secret` ou na query string `?secret=SEU_SEGREDO`.

---

## 💬 Exemplos de Comandos no WhatsApp (Texto ou Áudio)

- *"Quais compromissos tenho amanhã?"*
- *"Agenda uma reunião da Fidus Connect com o João amanhã às 14h com Google Meet, convida joao@cliente.com"* → salva automaticamente como **💼 Compromisso Profissional**
- *"Marca dentista sexta-feira às 16h na Clínica Central"* → salva automaticamente como **🏠 Compromisso Pessoal**
- *"Tenho algum e-mail não lido importante hoje?"*
- *"Cria um Google Doc com a ata da reunião de hoje da Fidus Connect, salva na pasta Fidus Connect do Drive e envia em PDF por e-mail para cliente@empresa.com"* → cria o Doc, guarda na pasta, prepara o e-mail com o PDF anexado e pede sua confirmação **"sim"** antes de disparar!
- *"Apaga aquele e-mail de propaganda da loja X"* → identifica o e-mail e pede sua confirmação antes de mover para a lixeira.

---

## 🧪 Comandos Úteis

```bash
npm run typecheck   # Verifica tipos TypeScript
npm run test        # Executa testes unitários
npm run build       # Compila para dist/
npm start           # Roda versão compilada
```

Disparar resumo diário manualmente via API:
```bash
curl -X POST http://localhost:3000/api/briefing/send \
  -H "x-admin-key: SUA_ADMIN_API_KEY"
```
