# Fase 7 — Auditoria das integrações externas

Data: 17/12/2026. Base: main `e6695c0` (Fase 6 no ar). Commits locais desta fase: `4ced48d` (F7-01), `284538e` (F7-02).
Nada foi enviado ao GitHub, nada foi publicado, nenhuma credencial foi criada ou alterada, nenhuma transação real foi feita e nenhum documento fiscal foi emitido.

## Como foi auditado

- Leitura do código de cada integração (cliente HTTP, rotas, webhooks, agendadores, gravação no banco).
- Para cada uma, os 12 pontos pedidos: autenticação, configuração, comunicação, validação da resposta, webhooks, idempotência, logs, falhas, retentativas, segurança das credenciais, atualização do banco e reconciliação.
- Testes automáticos com o `fetch` substituído dentro do teste (nenhuma chamada sai do container), mais os testes que já existiam.
- O estado de produção vem do que foi conferido nas sessões anteriores (Render, Central, UptimeRobot). Nesta fase não entrei no painel de nenhum provedor.
- Regra seguida: rota ou código pronto **não** conta como "funciona". Só conta como homologada a integração que já respondeu de verdade a um provedor real.

## A. Classificação de cada integração

| Integração | Classificação | Por quê (evidência) |
|---|---|---|
| **Gemini (IA)** | Implementada e homologada (em uso em produção) | Assistente NEXUS, relatórios, foto do produto e importação usam a chave do servidor (GEMINI_API_KEY no Render) e respondem em produção. |
| **E-mail da plataforma (Resend)** | Implementada e homologada | Domínio nexusos.app.br verificado no Resend (08/12), EMAIL_FROM no Render, alerta de erro por e-mail ligado. Ainda falta um teste ponta a ponta do "Esqueci minha senha" em produção. |
| **Asaas da plataforma (mensalidade do NEXUS)** | Homologada em sandbox; produção bloqueada por credenciais (CNPJ) | Chave, ambiente e token do webhook sandbox no Render; webhook testado com 200 em 05/12. Conta de produção depende do CNPJ (2027). |
| **Asaas da empresa (cobrança no Financeiro, PIX no PDV)** | Implementada, mas não homologada; bloqueada por credenciais | Nenhuma loja conectou uma conta. O teste automático chama o sandbox real com chave inexistente e recebe 401 real; sem chave válida não há prova de cobrança paga. |
| **Mercado Pago (link de pagamento, PIX no PDV, maquininha Point)** | Implementada, mas não homologada; bloqueada por credenciais | Nenhuma conta conectada. Código consulta todo pagamento na API antes de dar baixa. |
| **PIX** | Implementada via Asaas ou Mercado Pago, não homologada; PIX direto no banco bloqueado por contrato | PIX dinâmico no PDV e cobrança PIX dependem de uma das duas contas acima. Open Banking/PIX direto aparece como bloqueio externo na Central. A rota antiga `/api/v1/webhooks/pix/:tenantId` responde 503 de propósito (sem assinatura não aceita aviso). |
| **Focus NFe (NFC-e / NF-e)** | Implementada, mas não homologada; bloqueada por credenciais e contrato | Sem certificado A1, sem CNPJ e sem conta Focus (nem revenda, FOCUS_REVENDA_TOKEN). Em produção o provedor de teste é proibido por código. Nenhuma nota emitida. |
| **InfinitePay** | Não implementada como integração (só link) | É só o link fixo de checkout da mensalidade (INFINITEPAY_CHECKOUT_URL). Não há API nem webhook: o pagamento por esse link **não** libera o acesso sozinho; a liberação depende do Asaas da plataforma ou de ação manual. |
| **TEF** | Não implementada | ConnectTEF foi pesquisado (10/12) e pausado por você. Hoje cartão com integração só pela Point do Mercado Pago. |
| **Mercado Livre** | Implementada, mas não homologada; bloqueada por credenciais | OAuth da plataforma pronto (MERCADOLIVRE_CLIENT_ID/SECRET/REDIRECT_URI no servidor). Sem aplicativo ML cadastrado em produção, ninguém conecta. |
| **Shopee** | Implementada, mas não homologada; bloqueada por contrato | Precisa de Partner ID/Key (SHOPEE_PARTNER_ID/KEY), liberados só após aprovação como parceiro Shopee Open Platform. |
| **Shopify** | Implementada, mas não homologada; bloqueada por credenciais | Conecta com token de app personalizado da loja; nenhuma loja conectada. |
| **Nuvemshop** | Implementada, mas não homologada; bloqueada por credenciais | Conecta com token do app; nenhuma loja conectada. |
| **Melhor Envio** | Parcial: teste de conexão e cotação implementados, não homologados; etiqueta **não implementada** | Só cota frete. Compra de etiqueta, rastreio e webhook não existem. |
| **iFood** | Implementada, mas não homologada; bloqueada por contrato | Precisa do credenciamento do iFood (Client ID/Secret do aplicativo + merchantId). Polling de eventos com confirmação (ack) só depois de gravar. |
| **WhatsApp (Cloud API da Meta)** | Implementada, mas não homologada; bloqueada por credenciais | Precisa de número verificado na Meta (Phone Number ID, token, verify token, App Secret). |
| **E-mail da loja (SMTP/IMAP)** | Implementada, mas não homologada | Teste real de conexão SMTP e IMAP existe; nenhuma loja conectou caixa de e-mail. |
| **Google Maps (taxa de entrega por km)** | Implementada, mas não homologada; bloqueada por credenciais | A chave salva na Central é recusada pelo Google (faturamento sem cartão). Sem chave válida, a taxa por bairro continua funcionando. |

Resumo: **2 homologadas** (Gemini, Resend), **1 homologada só em sandbox** (Asaas da plataforma), **13 implementadas sem homologação** (todas paradas por chave, contrato ou certificado), **2 não implementadas** (TEF; InfinitePay como API) e **1 parcial** (Melhor Envio sem etiqueta). **Nenhuma está simulada**: não há caminho em produção que finja sucesso (o provedor fiscal de teste é bloqueado em produção por código).

## B. Os 12 pontos, integração por integração

Legenda: ✅ ok no código · ⚠️ ressalva · ❌ defeito (corrigido nesta fase, com número) · — não se aplica.

| Ponto | Asaas | Mercado Pago | Focus NFe | ML | Shopee | Shopify / Nuvemshop | Melhor Envio | iFood | WhatsApp | E-mail SMTP/IMAP | Resend | Google Maps | Gemini |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 Autenticação | ✅ access_token | ✅ Bearer | ✅ Basic (token) | ✅ OAuth + renovação | ✅ HMAC assinado | ✅ token da loja | ✅ Bearer | ✅ client credentials com cache | ✅ Bearer | ✅ usuário/senha TLS | ✅ chave do servidor | ✅ chave | ✅ chave em cabeçalho |
| 2 Configuração | ✅ Central, ambiente SANDBOX/PRODUÇÃO | ✅ Central | ✅ Central + revenda | ✅ OAuth na Central | ✅ OAuth | ✅ Central | ✅ Central | ✅ Central | ✅ Central | ✅ Central (destino conferido, sem SSRF) | ✅ Render | ✅ Central | ✅ Render |
| 3 Comunicação (tempo limite) | ✅ 15 s | ✅ 15 s | ✅ | ❌→✅ **F7-01** | ✅ | ✅ 20 s | ✅ | ✅ 15 s | ✅ | ✅ 10/20 s | ❌→✅ **F7-01** | ✅ 10 s | ✅ |
| 4 Validação da resposta | ✅ consulta na API, valor ao centavo | ✅ idem | ✅ autorizado/rejeitado/processando | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ JSON conferido, senão resposta local |
| 5 Webhooks | ✅ token comparado em tempo constante | ✅ x-signature quando a assinatura secreta é salva | — (consulta pela ref) | ✅ fila com dedupe | — (polling) | — (importação a cada 15 min) | — | — (polling) | ✅ HMAC + verify token | — | — | — | — |
| 6 Idempotência | ✅ chave por pagamento (BAIXA/ESTORNO/DUPLICADO) | ✅ idem + X-Idempotency-Key no PIX | ✅ ref fixa por venda, nunca reenvia às cegas | ✅ | ✅ | ✅ | — | ✅ ack só depois de gravar | ✅ wamid único | ✅ | — | — | — |
| 7 Logs | ✅ histórico IntegracaoEvento sem segredo | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ consumo registrado |
| 8 Tratamento de falhas | ❌→✅ **F7-02** | ❌→✅ **F7-02** | ✅ vira DESCONHECIDO e consulta antes de reenviar | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ cai para taxa por bairro | ✅ resposta local honesta |
| 9 Retentativas | ✅ provedor reenvia (F7-02) | ✅ idem | ⚠️ manual ("Consultar" na Atenção fiscal) | ✅ fila + backoff | ✅ agendador | ✅ backoff até 6 h | — | ✅ próximo polling | ✅ | — | — | — | ✅ 429/5xx com espera |
| 10 Segurança das credenciais | ✅ AES-256-GCM, só mascarado | ✅ | ✅ (A1 e CSC ficam na Focus, não no NEXUS) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 11 Atualização do banco | ✅ baixa condicional em transação | ✅ | ✅ um documento por venda | ✅ | ✅ | ✅ | — | ✅ | ✅ status só avança | ✅ | — | ✅ | — |
| 12 Reconciliação | ✅ botão "Atualizar status no Asaas" | ⚠️ sem botão nem rotina (ver pendência P-1) | ⚠️ manual | ✅ sincronização periódica | ✅ | ✅ | — | ✅ | ✅ | — | — | — | — |

Também conferido: o logger tem `redact` para campos sensíveis; nenhum `log` grava token, chave ou senha; segredo nunca volta em resposta da API (teste `integracoes-central`).

## C. Defeitos encontrados e corrigidos

### F7-01 — Chamadas a serviços externos sem tempo limite (commit `4ced48d`)

**Encontrado:** varredura de todos os `fetch(` do servidor. Doze chamadas não tinham tempo limite:
- Envio de e-mail pelo Resend (`lib/email.ts`).
- Arquivos (Supabase Storage e S3): enviar, baixar, apagar e gerar links (`lib/storage.ts`).
- Mercado Livre: trocar código por token, validar conta, renovar token, testar conexão e revogar (`mercadolivre.service.ts`), e o cliente geral da API (`mercadolivre-api.client.ts`).

**Risco:** se o provedor travar sem responder, a requisição do usuário fica presa até o Render derrubar, e o agendador do ML para de rodar para todas as lojas.

**Correção:** `signal: AbortSignal.timeout(...)`. Os limites são 15 s em geral, 60 s para enviar arquivo e 15 s no ML. No ML, tempo esgotado conta como falha de rede e entra no backoff que já existia.

### F7-02 — Aviso de pagamento se perdia quando a consulta ao provedor falhava (commit `284538e`)

**Encontrado:** o webhook do Asaas e o do Mercado Pago nunca acreditam no corpo do aviso. Eles consultam o pagamento na API do provedor e só então dão baixa, o que é correto. Porém, se essa consulta falhava por rede, tempo esgotado, limite (429) ou erro 5xx do provedor, o webhook respondia **200**. Para o provedor, 200 quer dizer "recebido": ele não reenvia. Resultado: o título ficava PENDENTE mesmo pago. No Mercado Pago o Financeiro nem tem botão de consulta manual.

**Correção:**
- `cobrancas.service.ts`: a falha de consulta passa a dizer se é transitória (rede, 429 ou 5xx).
- `central.routes.ts`: nesses casos o webhook responde **503**, e o provedor reenvia o aviso. A baixa já era idempotente, então o reenvio nunca baixa duas vezes.
- 401, 403 e 404 continuam 200, porque reenviar não resolveria (chave errada ou pagamento inexistente). Isso também evita que o Asaas pause a fila de avisos por erro permanente.
- Webhook da mensalidade (Asaas da plataforma): conferido, já respondia erro quando a consulta falha, então já era reenviado.

## D. Testes (comandos e resultados reais)

| Teste | Comando | Resultado |
|---|---|---|
| F7-01 tempo limite | `/root/lab/suite.sh tests/f7-tempo-limite-externo.test.ts` | 3/3 passam com a correção; **0/3 sem ela** (conferido com `git stash`) |
| F7-02 reenvio do aviso | `/root/lab/suite.sh tests/f7-webhook-reenvio.test.ts` | 4/4 passam com a correção; **0/4 sem ela** |
| Cobranças e webhooks (antigo) | `/root/lab/suite.sh tests/integracoes-fase-c2.test.ts` | 8/8 (ajustado: sem internet no container o aviso agora recebe 503, e o título segue PENDENTE) |
| Central e PIX | `tests/integracoes-central.test.ts tests/pix-provedores-contrato.test.ts` | passam |
| Suíte completa | `/root/lab/suite.sh` | 1010 testes: 968 passam, 1 falha (`assinatura.test.ts`, antiga: precisa da InfinitePay real), 41 pulados |

O teste F7-02 cobre:
- Asaas: rede caiu → 503; 502 → 503; 429 → 503; título continua PENDENTE; o reenvio com o pagamento confirmado → 200 e PAGO; um terceiro aviso → 200 e **1 baixa só**.
- Asaas: 401 e 404 do provedor → 200; cada falha fica no histórico da integração.
- Mercado Pago: rede caiu → 503; 500 → 503; reenvio aprovado → PAGO; 403 → 200; 1 baixa só.

### D2. Suíte completa

`/root/lab/suite.sh` (banco nexus_os_test, papel nexus_app com RLS, concorrência 1): **1010 testes: 968 passam, 1 falha, 41 pulados.** A falha é `tests/assinatura.test.ts`, a mesma de todas as fases (o teste exige o checkout real da InfinitePay). Na Fase 6 eram 1003 testes; os 7 novos são desta fase.

## E. Fotos

Esta fase não mudou nenhuma tela. Não há fotos novas.

## F. Segurança

- Nenhuma credencial criada, alterada ou exibida. Os testes usam valores gerados na hora e `fetch` substituído; nenhuma chamada a provedor real foi feita nos testes novos.
- Nenhuma transação financeira e nenhum documento fiscal.
- O 503 só é devolvido depois que o aviso passou pela verificação (token do Asaas ou assinatura do Mercado Pago, quando salva). Quem não tem o token continua recebendo 401/404 e não consegue provocar consultas repetidas.
- gitleaks: sem vazamentos nos dois commits.

## G. Lista do que só o proprietário pode fornecer

| # | Integração | O que falta | Onde colocar | Depende de |
|---|---|---|---|---|
| 1 | Focus NFe | Certificado A1, CNPJ, conta Focus (ou revenda: FOCUS_REVENDA_TOKEN), CSC de cada loja, homologação na SEFAZ | Central › Focus NFe / Render | CNPJ (2027) |
| 2 | Asaas da plataforma em produção | Chave de produção, token do webhook, ASAAS_PLATAFORMA_AMBIENTE=PRODUCAO | Render | CNPJ |
| 3 | Asaas / Mercado Pago da loja | Conta de cada loja (sandbox primeiro) | Central | Loja piloto |
| 4 | Maquininha Point | Point vinculada à conta Mercado Pago da loja | Central | Loja piloto |
| 5 | TEF | Decisão de retomar o ConnectTEF (pausado) e contrato | — | Você |
| 6 | Mercado Livre | Aplicativo no portal de desenvolvedores ML (Client ID/Secret, URL de retorno) | Render | Conta ML |
| 7 | Shopee | Aprovação como parceiro Shopee Open Platform (Partner ID/Key) | Render | Contrato |
| 8 | iFood | Credenciamento como integradora (Client ID/Secret) + merchantId da loja | Central | Contrato |
| 9 | WhatsApp | Número verificado na Meta, Phone Number ID, token permanente, App Secret | Central | Conta Meta Business |
| 10 | Google Maps | Faturamento ativo no Google Cloud (cartão) e chave com Geocoding + Routes | Central | Você |
| 11 | Shopify / Nuvemshop / Melhor Envio / SMTP | Dados da loja de cada cliente | Central | Cliente |
| 12 | InfinitePay | Se quiser liberação automática: API/webhook da InfinitePay (hoje é só link) | — | Decisão sua |

Testes de homologação preparados para quando houver chave (todos em sandbox, sem dinheiro real):
1. Asaas sandbox da loja: conectar → gerar cobrança PIX de R$ 5 → pagar no painel sandbox → conferir baixa automática e histórico.
2. Mercado Pago (usuário de teste): link de pagamento → pagar com cartão de teste → conferir baixa; repetir com a internet do servidor simulando falha não é possível em produção, por isso o teste F7-02 cobre esse caso no laboratório.
3. Focus NFe homologação: uma NFC-e de teste por ramo, cancelar em seguida.

## H. Pendências propostas (precisam do seu ok, não feitas)

- **P-1 Mercado Pago sem reconciliação:** hoje a baixa depende só do aviso. Proposta: rotina a cada 30 min que procura pagamentos por `external_reference` dos títulos com link do Mercado Pago ainda pendentes, ou o botão "Atualizar status" também para o Mercado Pago (este muda a tela).
- **P-2 Nota fiscal em DESCONHECIDO:** a consulta é manual na tela Atenção fiscal. Proposta: consulta automática a cada 10 min pela referência, sem nunca reenviar.
- **P-3 Melhor Envio:** compra de etiqueta e rastreio não existem; só cotação.
- **P-4 InfinitePay:** é só link; sem confirmação automática.

## Status da fase

**APROVADO COM RESSALVAS / BLOQUEADO POR DEPENDÊNCIA EXTERNA.** O código das integrações está sólido e os dois defeitos achados foram corrigidos com teste. Porém só 2 integrações estão homologadas de verdade; as outras dependem de chaves, contratos ou certificado listados em G.
