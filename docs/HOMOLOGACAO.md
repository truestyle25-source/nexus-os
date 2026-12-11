# Ambiente de homologação do NEXUS OS

Plano nota 10, etapa 1.2 (11/12/2026). Uma cópia do NEXUS, com **banco próprio**, onde cada versão é
testada antes de ir para produção. O código já está pronto; criar os serviços é com o dono (custa
cadastro no Supabase, no Render e na Vercel, e um registro de DNS opcional).

## 1. Como fica

| Parte | Produção (hoje) | Homologação |
|---|---|---|
| App (Vercel) | app.nexusos.app.br | homologacao.nexusos.app.br (ou o endereço `*.vercel.app` do projeto novo) |
| API (Render) | nexus-os-virginia | **nexus-os-homologacao** (`infra/homologacao/render.yaml`) |
| Banco (Supabase) | projeto de produção | **outro projeto** Supabase, plano grátis |
| Migrações | workflow "Migrar produção" | workflow **"Migrar homologação"** |
| Validação | — | workflow **"Validar homologação"** (testes de tela contra a homologação) |

## 2. Travas que o próprio servidor aplica

Com `NEXUS_AMBIENTE=homologacao` (`backend/src/lib/ambiente.ts`):

- a Central de Integrações **recusa** salvar qualquer integração em produção (Focus, Asaas, Mercado Pago…);
- a nota fiscal sai **sempre** na homologação da Focus, mesmo se o cadastro vier copiado de produção;
- a cobrança da plataforma (Asaas) fica **sempre** no sandbox;
- `/health` responde `"ambiente": "homologacao"` (o workflow de validação confere isso antes de rodar);
- o workflow "Migrar homologação" **para** se o banco apontar para o mesmo servidor de produção.

Testado em `backend/tests/ambiente-homologacao.test.ts`.

## 3. Passo a passo para criar (dono)

1. **Supabase:** criar um projeto novo "nexus-homologacao" (região São Paulo). Copiar a *connection string*
   direta (porta 5432) e a do pooler (6543).
2. **GitHub:** Settings › Secrets and variables › Actions:
   - Secret `HOMOLOGACAO_DATABASE_URL` = a connection string **direta**.
   - Variables `HOMOLOGACAO_APP_URL` e `HOMOLOGACAO_API_URL` (preencher depois dos passos 4 e 5).
3. **GitHub Actions › Migrar homologação › Run workflow** (branch `main`). Cria as tabelas e o RLS.
   Depois, uma vez, rodar `prisma/seguranca/02_papeis.sql` no SQL Editor do projeto novo, como foi feito em produção.
4. **Render:** New › Blueprint › este repositório › caminho `infra/homologacao/render.yaml`. Preencher no painel:
   `DATABASE_URL` (pooler), `DIRECT_URL` (direta), `JWT_SECRET` e `CREDENTIALS_ENCRYPTION_KEY`
   (**valores novos**, diferentes dos de produção), `API_PUBLIC_URL` (o endereço `.onrender.com` do serviço novo),
   `RESEND_API_KEY` (pode ser a mesma).
5. **Vercel:** Add New › Project › este repositório, pasta `frontend`, variável
   `NEXT_PUBLIC_API_URL` = endereço do serviço do passo 4. Opcional: domínio `homologacao.nexusos.app.br`
   (CNAME no Registro.br, como foi feito com o `www`).
6. Pôr o endereço do app em `FRONTEND_URLS` do serviço de homologação no Render.

## 4. Publicar uma versão em homologação

1. Abrir o PR normalmente (o CI roda os testes de tela num banco vazio).
2. Se o PR tem migração: **Migrar homologação** escolhendo a branch do PR.
3. Render (homologação) › Manual Deploy › branch do PR. Vercel: o *preview* do PR já serve; ou
   promover a branch no projeto de homologação.
4. **Validar homologação** › Run workflow. Ele cria uma loja de teste de cada ramo e roda venda, mesa,
   troca e todas as telas. Verde = pode pedir o ok para produção.
5. Conferência manual rápida (5 min): login, uma venda, uma nota em homologação (Focus de homologação
   conectada na Central com o token de homologação), Dashboard.

Obs.: em homologação o servidor roda com `NODE_ENV=production`, então o limite de cadastros por IP vale.
Se a validação rodar várias vezes seguidas, espere alguns minutos entre uma e outra.

## 5. Isolamento de dados

- Banco separado: nenhum dado de cliente de produção vai para a homologação (não copiar backup de produção
  para lá; se precisar de volume, use a importação por planilha).
- Chaves separadas: `JWT_SECRET` e `CREDENTIALS_ENCRYPTION_KEY` próprios. Um token de homologação não abre
  produção e vice-versa; credenciais cifradas num ambiente não abrem no outro.
- Integrações só em homologação/sandbox (trava do item 2).

## 6. Custo

Supabase grátis + Render grátis + Vercel Hobby: **R$ 0** (o servidor dorme sem uso, o que é aceitável em
homologação). O único custo opcional é nenhum: o domínio já é seu.
