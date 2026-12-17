# NEXUS OS — Baseline profissional (Fase 0)

Data: 17/12/2026 (00:30 BRT). Autor: Claude, a pedido do Samuel. **Nenhum código foi alterado nesta fase.**

## 1. Estado do repositório

| Item | Situação |
|---|---|
| `main` (origin) | `5d8bbf1` — **o mesmo commit auditado no Master Stress Lab**. Nenhum commit novo no main desde a auditoria. |
| Branch de trabalho | `claude/project-thread-pevldx` = main + só a pasta `stress-lab/` (laboratório) e este documento. App intocado. |
| Alterações não commitadas | nenhuma |
| PRs abertos que tocam a mesma área | **#124** (DISC, só 2 componentes de relatório no frontend, sem conflito com as fases); dependabot #111 (backend), #91 (frontend), #12–14 (actions) — **o #91/#111 podem conflitar com a Fase 3 (dependências)**; #70 (Clube). |
| Escala do código (auditoria) | 748 rotas, 61 páginas, 196 modelos Prisma, 112 migrações, 33 módulos backend. Continua válido (mesmo commit). |
| Testes | backend 913 com RLS (0 falha), frontend 108; cobertura de linhas 84,6%. |
| Documentação existente | `docs/` tem 28 documentos (OBSERVABILIDADE, BACKUP_E_RECUPERACAO, SEGURANCA_RLS_RUNBOOK, ESCALABILIDADE_E_CARGA, HOMOLOGACAO, DEBITO-TECNICO…). Serão atualizados, não substituídos. |

**Conclusão: todos os achados do relatório de 16/12 continuam abertos.** Nenhum foi corrigido desde então.

## 2. Achados, um a um, no código de hoje

### C-04 CRÍTICO — faltas automáticas indevidas (ABERTO)
- Onde: `backend/src/modules/rh/ponto-fechamento.service.ts` `fecharExpediente()` (linhas 159–237), chamado todo dia por `src/scripts/scheduler.ts` e pela rota `POST /ponto/fechar-expediente` (`rh.routes.ts`).
- Causa raiz confirmada no código:
  1. Busca funcionários com status `ATIVO`, `FERIAS` **e** `AFASTADO` (linha 185) — férias e afastamento entram na apuração.
  2. Dia útil = segunda a sexta fixo (linha 206). **Não lê** a escala do funcionário (`EscalaDia`, com `folga`), a jornada (`JornadaTrabalho.dias`, inclusive 12x36) nem os horários.
  3. Não consulta `Ferias` nem `Suspensao` (os períodos existem em tabelas próprias).
  4. Não há cadastro de **feriados** (não existe modelo Feriado) e não há opção "funcionário/empresa não usa o ponto do NEXUS" (não existe campo para isso).
  5. Janela padrão de **90 dias para trás** a cada execução: uma empresa que começa a usar o NEXUS ganha até 90 dias de faltas de uma vez (limitado só por `dataAdmissao`).
  6. A falta é gravada como registro `Ponto` (`falta=true`, `origem='PONTO'`, texto fixo) — não há vínculo com "qual fechamento gerou", nem auditoria por lançamento.
  7. A folha (`lib/folha.ts`) desconta essas faltas.
- Já bom: idempotente por chave única funcionário+dia (`skipDuplicates`); nunca fecha o dia de hoje.
- **Risco em produção:** se o scheduler já rodou em produção, podem existir faltas indevidas gravadas em empresas reais. A Fase 1 inclui um **relatório somente de leitura** dessas faltas; apagar/estornar exige procedimento auditável e seu ok (regra: não alterar dados de produção sem autorização).

### C-05 ALTO — férias não mudam status (ABERTO)
- `lancarFerias` em `escala-banco.service.ts` grava `Ferias` (status texto `AGENDADA`, sem empresaId; RLS via `Funcionario`, conferido em `prisma/seguranca/01_rls_policies.sql:81`) e nunca muda `Funcionario.status`, não bloqueia ponto e não gera verba de férias na folha.
- **Pedido/aprovação/recusa de férias: NÃO IMPLEMENTADO** — tratado como funcionalidade pendente (não como defeito); só será feito com sua decisão.

### C-08 ALTO — Content-Type sem corpo (ABERTO)
- `frontend/lib/api.ts` ~linha 85: `'Content-Type': 'application/json'` fixo em toda requisição; `api.post/put/patch/delete` mandam `body: undefined` quando não há corpo → Fastify responde 400.
- Afetados: ~28 chamadas sem corpo (Duplicar compra, excluir categoria/cargo/departamento/meta/perfil/código de barras/contato/documento, encerrar promoção, enviar agora, distribuir/cancelar cotação, aceitar pedido QR, reimprimir, desativar QR, sincronizar relógio, aplicar modelo de parâmetros…). Confirmado no navegador (robô) e por API (15/15 nas 5 empresas).
- Correção prevista: mandar o cabeçalho só quando houver corpo (mudança de 1 linha no cliente HTTP + testes). Sem efeito visual.

### C-01 ALTO — devolução só no ramo roupas (ABERTO, **precisa de decisão de negócio**)
- `backend/src/modules/assinatura/planos.ts:158` liga `/vendas/:id/devolvivel|devolucao` ao módulo `moda`. A tela Vendas mostra "Devolver/Estornar" para todos os ramos (`frontend/app/(dashboard)/vendas/page.tsx`, ações `onDevolver`/`onEstornar`).
- A rota em si já controla itens, quantidade, parcial/total, estoque, caixa e histórico (testado no ramo roupas no Bloco C). O bloqueio é **de plano**, foi colocado de propósito.
- Decisão necessária: devolução por item vale para todos os ramos (mercado/padaria/restaurante/rede)? Ou só roupas, e então o botão some nos outros ramos (mudança de tela)? Não vou inventar regra.

### E-01 MÉDIO — monitor não detecta banco fora (ABERTO)
- `src/server.ts:228` `/health` responde 200 sem olhar o banco. **Isso é proposital**: o CI (`.github/workflows/ci.yml:237`) exige que a imagem responda `/health` sem banco (liveness), e o Render reinicia o serviço quando o health check falha — trocar `/health` para depender do banco faria o Render reiniciar o servidor em toda queda do Supabase.
- `/health/ready` já verifica banco, RLS e tarefas atrasadas (503 quando cai).
- Correção certa: manter `/health` como liveness, documentar, e **apontar o UptimeRobot para `/health/ready`** (ação na conta do UptimeRobot: precisa do seu ok; eu faço pelo seu navegador ou te guio).

### C-02 MÉDIO — data 31/02 aceita (ABERTO)
- `gestao.routes.ts:167–172`: valida com `new Date(v)`, que "rola" 31/02 para 03/03. Há ~23 pontos de validação de data parecidos no backend; serão revisados juntos com um validador único de data de calendário.

### D-01 MÉDIO — compra de produto por KG em empresa nova (ABERTO)
- `src/modules/estoque/conversao.service.ts:111–126`: quando a unidade da compra (padrão "UN") difere da unidade do produto ("KG"), exige as duas na tabela `Unidade`, que nasce vazia em empresa nova. A mensagem não diz o que fazer.
- Caminho: unidades padrão por empresa (UN, KG, G, L, ML, CX, PCT) criadas de forma aditiva na abertura e para empresas existentes, e **nunca** tratar UN = KG; quando faltar conversão, mensagem clara.

### C-06 / C-07 MÉDIO — suspensão não bloqueia ponto; saída esquecida não vira inconsistência (ABERTOS)
- Mesma área de C-04/C-05 (`ponto-fechamento.service.ts`, rotas de ponto). Entram junto com C-04 na Fase 1 por compartilharem a regra "dia com obrigação de trabalho".

### A-01 / A-02 / A-03 / A-04 / A-05 (qualidade) — ABERTOS
- Sem ESLint em backend e frontend. postcss 8.4.41 (alerta alto, só build); exceljs (7 moderadas, sem versão corrigida compatível). 80 `.catch(() => {})` ainda presentes (contagem de hoje) + 5 catch vazios. Cobertura baixa: shopee 9,9%, acesso 49,7%, pix-dinâmico 59,2%.

### C-09 / C-10 BAIXO — telas de outro ramo e perfil caixa (ABERTOS)
- O servidor bloqueia certo (403). O problema é a tela mostrar abas/cartões que só dão erro. Corrigir = esconder elementos → **é mudança de tela: só com sua autorização caso a caso.**

### E-02 — desempenho (OBSERVAÇÃO)
- Teto ~200 req/s por processo no container de 4 núcleos; p95 2,9 s com 250 usuários. Não vale como número de produção.

## 3. Integrações — estado conhecido (a auditar a fundo na Fase 7)
| Integração | Estado hoje (sem testar de novo) |
|---|---|
| Asaas (cobrança da plataforma) | Implementada; **sandbox** ligado no Render; webhook testado 200. Produção depende de CNPJ (2027). |
| E-mail (Resend) | Implementada e em uso (domínio verificado). |
| Focus NFe (NFC-e/NF-e) | Implementada, **não homologada**: falta certificado A1/CNPJ. BLOQUEADO POR DEPENDÊNCIA. |
| PIX dinâmico / Mercado Pago / InfinitePay / Point / TEF | Implementadas em código, **sem credenciais ligadas**: não homologadas. Maquininhas (ConnectTEF) pausado por você. |
| Google Maps | Chave salva, Google recusa (faturamento). BLOQUEADO. |
| Mercado Livre, Shopee, Shopify, Nuvemshop, Melhor Envio, iFood, WhatsApp | Código existe em graus diferentes; nenhuma homologada com conta real. |
| IA (Gemini/NEXUS) | Em uso em produção; não testada no laboratório (sem chave em homologação). |

## 4. Riscos de regressão por fase
- **C-04/C-05/C-06/C-07 (RH):** mexe na folha. Risco: deixar de marcar falta real. Proteção: testes para os 10 cenários pedidos + conferir a folha do laboratório antes/depois. Nenhuma falta já gravada é apagada sem procedimento e ok.
- **C-08:** cliente HTTP usado por todas as telas. Risco baixo (só tira um cabeçalho quando não há corpo), mas testo GET/POST/PUT/PATCH/DELETE com e sem corpo e rodo o robô de telas de novo.
- **C-01:** liberar devolução muda o que cada plano oferece (regra comercial). Só com decisão.
- **E-01:** não mudar `/health` (quebraria CI e o health check do Render).
- **D-01:** migração **aditiva** (inserir unidades padrão) — precisa de backup verde e seu ok para aplicar em produção.
- **Fase 3 (dependências):** conflita com PRs do dependabot #91/#111; atualizar só postcss de forma pontual.
- **C-09/C-10:** mudança de tela → autorização caso a caso.

## 5. Plano de execução
Cada fase = 1 PR separado (branch `claude/project-thread-pevldx`), commits por problema, sem merge/deploy/migração em produção sem seu ok. Cada problema: reproduzir no laboratório → causa → correção → teste específico → suíte completa → laboratório de novo → evidência.

| Fase | Conteúdo | Depende de você |
|---|---|---|
| 1 | C-08 (primeiro, é o mais simples e destrava botões), C-04 + C-06 + C-07 (regra única "dia com obrigação de trabalho": escala/folga/jornada, férias, suspensão, afastamento, feriado, "não usa ponto", janela retroativa limitada, rastreio da origem), C-05 (status de férias), E-01 (documentar + monitor) | Decisão do C-01; ok para trocar o monitor; ok para o relatório de faltas já gravadas em produção (só leitura) |
| 2 | C-02 (validador de data único), D-01 (unidades padrão) | ok da migração aditiva (D-01) |
| 3 | ESLint (só avisando no início), postcss, 85 erros engolidos, testes nas áreas fracas | — |
| 4 | Nova auditoria multiempresa/multifilial (10 cenários) | — |
| 5 | Matriz de permissões; C-09/C-10 | autorização de tela caso a caso |
| 6 | Desempenho (antes/depois, sem cache em financeiro) | — |
| 7 | Integrações: status verdadeiro + lista do que precisa de credencial | credenciais/contratos |
| 8 | Resiliência (queda no meio de venda/fechamento, webhooks duplicados, RPO/RTO) | — |
| 9 | Observabilidade (id de requisição, logs sem dados sensíveis, alertas) | — |
| 10 | Laboratório completo de novo + `docs/auditoria/MASTER_STRESS_LAB_FINAL.md` | — |

## 6. Decisões pedidas antes/durante a Fase 1
1. **C-01:** devolução por item liberada para todos os ramos, ou só roupas (escondendo o botão nos outros)?
2. **C-04:** funcionário que não usa o ponto do NEXUS — o padrão deve ser "não marcar falta" até a empresa ligar o controle de ponto?
3. **C-04:** quantos dias para trás o fechamento pode apurar (hoje 90)?
4. **E-01:** posso trocar o monitor do UptimeRobot para `/health/ready`?
