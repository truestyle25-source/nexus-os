# Fase 9: Observabilidade (relatório)

Data: 22/12/2026. Base: main `77c4282` (Fase 8 no ar). Branch `claude/project-thread-pevldx`.
Autorização: Samuel, 22/12 02:18Z ("comece a fase 9"). Nada enviado, publicado nem alterado em produção.

Objetivo da missão: identificar **onde, quando, qual operação, módulo e dependência falhou, se gravou e se é
seguro repetir**, sem expor dados sensíveis. Itens: logs estruturados, rastreamento de erros, identificação de
requisições, métricas de desempenho, health checks, readiness, alertas, monitoramento de integrações, de banco e
de falhas no PDV, e documentação de operação.

## A. O que foi encontrado

**Já existia e foi mantido:**

| Item | Situação antes |
|---|---|
| Logs estruturados | JSON (Pino) no stdout, coletado pelo Render, com redação de senha/token/cookie |
| Identificação de requisição | `reqId` em toda linha, cabeçalho `X-Request-Id`, `referencia` no corpo das respostas 500/503 |
| Rastreamento de erros | Erro 500, tarefa diária e erro de tela viram e-mail ao dono (anti-spam 1/hora) |
| Health e readiness | `/health` (processo vivo) e `/health/ready` (banco, RLS, tarefas atrasadas), UptimeRobot no `/health/ready` |
| Integrações por empresa | Histórico `IntegracaoEvento` na Central (operação, resultado, código de erro, duração) |

**Lacunas (cada uma provada no laboratório antes de corrigir):**

| Id | Lacuna | Prova |
|---|---|---|
| F9-01 | A linha de fim da requisição (`request completed`) não tinha rota, método, módulo nem empresa. Para saber "o que falhou" era preciso cruzar duas linhas pelo `reqId`. O erro 500 não dizia qual dependência falhou, se algo foi gravado nem se era seguro repetir | `server.log` do laboratório: `{"res":{"statusCode":200},"responseTime":13.5,"msg":"request completed"}` |
| F9-02 | Nenhuma métrica de desempenho: sem tempo por rota, sem taxa de erro, sem visão do banco além do `/health/ready` | `grep` no código: nenhuma métrica |
| F9-03 | 44 chamadas `fetch` para serviços externos em ~25 arquivos, sem visão central de falhas por provedor. Sem alerta para muitos 500, lentidão ou banco sem conexão (o `OBSERVABILIDADE.md` marcava como "pendente de ferramenta") | `grep -rn "fetch(" src` = 44 |
| F9-04 | **Sem tratador de `unhandledRejection`/`uncaughtException`.** No Node 22, uma promessa rejeitada sem `.catch` derruba o processo sem linha estruturada e sem aviso: todos os caixas perdem o servidor até o Render reiniciar. A origem `processo` do alerta existia, mas nada a usava | `grep` no código: nenhum `process.on`; teste F9 reproduz |
| F9-05 | Venda presa na fila do caixa (recusada ou falhando) ficava só no IndexedDB daquele navegador. O servidor e o dono não sabiam | Fila do PDV não fazia nenhuma chamada além do envio da venda |
| F9-06 | Na tela, falha 5xx mostrava só "O servidor teve um problema", sem a referência que o servidor manda. O usuário não tinha código para informar | `frontend/lib/api.ts` descartava `data.referencia` |
| F9-07 | Ruído: "tarefa já executada hoje; pulando" no nível `info` a cada 2 min (~720 linhas/dia) | `server.log` |

## B. Arquivos alterados

| Arquivo | Mudança |
|---|---|
| `backend/src/lib/observabilidade.ts` (novo) | Linha por requisição, diagnóstico de falha, métricas, monitor de serviços externos, regras de alerta |
| `backend/src/lib/monitor-processo.ts` (novo) | Volta de 5 min (banco, resumo, alertas) e tratadores de falha do processo |
| `backend/src/server.ts` | Liga tudo; diagnóstico no erro 500; `POST /telemetria/pdv-fila` |
| `backend/src/lib/alerta-erro.ts` | Origens `monitor` e `pdv`; chave fixa de anti-spam |
| `backend/src/modules/assinatura/plataforma.routes.ts` | `GET /plataforma/monitoramento` (só dono da plataforma) |
| `backend/src/lib/tarefa-agendada.ts` | Linha repetitiva para `debug` |
| `frontend/lib/pdv/relatarFalhaFila.ts` (novo), `frontend/lib/pdv/enviarOperacao.ts` | Caixa relata venda presa |
| `frontend/lib/api.ts` | "(referência xxxxxxxx)" no fim da mensagem de falha 5xx |
| `backend/tests/observabilidade.test.ts`, `frontend/tests/observabilidade-tela.test.ts` (novos) | 9 testes |
| `stress-lab/fase9/verificar.mjs` (novo) e `resultados/verificar.json` | Cenário ponta a ponta |
| `docs/OPERACAO_E_DIAGNOSTICO.md` (novo), `docs/OBSERVABILIDADE.md` | Roteiro de operação e catálogo atualizado |

Sem migração, sem mudança de tela ou layout. A única mudança visível é o texto "(referência xxxxxxxx)" ao fim da
mensagem de erro do servidor.

## C. Como foi corrigido

**F9-01 — uma linha por requisição e diagnóstico do 500.** As duas linhas padrão do Fastify foram trocadas por uma
(`evento=requisicao`) com `metodo`, `rota` registrada (`/vendas/:id`, nunca a URL real), `modulo`, `status`,
`duracaoMs`, `empresaId`, `usuarioId` e `reqId`. 5xx e lentas (mais de 2 s) vão como aviso. O erro 500 ganhou:
`dependencia` (`banco` para erros do Prisma, `servico-externo` para fetch/tempo esgotado, `codigo` para o resto),
`codigo` (ex.: `P1001`), `persistida` (`nao` quando o banco falhou, porque a transação é desfeita;
`nao-se-aplica` em leitura; `verificar` no resto) e `seguroRepetir` (`sim` em leitura e em venda com chave de
idempotência; `verificar` no resto).

**F9-02 — métricas.** Em memória, por janela de 5 min e desde que o processo subiu: total, 4xx, 5xx, média,
p50/p95/p99 (por faixas de tempo), máximo, por rota. Banco: sonda de 5 em 5 min (latência do `SELECT` e conexões
abertas pelo papel do servidor) e contagem de respostas 503 por falta de conexão. `GET /plataforma/monitoramento`
devolve a fotografia (rotas mais usadas, mais lentas e com falha, serviços externos, banco, memória, versão).

**F9-03 — serviços externos e alertas.** O monitor assina os canais de diagnóstico do `fetch` do Node
(`undici:request:*`, `undici:client:connectError`). Toda chamada para fora conta por **host** (nunca o caminho);
5xx/429, falha de rede e tempo esgotado viram linha `servico_externo_falhou` com empresa e duração. Nenhuma das 44
chamadas foi mexida. A cada 5 min o resumo vai para o log (`evento=metricas`) e as regras de alerta rodam:
10+ erros 5xx e ≥5%; p95 acima de 2,5 s com 50+ requisições; 5+ respostas 503 por falta de conexão; metade ou mais
das chamadas a um host falhando (mínimo 5). Cada regra avisa no máximo 1 vez por hora.

**F9-04 — falhas do processo.** `unhandledRejection`: registra (`promessa_sem_tratamento`), avisa o dono e o servidor
**continua**. `uncaughtException`: registra (`excecao_nao_capturada`, nível fatal), avisa e encerra com código 1
depois de 1,5 s (o estado pode estar quebrado; o Render sobe outro).

**F9-05 — venda presa no caixa.** A fila do PDV avisa o servidor quando a venda é recusada de vez (`DIVERGENCIA`) e
quando continua falhando no 5º envio e depois a cada 20. Vai só id local, chave de idempotência, tentativas, idade e
a mensagem do erro, por `fetch` direto (um 401 aqui não tira o caixa da tela). O servidor registra
`pdv_fila_falha` com empresa e operador, **consulta a chave** e diz o que ele sabe: `CONFIRMADA` com venda gravada,
`PROCESSANDO`, `REJEITADA` ou `NAO_RECEBIDA`. E avisa o dono ("Venda presa no caixa"). Isso responde "se foi
persistida" sem ninguém abrir o banco.

**F9-06 — referência na tela.** Falha 5xx mostra "… Tente de novo em instantes. (referência 1234abcd)". Os 8
caracteres achados nos logs do Render levam à linha exata.

**F9-07 — ruído.** A linha de tarefa pulada foi para `debug`.

## D. Testes (comandos e resultados reais)

| Comando | Resultado |
|---|---|
| `npx tsx --test tests/observabilidade.test.ts` (backend) | **7/7**: módulo da rota; percentis e janela; alertas de limiar; diagnóstico (banco/serviço externo/código, gravou, repetir); linha única sem query string nem id da URL; serviços externos por host (503, tempo esgotado) sem caminho; promessa sem tratamento não derruba e exceção solta registra e encerra com 1 |
| `npx tsx --test tests/observabilidade-tela.test.ts` (frontend) | **2/2**: referência em 500 e não em 4xx; regra de quando a fila relata |
| `node stress-lab/fase9/verificar.mjs` | **APROVADO 19/19** (detalhe abaixo) |
| `/root/lab/suite.sh` (backend completo, papel `nexus_app` com RLS) | 1017 testes: **975 ok, 1 falha, 41 pulados**. A falha é a antiga `assinatura.test.ts` (precisa da InfinitePay real), igual às fases anteriores |
| `npm test` (frontend) | **125/125** |
| `npx tsc --noEmit` (backend e frontend) | limpo |
| `gitleaks protect --staged` | nenhum vazamento |

Cenário do laboratório (`stress-lab/fase9/resultados/verificar.json`), com o backend real, Postgres real e monitor
de 15 s:

| Conferência | Resultado |
|---|---|
| Venda: linha com rota, módulo `vendas`, empresa, operador, status 201, duração e id | ok (112 ms) |
| Só 1 linha por requisição | ok |
| Relato da fila: 204 aceito, 401 sem login, 400 com campo a mais | ok |
| Chave que o servidor gravou → `CONFIRMADA`, venda gravada | ok |
| Chave que nunca chegou → `NAO_RECEBIDA` | ok |
| Monitoramento: outro usuário 403, dono 200, com tempos por rota e banco | ok |
| Monitoramento sem e-mail, nome de empresa ou token | ok |
| Banco desligado: 12 requisições falham com 500 | ok |
| Falha de leitura: `rota=/pdv/caixa/atual`, `modulo=pdv`, `dependencia=banco`, `codigo=P1017`, `persistida=nao-se-aplica`, `seguroRepetir=sim` | ok |
| Falha da venda: `dependencia=banco`, `codigo=P1001`, `persistida=nao`, `seguroRepetir=sim` | ok |
| Todo erro com `reqId` (= referência) | ok |
| Banco volta, servidor pronto sozinho | ok |
| Resumo periódico: banco ok (4 ms, 1 conexão), 21 requisições, 12 com 5xx | ok |
| Alerta "taxa-5xx": "12 de 21 requisições falharam no servidor (5xx) em 5 minutos." | ok |
| Log inteiro da rodada sem token, senha ou e-mail | ok |

No laboratório o caixa de teste fez o papel de dono da plataforma (`PLATAFORMA_ADMIN_EMAILS` e
`PLATAFORMA_EXIGIR_2FA=0` só no processo do laboratório). Em produção continua exigindo 2 etapas.

## E. Fotos

Sem mudança de tela, não há foto nova. A única diferença visível é o texto da mensagem de erro 5xx, coberto por teste.

## F. Segurança

- Nenhum dado pessoal novo no log: só ids. Query string, cabeçalhos e corpos continuam fora. Testado.
- Serviços externos: só o host. Testado com `?token=` na URL: não aparece.
- `/plataforma/monitoramento` exige login + e-mail do dono + 2 etapas em produção. Testado 403 para outro usuário.
- `/telemetria/pdv-fila` exige login, tem limite de 30/min por IP e corpo de até 8 KB. A consulta da chave usa
  `empresaId` do usuário (e o RLS do banco): não vê chave de outra empresa.
- Nenhum privilégio novo, RLS intocado, sem migração, sem credencial nova.

## G. Status

**APROVADO COM RESSALVAS.**

Ressalvas:
1. Métricas ficam na memória do processo: recomeçam a cada reinício. O histórico fica nos resumos do log do Render (o plano do Render guarda os logs por tempo limitado).
2. Os alertas usam o e-mail já configurado (`ALERTA_ERRO_EMAIL`). Se ele estiver vazio no Render, só ficam no log. Conferir no Render.
3. Agrupamento de erros por ferramenta externa (Sentry etc.) continua opcional; depende de conta do dono.
4. Não há tela para o monitoramento (só a rota). Uma tela no NEXUS Admin seria mudança visual: só com ok.

## H. O que depende do dono

- Conferir no Render se `ALERTA_ERRO_EMAIL` está preenchido.
- Decidir se quer uma tela de monitoramento no NEXUS Admin (hoje os dados só saem pela rota e pelo log).
- Pendência anterior mantida: guardar o backup fora do GitHub (Supabase Storage ou R2).
