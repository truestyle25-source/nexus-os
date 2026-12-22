# Observabilidade e monitoramento — NEXUS OS

Atualizado em 2026-12-22 (Fase 9: linha única por requisição, métricas, monitor de serviços externos, alertas por limiar, falhas do processo e da fila do PDV). O roteiro do que fazer em cada falha está em `OPERACAO_E_DIAGNOSTICO.md`.

## 1. Logs (Pino, JSON no stdout, coletados pelo Render)
Configuração única em `backend/src/lib/logger.ts`, usada pelo Fastify e pelo código fora de requisições
(agendadores, integrações e e-mail).

| Campo | Significado |
|---|---|
| `reqId` | Id da requisição. Reaproveita o `X-Request-Id` recebido se tiver formato seguro; senão gera um UUID. Volta no cabeçalho `X-Request-Id` e no campo `referencia` das respostas 500 e 503 |
| `empresaId`, `usuarioId` | Em toda linha de requisição autenticada (só ids, nenhum dado pessoal) |
| `componente` | `agendador`, `agendador-ml`, `agendador-shopee`, `mercadolivre`, `email`, `rate-limit`, `tarefa-agendada` |
| `evento` | Eventos para busca e alerta (tabela abaixo) |
| `rota` | Rota do Fastify (sem os valores dos parâmetros) |
| `modulo` | 1º pedaço da rota (`pdv`, `vendas`, `rh`…) |
| `status`, `duracaoMs`, `lenta` | Na linha `evento=requisicao` (uma por requisição; antes eram duas, sem rota nem empresa) |
| `dependencia`, `codigo`, `persistida`, `seguroRepetir` | Na linha `erro_interno`: o que falhou, se gravou e se pode repetir |

**Níveis:** `info` para requisições e recusas do cliente (validação, regra de negócio, 4xx); `warn` para
sobrecarga, erro de tela e integração com falha temporária; `error` **só** para o que vira 500 ou exige ação.
Antes, toda resposta 400 era registrada como `error`, o que escondia os erros reais.

**Redação de segredos:** os campos `senha`, `senhaAtual`, `novaSenha`, `senhaHash`, `password`, `token`,
`accessToken`, `refreshToken`, `apiKey`, `client_secret` e os cabeçalhos `Authorization` e `Cookie` são
trocados por `[REDACTED]`. Parâmetros sensíveis na URL (OAuth `code`/`state` etc.) são mascarados.
E-mails no log de envio são mascarados (`fu***@dominio.com`).

### Catálogo de `evento`
| evento | Nível | Quando |
|---|---|---|
| `requisicao` | info / warn | Toda requisição. `warn` se 5xx ou mais de 2 s |
| `erro_interno` | error | Exceção não tratada (resposta 500), com diagnóstico |
| `metricas` | info | Resumo de 5 em 5 min: banco (latência, conexões), tempos, rotas lentas e com falha, serviços externos |
| `limiar_ultrapassado` | warn | Monitor passou de um limite (vira e-mail) |
| `servico_externo_falhou` | warn | Chamada para fora com 5xx/429, falha de rede ou tempo esgotado (só o host) |
| `pdv_fila_falha` | warn | Caixa relatou venda presa, com o que o servidor sabe da chave |
| `promessa_sem_tratamento` | error | Promessa rejeitada sem tratamento (o servidor continua) |
| `excecao_nao_capturada` | fatal | Exceção solta: registra, avisa e reinicia |
| `capacidade_excedida` | warn | Sem conexão ou transação disponível a tempo (resposta 503 + `Retry-After`) |
| `banco_indisponivel` | error | `/health/ready` não conseguiu falar com o banco |
| `tarefa_concluida` / `tarefa_falhou` | info / error | Tarefas diárias (snapshot de estoque, fechamento de expediente) |
| `integracao_falhou` | warn/error | Mercado Livre, Shopee ou Resend |
| `erro_frontend` | warn | Erro de tela enviado pelo navegador |
| `email_nao_enviado` | warn | `RESEND_API_KEY` ausente |

Todos os `console.*` do código que roda em produção foram trocados por log estruturado. Os scripts de linha de
comando (backup, restauração, seed) continuam com saída de texto, de propósito.

## 2. Health checks
| Rota | Tipo | Resposta |
|---|---|---|
| `GET /health` | Liveness (processo vivo). Usado pelo health check do Render | `{status:'ok'}`; não depende do banco, para o Render não reiniciar a instância por um soluço do banco |
| `GET /health/ready` | Readiness | 200 `{status, banco:'ok', latenciaBancoMs, tarefasAtrasadas, uptimeS}` ou 503 `{status:'indisponivel', banco:'falha'}`. Nunca expõe host, versão ou mensagem do banco |

## 3. Monitoramento e alertas
| Alerta | Como dispara | Comprovação |
|---|---|---|
| API indisponível | `monitor.yml` (a cada 10 min) falha em `/health` após 4 tentativas | Disparo manual com `api` inválida (seção 4) |
| Banco indisponível | `monitor.yml`: `/health/ready` diferente de 200 | Lógica testada em `tests/pilares-infra.test.ts` |
| Tarefa diária falhou ou atrasou | `monitor.yml`: `tarefasAtrasadas` não vazia (sem sucesso há mais de 26 h) | `tarefasAtrasadas` testada |
| Frontend fora do ar | `monitor.yml`: `/login` diferente de 200 | Disparo manual |
| Backup falhou ou não está configurado | `backup.yml` vermelho | Hoje fica vermelho até os segredos existirem |
| Muitos 500, lentidão, banco sem conexão, serviço externo falhando | Monitor interno de 5 em 5 min (Fase 9), e-mail via `ALERTA_ERRO_EMAIL` | `tests/observabilidade.test.ts` e `stress-lab/fase9/verificar.mjs` |
| Venda presa no caixa | Relato da fila do PDV (Fase 9) | idem |

**Canal:** e-mail do GitHub para o dono do repositório quando um workflow agendado falha. É preciso deixar
ligado em GitHub → Settings → Notifications → Actions → "Send notifications for failed workflows only".

## 4. Como provar o alerta
GitHub → Actions → **Monitor de produção** → Run workflow → em `api`, informe `https://exemplo.invalid`. A execução fica
vermelha e o e-mail chega. Confira na caixa de entrada; só você pode confirmar o recebimento.

## 5. Monitoramento de erros (agrupamento e frequência): opções
| Ferramenta | Plano gratuito (aprox.)* | Encaixe |
|---|---|---|
| **Sentry** (recomendado) | ~5 mil erros/mês | SDK oficial para Fastify e Next; agrupa por pilha, mostra a frequência e o endpoint; liga ao `reqId` |
| Better Stack (Logs + Uptime) | Monitores de uptime e volume de log limitado | Recebe os logs do Render por "Log Stream" e alerta por consulta (`evento="erro_interno"`) |
| Axiom | Volume mensal de log generoso | Log Stream do Render e consultas e alertas sobre os campos JSON |

\*Confira os limites atuais. **Não foi integrado** porque exige criar a conta e gerar uma DSN ou token, o que é
decisão sua. Com a DSN em mãos, a integração é pequena: o logger e os `error.tsx` já centralizam os pontos de captura.

## 6. Frontend
- `app/error.tsx` (fora do painel), `app/(dashboard)/error.tsx` (dentro do painel, mantém sidebar e topbar) e
  `app/global-error.tsx` (erro no layout raiz). Mostram mensagem e botão "Tentar de novo", e registram o erro em
  `POST /telemetria/erro-frontend`: só mensagem, digest, página e pilha, nunca o token. A rota tem limite de
  30 por minuto por IP e corpo de no máximo 16 KB.
- **Achado pré-existente, não corrigido:** erros de hidratação do React (#418/#423/#425) em `/dre`, `/estoque`,
  `/fiscal`, `/fluxo`, `/fornecedores` e `/rh`. As páginas formatam datas durante a renderização, com o servidor
  em UTC e o navegador em Brasília. Não quebram a tela, porque o React refaz no cliente. A correção é página a
  página: formatar a data só depois de montar o componente.

## Alerta automático de erro (plano de melhoria, Fase 0.3)

Erro de verdade vira aviso para o dono, sem o usuário precisar ligar:

| O que acontece | Origem no aviso |
|---|---|
| Requisição que termina em HTTP 500 | Erro no servidor (com a rota e o código de referência que o usuário vê) |
| Tarefa diária que falhou | Tarefa automática falhou |
| Tela do frontend que quebrou (`/telemetria/erro-frontend`) | Erro em uma tela |

Configuração no Render (Environment), todas opcionais:

- `ALERTA_ERRO_EMAIL`: e-mail(s) separados por vírgula. Precisa do `RESEND_API_KEY` já usado pelo sistema.
- `ALERTA_ERRO_WEBHOOK_URL`: URL HTTPS pública (webhook do Discord, Slack ou Google Chat). Recebe `{ text, content, titulo }`.
- `ALERTA_ERRO_ENVIAR_TESTE=1`: manda um aviso de teste quando o servidor sobe. Apague depois de conferir.

Anti-spam: o mesmo erro avisa uma vez por hora (o próximo aviso conta quantas vezes ele repetiu), e há um teto de 20 avisos por hora por origem (5 para erros de tela, que vêm de uma rota pública). Tokens, senhas, chaves e URLs com senha são apagados do texto antes do envio. Código: `backend/src/lib/alerta-erro.ts`.

## 7. Fase 9 (22/12/2026): métricas e monitor

- `backend/src/lib/observabilidade.ts`: linha por requisição, métricas em memória (faixas de tempo → p50/p95/p99),
  serviços externos por host via canais de diagnóstico do `fetch` (sem mexer nas chamadas), regras de alerta.
- `backend/src/lib/monitor-processo.ts`: volta de 5 min (sonda do banco, resumo no log, alertas) e tratadores de
  `unhandledRejection`/`uncaughtException`.
- `GET /plataforma/monitoramento`: fotografia das métricas (janela atual, última janela fechada, desde que subiu).
  Só o dono da plataforma. As métricas recomeçam quando o servidor reinicia; o histórico fica nos resumos do log.
- `POST /telemetria/pdv-fila` (autenticada): relato de venda presa no caixa (`frontend/lib/pdv/relatarFalhaFila.ts`).
- Ainda sem ferramenta externa de agrupamento de erros (seção 5): continua opcional.
