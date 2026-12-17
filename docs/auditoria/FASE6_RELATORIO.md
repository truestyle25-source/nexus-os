# Fase 6: desempenho e escalabilidade (relatório)

- **Data:** 17/12/2026.
- **Ponto de partida:** main `1eb58b6`.
- **Branch:** `claude/project-thread-pevldx`.
- **Commits** (todos locais, nada enviado):
  - `587438c` (F6-01)
  - `84830f5` (F6-02)
  - `cc21004` (F6-03, migração)
  - o relatório, com o laboratório da fase.
- **Ambiente:** só o laboratório local de homologação (container com 4 núcleos, Postgres 16 local e backend `dist` na porta 4333 com o papel `nexus_app`). **Os números abaixo não valem como capacidade da produção**, porque o Render e o Supabase são máquinas diferentes. Eles servem para comparar o antes e o depois nas mesmas condições.

## Resultado: APROVADO COM RESSALVAS

- **Ganho com a mesma carga do Bloco E** (70% leituras e 30% cadastro, 30 s por nível):
  - O p95 caiu de **227 para 86 ms** com 10 usuários e de **3,7 para 1,6 s** com 250.
  - A vazão foi de **94–129 para 188–235 pedidos/s**.
  - Houve **0 erro** em todos os níveis, antes e depois.
- **Segurança sem perda:**
  - RLS continua ligado e forçado.
  - Os 10 cenários da Fase 4 e os 53 testes de isolamento passaram sem reprovação.
  - Nenhum cache foi adicionado, nem em financeiro nem em nenhum outro lugar.
  - Nenhuma validação foi retirada.
- **Ressalvas:**
  1. A migração F6-03 só vai para a produção com o seu ok.
  2. A tela Clientes (lista completa) continua sendo a mais pesada. A solução é paginar no servidor, o que muda o comportamento da tela e pede a sua decisão.
  3. As rotas de Compras ainda trazem o cadastro inteiro do fornecedor (veja a seção H).

## A. O que foi encontrado (e a causa)

**Como medi**

- **Carga:** script `stress-lab/fase6/bench.mjs`, com a mesma mistura do Bloco E. Ele mede p50, p95 e p99, pedidos por segundo, erros, CPU e memória do processo do servidor e conexões no banco.
- **Custo por tela:** cada tela sozinha, com 25 usuários por 10 s, dando o custo de CPU por pedido.
- **Consultas:** `pg_stat_statements` ligado no Postgres do laboratório.
- **Perfil de CPU:** `node --cpu-prof`, com 50 usuários.
- **Base igual em toda medição** (`fase6/preparar-base.sh`): cada empresa com 2.000 clientes. Os clientes criados pela própria carga são apagados antes de cada rodada, para o "depois" não medir mais dados que o "antes".

**Diagnóstico**

- **O gargalo é a CPU do servidor, não o banco:**
  - O processo ficou entre 160% e 220% de CPU (1 núcleo de JavaScript mais as threads do Prisma).
  - O banco teve no máximo 10 conexões ativas, de 20.
  - No perfil, 31% do tempo era o Prisma montando resultados, 15% limpeza de memória e 13% transformação da resposta em JSON. O custo vinha de respostas grandes.

**Custo de CPU por pedido, por tela (antes)**

| Tela | ms de CPU por pedido | Observação |
|---|---|---|
| Lista de clientes (`/clientes`) | **83–85** | Devolvia a base inteira (2.000 clientes, 1 MB) com as vendas de cada um somadas. O `limite` era ignorado. |
| Produtos (`/produtos`) | 23,0 | Cada produto vinha com o cadastro inteiro do fornecedor. |
| Vendas | 15,7 | |
| Financeiro | 14,4 | |
| `/auth/me` | 8,4 | |
| Painel | 7,6 | |
| Estoque | 4,0 | |

**Achados**

- **F6-01: o produto trazia o cadastro inteiro do fornecedor** em `GET /produtos`, `GET /produtos/:id` e na troca de status em lote.
  - São cerca de 90 campos e 1,5 KB por produto.
  - **Isso inclui chave PIX, banco, agência, conta, titular e limite de crédito.**
  - Ia para qualquer cargo que vê produtos. No laboratório, o **caixa** recebia esses dados. A ficha do fornecedor só mostra dados bancários com `fornecedores.administrar`.
  - É um achado de desempenho e também de exposição de dados.
- **F6-02: a lista de clientes era sempre a base inteira.**
  - Também acontecia na abertura do **PDV**, que só usa o nome para o seletor de cliente, e na busca rápida, que mostra 15.
  - Cada chamada somava as vendas de todos os clientes.
- **F6-03: a regra de segurança do banco (RLS) era recalculada linha a linha.**
  - As policies chamam `app_empresa_id()`, `app_escopo_sistema()` e `app_consumidor_id()` em cada linha lida.
  - Foram **13,9 milhões** de chamadas em 5 minutos de carga no "antes" e **23,1 milhões** depois do F6-01/02, porque com mais vazão o banco leu mais linhas.

## B. O que foi alterado

| Arquivo | Mudança |
|---|---|
| `backend/src/modules/produtos/produtos.routes.ts` | `FORNECEDOR_DO_PRODUTO` = id, nome, nomeFantasia, codigo e status, nas 3 rotas de produto. As contagens e o valor de estoque da tela agora saem em paralelo com a lista. |
| `backend/src/modules/compras/compras.routes.ts` | `GET /clientes` aceita `limite` (1 a 500) e `resumo=1`, ambos **opcionais**. A lista completa não lê mais as 4 colunas que são sempre recalculadas das vendas. |
| `frontend/app/(dashboard)/pdv/page.tsx` | O PDV pede `/clientes?resumo=1`. |
| `frontend/components/fases/base.tsx` | A busca rápida de cliente pede `resumo=1&limite=15`. |
| `backend/prisma/migrations/202701390000_rls_contexto_uma_vez/migration.sql` | Reescreve as policies existentes trocando `app_x()` por `(SELECT app_x())`. É idempotente. |
| `backend/tests/f6-desempenho-listas.test.ts` | Teste novo do F6-01 e do F6-02. |
| `stress-lab/fase6/` | Scripts: `bench.mjs`, `bench-pdv.mjs`, `medir.sh`, `preparar-base.sh`, `fotos.cjs` e `reverter-rls-initplan.sql`. Resultados JSON em `resultados/`. |

- **Layout:** nenhum JSX, estilo ou texto de tela mudou. As fotos estão em `/mnt/project-files/missao-master-2/fase6/fotos/`.

## C. Como foi corrigido

- **F6-01:** `include: { fornecedor: { select: {...} } }`. As telas de produto só usam o nome do fornecedor. Conferi no código todas as telas que chamam `/produtos`.
- **F6-02:**
  - **Sem parâmetros, a resposta é idêntica à de antes**: base inteira, mesmos campos e números reais de compra.
  - `limite` corta no banco (`take`) e mantém os números.
  - `resumo=1` devolve só id, nome, documento, telefone, e-mail e status, sem somar vendas.
  - Valores fora da faixa dão 400, em vez de virarem "sem limite" em silêncio.
  - No PDV, o seletor continua com todos os clientes. A foto mostra 2.002 opções: consumidor final mais 2.001 clientes. A resposta caiu de cerca de 1 MB para 278 KB e não soma mais as vendas.
- **F6-03:**
  - Uma subconsulta sem ligação com a linha vira um InitPlan: o PostgreSQL lê o valor uma vez por consulta.
  - Os valores vêm de `set_config(..., true)` feito antes, na mesma transação, e não mudam durante a consulta. Por isso o resultado é o mesmo.
  - **A regra não muda:** mesmas funções, comparações, comandos, papéis e tabelas.
  - Prova: comparei as 234 policies antes e depois, normalizando a forma, e elas ficaram iguais. Rodar a migração 2 vezes não muda nada. Não sobrou nenhuma chamada fora de subconsulta.
  - Para voltar atrás: `stress-lab/fase6/reverter-rls-initplan.sql`.

## D. Testes realizados (comandos e resultados reais)

**Carga: antes × depois** (`bash stress-lab/fase6/medir.sh <rótulo>`, mistura do Bloco E, 30 s por nível)

| Usuários | Antes p50/p95/p99 | req/s | Depois p50/p95/p99 | req/s | CPU do servidor | Memória pico | Conexões ativas (pico) |
|---|---|---|---|---|---|---|---|
| 10 | 90/227/303 ms | 94 | 50/86/103 ms | 188 | 160% → 188% | 457 → 344 MB | 4 → 3 |
| 25 | 220/481/579 ms | 103 | 116/178/203 ms | 212 | 177% → 202% | 476 → 398 MB | 4 → 5 |
| 50 | 442/1.005/1.247 ms | 102 | 221/353/405 ms | 225 | 176% → 206% | 489 → 417 MB | 8 → 5 |
| 100 | 837/1.641/2.029 ms | 122 | 441/674/756 ms | 228 | 208% → 208% | 555 → 442 MB | 8 → 7 |
| 250 | 1.908/3.726/5.087 ms | 129 | 1.076/1.593/1.836 ms | 235 | 219% → 215% | 665 → 508 MB | 10 → 19 |

- **Erros:** 0 em todos os níveis, nas 3 medições.
- **Medição intermediária, só com F6-01/02** (sem a migração), p95 e vazão por nível:

| Usuários | p95 | req/s |
|---|---|---|
| 10 | 134 ms | 126 |
| 25 | 255 ms | 165 |
| 50 | 437 ms | 181 |
| 100 | 878 ms | 186 |
| 250 | 1.781 ms | 210 |

- **Chamadas das funções de RLS** (`pg_stat_statements`, uma rodada de carga): 13,9 milhões no "antes", 23,1 milhões na intermediária e **fora das 15 consultas mais caras** no "depois".

**Ressalva sobre a mistura do Bloco E**

- A mistura pede `/clientes?limite=50`. Antes esse `limite` era ignorado; agora é respeitado. Parte do ganho da tabela vem disso.
- Por isso medi também a lista completa sozinha (abaixo), que é o que a tela Clientes pede.

**Cada tela sozinha** (25 usuários por 10 s; ms de CPU por pedido e p95)

| Tela | Antes | Depois |
|---|---|---|
| `/clientes?limite=50` (busca rápida e PDV) | 85,4 ms CPU, p95 1.241 ms | **8,7 ms CPU, p95 154 ms** |
| `/clientes?status=ATIVO` (tela Clientes, lista completa) | 83,6 ms CPU, p95 1.205 ms | 67–85 ms CPU em 4 rodadas (ruído do container), p95 1,0–1,3 s: **sem melhora clara** |
| `/produtos` | 23,0 ms CPU, p95 423 ms | 18–20 ms CPU, p95 333–348 ms |
| `/financeiro` | 14,4 ms CPU, p95 286 ms | 12,6 ms CPU, p95 192 ms (só o efeito do RLS; nada mudou no código) |
| `/vendas` | 15,7 ms CPU, p95 254 ms | 14,0 ms CPU, p95 206 ms |
| `/auth/me`, painel, estoque | 8,4 / 7,6 / 4,0 ms CPU | 7,1 / 7,0 / 4,1 ms CPU |

**PDV: todos os caixas com caixa aberto vendendo juntos** (`node stress-lab/fase6/bench-pdv.mjs <rótulo> 20`; 17 caixas das 5 empresas, venda real com chave de idempotência)

| Regra do banco | Vendas em 20 s | Vendas/s | p50/p95/p99 | Recusas | Vendas duplicadas | Estoque negativo |
|---|---|---|---|---|---|---|
| Antiga (por linha) | 1.160 | 58 | 277/439/581 ms | 0 | 0 | 0 |
| Nova (uma vez) | 1.186 | 59 | 273/402/517 ms | 0 | 0 | 0 |
| Nova (rodada anterior) | 1.345 | 67 | 240/370/494 ms | 0 | 0 | 0 |

- Todas as vendas enviadas foram gravadas, conferido no banco pelas chaves.
- **A/B da lista completa de clientes**, p95 em 2 rodadas: regra antiga 1.258 e 1.611 ms; regra nova 1.123 e 1.159 ms.

**Testes automatizados**

| O quê | Resultado |
|---|---|
| `tests/f6-desempenho-listas.test.ts` (novo) | Passou |
| `/root/lab/suite.sh`: suíte inteira do backend (papel `nexus_app`, RLS, banco com a migração) | **1.003 testes: 961 ok, 41 pulados, 1 falha** (`assinatura.test.ts`, a mesma de antes: precisa da URL da InfinitePay) |
| Testes de RLS e isolamento (`rls-isolamento`, `rls-http-multitenant`, `rls-pool-contexto`, `cross-tenant-isolamento`) | 53/53 |
| `bash stress-lab/fase4/rodar-tudo.sh` (10 cenários de isolamento, com a regra nova) | **0 reprovado** (C1 370, C2 1.015, C3 1.095 aprovados; RLS direto nas 5 empresas, 178 tabelas, 0 linha de outra empresa; filiais 191/176; gerente de filial 111). Log em `stress-lab/fase6/resultados/isolamento-fase4-com-rls-novo.log` |
| Frontend: `npm test` | 122/122 |
| Frontend: `tsc` | ok |
| Frontend: build de produção | ok |
| ESLint nos 2 arquivos de tela alterados | 0 erros (os mesmos 15 avisos de antes) |

## E. Evidências visuais

Arquivos em `/mnt/project-files/missao-master-2/fase6/fotos/`:

- `caixa-pdv.png`: o PDV do caixa, igual ao de antes. O servidor respondeu 200 em `/clientes?resumo=1` (278 KB) e o seletor ficou com 2.002 clientes.
- `gerente-produtos.png`: a tela Produtos, igual.
- `gerente-clientes.png`: a tela Clientes, igual. Ela ainda pede a base inteira (1.022 KB).

## F. Segurança

- A RLS segue ligada e forçada. O `/health/ready` do laboratório mostra `rls: ativo` e `tabelasSemRls: 0`.
- As 234 policies estão equivalentes. Os testes de isolamento e a Fase 4 passaram sem reprovação.
- **F6-01 reduz exposição:** o caixa e quem só vê produtos deixam de receber os dados bancários e fiscais do fornecedor. O teste novo garante que chave PIX, banco e conta não aparecem.
- Nenhum cache foi adicionado. Nenhuma validação nem permissão foi retirada. O pool de conexões ficou igual: 20, o limite do papel `nexus_app`. O banco não foi o gargalo.

## G. Para ir ao ar (precisa do seu ok)

1. Push, PR, CI e merge.
2. **Migração `202701390000_rls_contexto_uma_vez`:** ela não é destrutiva e não apaga nada. Mesmo assim mexe nas regras de segurança do banco, por isso deve rodar pelo workflow "Migrar produção", depois do backup verde do dia. Para voltar atrás: `reverter-rls-initplan.sql`.
3. **Depois do deploy:** conferir `/health/ready` (`rls: ativo`, `tabelasSemRls: 0`).

## H. O que ficou (não corrigido nesta fase)

- **Tela Clientes (lista completa):** continua pedindo a base inteira, com cerca de 70–85 ms de CPU por abertura com 2.000 clientes. A solução é paginar no servidor (por exemplo, 100 por página, com busca e filtros no servidor), mas isso muda como a tela carrega e filtra. **Pede a sua autorização.**
- **Compras:** `GET /compras` e `GET /compras/:id`, além de 2 pontos da IA e das automações, ainda incluem o cadastro inteiro do fornecedor, com dados bancários. Só quem tem permissão de compras vê, mas a regra da ficha do fornecedor exige `fornecedores.administrar`. Proponho tratar como F4/F5, com a mesma correção.
- **Custo fixo por pedido (4–7 ms de CPU):** cada consulta roda numa transação curta com `set_config` (BEGIN, contexto, consulta, COMMIT). É assim que a RLS isola as empresas, então foi mantido.
- **O servidor usa 1 núcleo para JavaScript.** Para crescer além disso, a opção sem mexer no código é ter mais de uma instância no Render. Isso tem custo e depende de você. Não foi feito.
- **Financeiro:** não foi mexido. A lista tem limite fixo de 200, e o ganho de 14,4 para 12,6 ms veio só do RLS.
