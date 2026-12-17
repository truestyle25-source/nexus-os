# Fase 1 — Relatório (17/12/2026)

Branch `claude/project-thread-pevldx`. Os commits são **locais** e não foram enviados ao GitHub. Não houve merge, deploy, migração em produção nem alteração de credenciais. Base: main `5d8bbf1`.

## A. Resumo
| Achado | Situação | Commit |
|---|---|---|
| C-08 Duplicar compra e ações sem corpo davam erro 400 | Corrigido | ce9eac5 |
| C-01 Devolução por item só no plano de roupas | Liberado para todos os ramos (decisão de 17/12) | 8deb21f, 02f02c9 |
| Pedido, aprovação e recusa de férias (não existia) | Implementado | 3074156, 84344cc |
| C-05 Status do funcionário não acompanhava as férias | Corrigido | 3074156 |
| C-04 Falta automática ignorava férias, escala, suspensão e fonte do ponto | Corrigido conforme estratégia aprovada | 13db765 |
| C-06 Ponto aceito durante a suspensão | Corrigido (409) | 3074156 |
| C-07 Entrada sem saída ficava sem aviso | Anotado como "Saída não registrada" | 13db765 |
| E-01 UptimeRobot não percebia queda do banco | Monitor trocado para `/health/ready` | sem código |

## B. Problema por problema

### C-08: Content-Type sem corpo
- **Causa:** `frontend/lib/api.ts` mandava `Content-Type: application/json` mesmo sem corpo, e o Fastify recusa JSON vazio com 400.
- **Afetados:** 13 POSTs sem corpo. O número 28 do Stress Lab estava errado, porque os DELETEs já mandavam `{}`.
- **Correção:** o cabeçalho só vai quando há corpo.
- **Testes:** `frontend/tests/api-content-type.test.ts`, 7 casos. Três deles falhavam antes da correção.
- **Prova no navegador:** Duplicar compra respondeu 201 e abriu o pedido para editar (`fotos/c08-duplicar-depois.png`).

### C-01: devolução em todos os ramos
- **Causa:** o bloqueio era do plano: `planos.ts` ligava a devolução e o vale-troca ao ramo `moda`.
- **Correção:** essas rotas ficaram livres em todos os ramos. Grade, comissão, crediário, condicional e vendedores continuam só no ramo de roupas.
- **Testes:** `tests/devolucao-todos-ramos.test.ts`, 13 casos (4 ramos × planos).
- **Laboratório, 5 empresas (`c01-devolucao-5-ramos.txt`):**
  - a devolução foi feita (201), o estoque voltou e o vale foi gerado;
  - devolver mais do que foi vendido deu 422;
  - repetir a devolução deu 422.

### Férias: pedido, aprovação e recusa (implementação nova)
- **Fluxo:** SOLICITADA vira AGENDADA quando aprovada, ou RECUSADA com motivo, ou CANCELADA se o funcionário desiste. A aprovada passa a EM_ANDAMENTO e depois a CONCLUIDA.
- **Telas:**
  - o funcionário pede em **Ponto › Minhas férias**;
  - o RH aprova ou recusa em **RH › Escala e Banco de Horas › Escala**.
- **Regras:**
  - de 5 a 30 dias, sem sobrepor outro período;
  - avisos da CLT, que não bloqueiam: 30 dias de antecedência (art. 135) e 12 meses de empresa (art. 130);
  - ninguém decide o próprio pedido;
  - dois cliques simultâneos aprovam uma vez só;
  - outra empresa não vê os pedidos;
  - tudo fica na auditoria.
- **Migração aditiva `202701380000_ferias_pedido_aprovacao`:** 6 colunas que aceitam vazio e 1 índice. Foi aplicada só nos bancos locais.
- **Testes:** `tests/ferias-pedido.test.ts`.
- **Prova no navegador (Padaria do laboratório):** `fotos/ferias-1` a `ferias-5`. Dois pedidos foram feitos; um foi recusado com motivo e o outro aprovado. O aprovado foi para a escala e o funcionário viu "Aprovada".

### C-05 e C-06
- **Status das férias:** o status do cadastro passa a FÉRIAS no período e volta a ATIVO no fim. Isso roda todo dia antes do fechamento e também ao lançar, aprovar ou cancelar férias. Cada troca vai para a auditoria.
- **Ponto bloqueado:** uma batida em dia de férias ou de suspensão recebe 409, com uma mensagem que mostra o período.
- **Férias concluídas:** passou a ser possível cancelar férias já concluídas, para corrigir um lançamento errado. Antes da mudança de status isso já era possível.

### C-04 e C-07: falta automática
A estratégia aprovada está em `FASE1_RH_CENARIOS_E_COMPATIBILIDADE.md`.
- **Parâmetro `rh.faltaAutomatica`:** fica em Configurações › RH e vem **desligado**.
- **Janela:** 7 dias. Para um período mais antigo, é preciso a rota manual com justificativa, que vai para a auditoria.
- **Fontes do ponto:**
  - batida na tela do NEXUS: grava origem `PONTO`;
  - relógio integrado: grava `PONTO` com o id do equipamento, e só apura dias já sincronizados;
  - lançamento manual: grava `MANUAL`, e não gera falta automática por conta própria.
- **Testes:**
  - `tests/ponto-fechamento-cenarios.test.ts`, com banco: cenários 1–7, 10–16 e 19–21, mais a rota manual;
  - `tests/ponto-fechamento-obrigacao.test.ts`, regras puras: cenários 8, 9, 12, 13, 17 e 18.
- **Relatório de faltas antigas, só de leitura** (`src/scripts/relatorio-faltas-antigas.ts`):
  - no laboratório havia 4.835 faltas antigas, e nenhuma seria criada pela regra nova;
  - 4.607 foram de pessoas sem nenhuma batida real;
  - 228 caíram em feriado nacional;
  - essas pessoas perdiam salário na folha só por não usarem o ponto. É o cenário 22.

### E-01: monitor
- **Mudança:** o UptimeRobot (monitor 804927978) passou de `/health` para `https://nexus-os-virginia.onrender.com/health/ready`. A checagem continua a cada 5 minutos, com alerta por e-mail.
- **Conferência:** antes de salvar, o endereço respondeu `banco: ok` e `rls: ativo`.
- **Sem mudança:** o `/health` continua como liveness, como o CI e o Render exigem.
- **Prova:** `fotos/e01-uptimerobot-health-ready.jpg`.

## C. Testes
- **Servidor, suíte completa:** 967 testes. 925 passaram, 41 foram pulados e 1 falhou.
  - O que falhou é `assinatura.test`: ele pede `INFINITEPAY_CHECKOUT_URL`, que o CI preenche e o laboratório não.
  - Já falhava antes destas mudanças.
- **Telas:** 115 de 115 passaram. `tsc` e o build sem erros.

## D. O que muda para quem usa
- Clientes de mercado e alimentação passam a ter devolução por item e vale-troca.
- O funcionário pode pedir férias na tela de Ponto.
- A falta automática para de acontecer até a empresa ligar a opção. Ao ligar, o controle começa na primeira batida feita com a versão nova.

## E. Para ir ao ar (cada item depende do seu ok)
1. **Push e PR:** enviar a branch e abrir o PR da Fase 1.
2. **Backup:** conferir o backup do dia (verde) antes da migração.
3. **Migração:** aplicar a migração aditiva `202701380000` pelo workflow "Migrar produção".
4. **Merge:** fazer o merge, depois do item 3.
5. **Relatório em produção (opcional):** rodar o relatório de faltas antigas, só de leitura. Estornar qualquer falta depende de autorização sua, item por item.

## F. Pendências que ficam para depois
- Verba de férias na folha, com 1/3 constitucional.
- Desconto da suspensão na folha (Fase 2).
- Feriados estaduais e municipais: ainda não há cadastro.
