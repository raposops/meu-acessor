# 🚀 Deploy na VPS Hostinger com Easypanel (Docker + Traefik)

Guia direto para colocar o **Assessor Fidus** rodando 24/7 com domínio fixo e HTTPS automático (ex: `https://assessor.fidustecnologia.com.br`).

---

## 1. Subir o projeto para um repositório privado no GitHub

> ⚠️ O arquivo `.env` já está protegido no `.gitignore` e **não** será enviado para o GitHub.

Se ainda não enviou para o GitHub:
1. Crie um repositório **privado** no GitHub (ex: `meu-assessor`).
2. No terminal desta pasta (`c:\meu_acessor`), rode:
   ```powershell
   git remote add origin https://github.com/SEU_USUARIO/meu-assessor.git
   git push -u origin main
   ```

---

## 2. Criar o serviço no Easypanel

1. No seu **Easypanel**, abra o projeto (ou crie um projeto `assessor-fidus`).
2. Clique em **+ Service → App** e dê o nome `assessor-fidus`.
3. Em **Source**:
   - Escolha **GitHub** (conecte ao seu repositório privado `meu-assessor`, branch `main`).
   - Em **Build**, selecione **Dockerfile** (`Dockerfile` na raiz).
4. Em **Domains**:
   - Adicione `assessor.fidustecnologia.com.br` (ou o subdomínio de sua preferência) apontando para a porta **`3000`** com **HTTPS** ativado.
   - *(Se não tiver registro wildcard `*.fidustecnologia.com.br`, adicione um registro DNS tipo `A` para `assessor` apontando para o IP da sua VPS Hostinger).*
5. Em **Environment**, cole as variáveis do seu `.env` local, **atualizando apenas estas 3 linhas**:
   ```env
   NODE_ENV=production
   APP_BASE_URL=https://assessor.fidustecnologia.com.br
   GOOGLE_REDIRECT_URI=https://assessor.fidustecnologia.com.br/auth/google/callback
   ```
   > 💡 **Mantenha exatamente a mesma `TOKEN_ENCRYPTION_KEY`** do seu `.env` local! Assim a VPS já lê automaticamente os tokens Google salvos no Supabase sem precisar reconectar do zero.
6. Clique em **Save** e depois em **Deploy**.

---

## 3. Validar o deploy

Abra no navegador:
```
https://assessor.fidustecnologia.com.br/api/health
```
Deve retornar:
```json
{"status":"ok","service":"assessor-fidus-whatsapp","googleConnected":true}
```

---

## 4. Adicionar URI de produção no Google Cloud (recomendado)

No [Google Cloud Console](https://console.cloud.google.com/) → **Credenciais → seu ID do cliente OAuth → URIs de redirecionamento autorizados**, adicione:
```
https://assessor.fidustecnologia.com.br/auth/google/callback
```
Isso garante que, se um dia precisar renovar a autorização Google pela VPS, o link `https://assessor.fidustecnologia.com.br/auth/google?key=SEU_ADMIN_API_KEY` funcionará normalmente.

---

## 5. Apontar o Webhook definitivo na Evolution API

Com a VPS respondendo `ok`, rode apenas este comando aqui no seu computador (ele atualiza a instância `meu_acessor` direto na API da Evolution):

```powershell
npm run webhook:set -- https://assessor.fidustecnologia.com.br
```

Pronto! Seu assessor estará 100% online 24/7 na VPS, com resumo diário automático às 07:30 e confirmações em lote (`sim todos` / `cancelar todos`).
