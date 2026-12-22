# Fase 8 — Resiliência e recuperação

Data: 22/12/2026. Base: main `921a7fd` (Fase 7 no ar). Commits locais desta fase: `c566883` (F8-01), `d91117d` (F8-02 e cenários do laboratório), `6309b5f` (F8-03 e documentação), mais este relatório.
Nada foi enviado ao GitHub nem publicado. Nenhuma migração. Nenhum teste tocou a produção: a produção só foi **lida** pelo histórico do GitHub Actions (execuções do backup).

## A. O que foi encontrado

### Testado no laboratório (5 empresas, 17 caixas vendendo ao mesmo tempo)

| # | Situação | Resultado |
|---|---|---|
| 1 | Banco desligado por 10 s no meio das vendas | ✅ Durante a queda, os pedidos recebem erro em até 0,32 s, sem travar. Quando o banco volta, o servidor fica pronto em 0,07 s e a primeira venda sai em 0,19 s. 1.917 vendas gravadas: **0 duplicada, 0 sem itens, 0 sem receita no financeiro, 0 chave confirmada sem venda, estoque exato, 0 negativo** |
| 2 | Servidor morto à força (SIGKILL) por 10 s no meio das vendas | ✅ Pronto 0,83 s depois de religado. 1.749 vendas, mesmas conferências, todas zeradas. Quem estava logado continuou logado: os mesmos tokens venderam depois da volta |
| 3 | Erro do banco no último passo da venda (gatilho temporário que recusa a receita no financeiro) | ✅ A venda inteira é desfeita: 0 venda, 0 item, estoque intacto. O reenvio com a mesma chave grava **1** venda; o terceiro envio devolve a mesma venda |
| 4 | Conexão do caixa cortada depois de 1, 5, 15, 40 e 80 ms | ✅ O servidor termina a venda. A consulta pela chave responde CONFIRMADA e o reenvio devolve a mesma venda. 5 vendas para 5 chaves |
| 5 | Mesma venda enviada 20 vezes ao mesmo tempo | ✅ 1 venda (1 × 201, 19 × 409) |
| 6 | Erro no meio do fechamento de caixa | ✅ O caixa continua ABERTO, sem valor contado e sem divergência gravada. Refazer fecha uma vez, e o segundo fechamento é recusado (422) |
| 7 | Servidor morto 0, 2, 5, 10 e 25 ms depois de pedir o fechamento | ✅ Sempre coerente: nos 4 primeiros o caixa ficou ABERTO sem nada gravado; no de 25 ms ficou FECHADO completo. Refazer concluiu sem duplicar |
| 8 | 10 fechamentos simultâneos do mesmo caixa | ✅ 1 fechamento (1 × 200, 9 × 422) |
| 9 | Restaurar backup de verdade (o mesmo script do backup diário de produção, contra o banco do laboratório) | ✅ 197 tabelas, 311 chaves estrangeiras, 111 migrações, 148.875 linhas, 0 divergência |
| 10 | RLS depois da restauração | ❌→✅ **F8-02**: o teste não conferia. Agora confere e prova o isolamento |
| 11 | Webhooks repetidos | ✅ Cobertos por testes já existentes e da Fase 7 (5 avisos simultâneos = 1 baixa; aviso repetido não baixa duas vezes; WhatsApp com identificador único; fila do Mercado Livre com dedupe) |
| 12 | Falha na sincronização com marketplaces | ✅ Coberta por testes (fila e backoff do Mercado Livre, importação das lojas com backoff até 6 h). Não há conta real conectada para testar de ponta a ponta (ver Fase 7) |

### Defeitos

**F8-01 — Venda do PDV presa para sempre depois de ~30 s de queda (corrigido).**
O PDV guarda a venda na fila do navegador e reenvia com a mesma chave. Porém, depois de 5 falhas passageiras (com esperas de 1, 2, 4, 8 e 16 s, ou seja, cerca de 30 s), a venda virava DIVERGENCIA. Uma venda em DIVERGENCIA **nunca mais era enviada** e não há tela para resolvê-la. O resultado é uma venda paga pelo cliente que não chega ao servidor: o estoque e o financeiro ficam sem ela.
Isso acontecia com qualquer queda de mais de meio minuto (banco, servidor reiniciando no Render, deploy). No cenário 1, 12 vendas ficaram com a chave "em processamento" por 15 min. Com 5 tentativas em 30 s, todas teriam virado DIVERGENCIA.

**F8-02 — O backup diário não conferia o RLS restaurado (corrigido).**
O teste de restauração conferia tabelas, chaves, migrações e linhas, mas não o isolamento entre empresas. Um backup sem as políticas, ou com o RLS desligado numa tabela, passaria como aprovado.

**F8-03 — O backup diário não acontece todo dia no horário (melhorado).**
O agendamento pede 06:17 UTC, mas entre 22/11 e 21/12 o GitHub começou o backup entre 02:00 e 23:41 UTC. Em 01/12 não houve execução agendada. O maior intervalo entre dois backups foi de 31,5 h (30/11 19:27 → 02/12 02:57). A documentação prometia RPO de 24 h.

### Pontos conhecidos, não alterados (com justificativa)

- **Chave "em processamento" por até 15 min.** Se a queda acontece no instante em que uma venda está sendo gravada, a chave fica "em processamento" por até 15 min (`TTL_PROCESSANDO_MS`). Nada fica gravado pela metade: a transação é desfeita pelo Postgres. Com a F8-01, o PDV continua reenviando e a venda entra depois desse prazo (no laboratório: 12 e 15 vendas, nas duas quedas).
  Encurtar o prazo exige mudar a forma como uma chave é retomada, para que um processamento antigo nunca confirme depois de outro, e isso afeta também o Mercado Livre, a WooCommerce e o caixa. Fica como **proposta P-1**, para fazer com calma e teste próprio.
- **Erro 500 durante a queda do banco.** O servidor responde 500 ("erro interno"), e não 503 ("indisponível, tente de novo"). Para o PDV é igual, porque os dois códigos são falha passageira. Fica como proposta P-2, para a Fase 9 (observabilidade).
- **A fila do PDV só reenvia quando algo acontece na tela.** Ela reenvia quando o caixa faz a próxima venda, quando a aba volta ao foco ou quando a internet volta. Num caixa parado, as vendas pendentes esperam o próximo movimento. Não muda o resultado, só o momento.

## B. Arquivos alterados

| Arquivo | Mudança |
|---|---|
| `frontend/lib/pdv/syncQueue.ts` | Falha passageira fica em ERRO e é reenviada com espera crescente (até 1 min) sem limite; só recusa definitiva vira DIVERGENCIA. `maxTentativas` agora só marca o erro como `persistente` |
| `frontend/tests/pdv-fila.test.ts` | Teste novo do F8-01 |
| `backend/scripts/backup-producao.sh` | Conferência do RLS restaurado e prova de isolamento com papel temporário; campos novos no relatório JSON |
| `.github/workflows/backup.yml` | Segunda execução agendada às 18:17 UTC |
| `docs/BACKUP_E_RECUPERACAO.md` | RPO medido, pendências atualizadas, registro dos testes e seção 9 (Fase 8) |
| `stress-lab/fase8/` | `comum.mjs`, `c1-quedas.mjs` (queda do banco e do servidor), `c3-falhas.mjs` (cenários 3 a 8) e `resultados/` |

Nenhuma tela mudou: nenhum JSX, estilo ou texto visível foi alterado.

## C. Como foi corrigido

- **F8-01:** em `processarFila`, uma operação em ERRO é sempre elegível depois da espera (`atrasoRetryMs`, de 1 s até 1 min). Em `tratarFalha`, o estado é DIVERGENCIA só quando a resposta é definitiva (400, 403, 404, 422 ou uma rejeição registrada no servidor). O reenvio usa sempre a mesma chave de idempotência, então não duplica (provado nos cenários 1 a 5).
- **F8-02:** depois de restaurar no banco descartável, o script:
  1. compara com a origem o número de tabelas com RLS e de políticas, e confere as 3 funções de contexto;
  2. cria um papel temporário (sem superusuário e sem BYPASSRLS, que não é dono das tabelas) com permissão só de leitura;
  3. com o contexto de uma empresa, conta as linhas de **outras** empresas em todas as tabelas com `empresaId`, com ou sem RLS ligado. O resultado tem que ser 0;
  4. sem contexto, conta todas as linhas. O resultado tem que ser 0;
  5. linhas com `empresaId` nulo, que são globais de propósito (como os termos da plataforma), ficam fora da conta;
  6. no fim, apaga o papel e o banco descartável.
- **F8-03:** dois horários no agendamento. O grupo de concorrência já impede dois backups ao mesmo tempo.

## D. Testes (comandos e resultados reais)

| Teste | Comando | Resultado |
|---|---|---|
| Queda do banco | `node stress-lab/fase8/c1-quedas.mjs banco` | 17 caixas, 1.929 tentativas, 1.917 vendas, integridade **ok** (`resultados/c1-queda-banco.json`) |
| Servidor morto | `node stress-lab/fase8/c1-quedas.mjs backend` | 17 caixas, 1.764 tentativas, 1.749 vendas, integridade **ok** (`resultados/c1-queda-backend.json`) |
| Cenários 3 a 8 | `node stress-lab/fase8/c3-falhas.mjs` | 6 de 6 aprovados (`resultados/c3-falhas.json`) |
| F8-01 | `npx tsx --test tests/pdv-fila.test.ts` | Teste novo falha sem a correção e passa com ela; 9/9 nos testes da fila |
| F8-02, positivo | `bash backend/scripts/backup-producao.sh` (origem: laboratório) | Aprovado: 196 tabelas com RLS, 203 políticas, 0 linha de outra empresa, 0 sem contexto, 33.494 da própria |
| F8-02, positivo com termo global | Cópia do laboratório com um TermoVersao de `empresaId` nulo | Aprovado (a linha global não conta como vazamento) |
| F8-02, negativo | Cópia do laboratório com o RLS de `Venda` desligado | **Reprovado como deveria** (saída 4): 6.945 linhas de outra empresa e 10.206 sem contexto visíveis |
| Limpeza | `pg_roles` / `pg_database` depois das execuções | 0 papel `verif_rls_*` e 0 banco `verif_*` sobrando |
| Suíte do servidor | `/root/lab/suite.sh` | 1010 testes: 968 passam, 1 falha (`assinatura.test.ts`, a falha antiga que depende da InfinitePay real), 41 pulados |
| Testes das telas | `npm test` (frontend) | 123/123 |
| TypeScript das telas | `npx tsc --noEmit` | sem erro |

Os commits do frontend e do script passaram pelo gitleaks sem vazamentos.

## E. Fotos

Nenhuma tela mudou, então não há fotos.

## F. Segurança

- O RLS ficou mais protegido: o backup diário agora reprova se o isolamento não sobreviver à restauração. O teste negativo prova que a verificação pega o problema de verdade.
- O papel temporário da prova não tem superusuário nem BYPASSRLS, só lê, e é apagado no fim, mesmo em caso de falha (`trap`).
- Nenhum privilégio novo na produção: o script só cria o papel no Postgres descartável do GitHub Actions.
- Os gatilhos que simularam falhas foram criados e apagados só no banco do laboratório, dentro de `try/finally`.
- Repositório conferido como **privado** (22/12).

## G. Lista do que depende do proprietário

1. **Supabase:** conferir no painel (Database → Backups) qual é o plano e se há backup nativo ou PITR. Isso define se o RPO pode cair de 24 h para minutos.
2. **Armazenamento externo do backup** (Cloudflare R2 recomendado, cabe no gratuito): hoje o backup cifrado fica só no GitHub por 30 dias. Precisa criar o bucket e cadastrar os segredos `BACKUP_S3_*`.
3. **Teste mensal do arquivo guardado:** o primeiro agendado é em 03/01. Conferir se ficou verde.
4. **Ensaio semestral completo** (subir o sistema em cima de um backup restaurado): ainda não feito em ambiente separado da produção. Precisa de um banco Postgres de teste na nuvem.

## H. Propostas (precisam do seu ok)

- **P-1:** retomar a chave "em processamento" em ~1 min em vez de 15, com proteção para um processamento antigo nunca confirmar depois de outro.
- **P-2:** responder 503 com "tente de novo" quando o banco cair (hoje 500). Encaixa na Fase 9.
- **P-3:** a fila do PDV reenviar sozinha a cada minuto, mesmo com o caixa parado. Não muda a tela.

## Status da fase

**APROVADO COM RESSALVAS.** Quedas do banco e do servidor, falhas no meio de venda e de fechamento, pedidos repetidos e conexão cortada não duplicam nem deixam nada pela metade (provado no banco). O backup restaura certo, e agora prova o RLS. As ressalvas são:
- as 3 pendências do proprietário (plano do Supabase, armazenamento externo, ensaio completo);
- o prazo de 15 min da chave "em processamento" (P-1).
