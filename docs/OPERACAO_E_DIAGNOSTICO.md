# Operação e diagnóstico — NEXUS OS

Atualizado em 22/12/2026 (Fase 9 da missão de correção). Complementa `OBSERVABILIDADE.md` (o que existe)
com **o que fazer** quando algo dá errado. Para queda do banco e restauração, ver `BACKUP_E_RECUPERACAO.md`.

## 1. Onde olhar

| Pergunta | Onde |
|---|---|
| O servidor está no ar? | UptimeRobot em `https://nexus-os-virginia.onrender.com/health/ready` (5 em 5 min, e-mail) |
| O banco responde? Quantas conexões? | `GET /health/ready` (`banco`, `latenciaBancoMs`) e a linha `evento=metricas` (campo `banco`) a cada 5 min |
| O que está lento ou falhando agora? | `GET /plataforma/monitoramento` (só o dono da plataforma, com 2 etapas) |
| Um erro que o usuário viu | Render → serviço `nexus-os-virginia` → **Logs** → buscar a referência que apareceu na tela |
| Venda presa num caixa | Logs: `pdv_fila_falha`; e-mail "Venda presa no caixa" |
| Integração fora | Logs: `servico_externo_falhou` (por host); Central de Integrações → Histórico (por empresa) |
| Tarefa diária não rodou | `GET /health/ready` → `tarefasAtrasadas`; logs `tarefa_falhou` |

## 2. Ler uma linha de log

Toda requisição gera **uma** linha `evento=requisicao`:

```json
{"level":30,"reqId":"8f1c…","empresaId":"cm…","usuarioId":"cm…","evento":"requisicao",
 "metodo":"POST","rota":"/vendas","modulo":"vendas","status":201,"duracaoMs":112}
```

- **Onde:** `rota` (a rota registrada, sem ids nem query string) e `modulo` (1º pedaço da rota).
- **Quando:** `time` (milissegundos desde 1970, UTC). Brasília = UTC − 3 h.
- **Quem:** `empresaId` e `usuarioId` (só ids; o nome se acha no NEXUS Admin).
- **Resultado:** `status` e `duracaoMs`. `level` 40 (aviso) = 5xx ou lenta (mais de 2 s, campo `lenta`).

Quando a requisição termina em 500, vem antes uma linha `evento=erro_interno` com o **diagnóstico**:

| Campo | Valores | Leitura |
|---|---|---|
| `dependencia` | `banco`, `servico-externo`, `codigo` | Qual parte falhou. `codigo` = defeito no NEXUS |
| `codigo` | ex.: `P1001` (banco fora), `P1017` (conexão caiu), `ECONNREFUSED`, `TimeoutError` | Código técnico da falha |
| `persistida` | `nao`, `nao-se-aplica`, `verificar` | Se algo foi gravado. Erro do banco desfaz a transação inteira (`nao`) |
| `seguroRepetir` | `sim`, `verificar` | `sim` em leitura e em venda com chave de idempotência (o servidor devolve o resultado da 1ª vez, não grava de novo) |
| `err.stack` | pilha | Arquivo e linha do erro |

`verificar` quer dizer: olhar o registro na tela antes de repetir (ex.: um cadastro pode ter sido salvo antes de uma
integração externa falhar).

## 3. Roteiros

### 3.1 "Apareceu erro com referência XXXXXXXX"
1. Render → Logs → buscar `XXXXXXXX` (são os 8 primeiros caracteres do `reqId`).
2. Achar a linha `erro_interno`: `rota`, `dependencia`, `persistida`, `seguroRepetir`.
3. `dependencia=banco` com vários erros no mesmo minuto → ver 3.3. `servico-externo` → ver 3.4. `codigo` → defeito:
   abrir tarefa com a pilha (sem copiar dados de cliente).
4. Responder ao usuário se pode repetir (campo `seguroRepetir`).

### 3.2 "O caixa diz que a venda não subiu"
1. E-mail "Venda presa no caixa" ou Logs → `pdv_fila_falha` com a `empresaId`.
2. Campo `chaveNoServidor`:
   - `CONFIRMADA` + `vendaGravada: true` → a venda **está** no servidor; o caixa só não recebeu a confirmação.
     Ele confirma sozinho no próximo envio (mesma chave, sem duplicar).
   - `PROCESSANDO` → uma tentativa ficou no meio (queda). Libera sozinha em até 15 min e o caixa reenvia.
   - `REJEITADA` ou `situacao: DIVERGENCIA` → recusa definitiva (estoque, caixa fechado, permissão). O campo `erro` diz o motivo; a venda precisa de revisão na tela do PDV.
   - `NAO_RECEBIDA` → o servidor nunca recebeu. Ver se o caixa tem internet; a fila tenta de novo sozinha.
3. Nunca refazer a venda manualmente sem olhar o item 2: com `CONFIRMADA` isso duplicaria.

### 3.3 Banco lento ou fora
1. `/health/ready` 503 ou `banco_indisponivel` no log → o problema é o Supabase (painel do Supabase → status do projeto).
2. Linhas `capacidade_excedida` ou alerta "banco-sobrecarga" → muitas requisições para as conexões disponíveis. Ver `conexoes` em
   `evento=metricas` e a rota mais lenta em `/plataforma/monitoramento`.
3. Volta sozinho: o servidor reconecta (testado na Fase 8: pronto 65 ms depois do banco voltar). Vendas do PDV ficam
   na fila do caixa e sobem sozinhas.

### 3.4 Integração falhando
1. Alerta "externo:host" ou linhas `servico_externo_falhou` com o `host` (ex.: `api.asaas.com`).
2. `motivo`: `tempo esgotado` (o provedor demorou mais de 15 s), código de rede (`ECONNREFUSED`, `ENOTFOUND`) ou
   `status` 5xx/429 (problema do lado deles ou limite de uso).
3. Webhooks de pagamento (Asaas, Mercado Pago) respondem 503 quando não conseguem consultar o provedor, e o provedor
   reenvia (Fase 7). Não é preciso fazer nada se a falha passar.

### 3.5 Servidor reiniciou sozinho
1. Logs: `excecao_nao_capturada` (nível 60) logo antes → defeito, com pilha. Vem e-mail "Erro grave no processo".
2. `promessa_sem_tratamento` → falha que antes derrubava o servidor; agora fica registrada e ele continua no ar.
3. Sem nenhuma das duas → o Render reiniciou (deploy, memória). `memoriaMb` em `/plataforma/monitoramento`.

## 4. Alertas automáticos (e-mail do `ALERTA_ERRO_EMAIL`)

| Assunto | Dispara quando | Repetição |
|---|---|---|
| Erro no servidor: rota | Toda resposta 500 | 1 por hora por erro igual |
| Monitor do servidor: taxa-5xx | 10 ou mais 5xx e pelo menos 5% das requisições em 5 min | 1 por hora |
| Monitor do servidor: lentidão | p95 acima de 2,5 s com 50 ou mais requisições em 5 min | 1 por hora |
| Monitor do servidor: banco-sobrecarga | 5 ou mais respostas 503 por falta de conexão em 5 min | 1 por hora |
| Monitor do servidor: externo:host | Metade ou mais das chamadas a um host falharam (mínimo 5) em 5 min | 1 por hora por host |
| Venda presa no caixa | Recusa definitiva ou 5º envio sem sucesso (e a cada 20) | 1 por hora por venda e situação |
| Erro grave no processo | Exceção não capturada ou promessa sem tratamento | 1 por hora por erro igual |
| Tarefa automática falhou | Tarefa diária com erro | 1 por hora |
| Erro em uma tela | Tela quebrou no navegador | 5 por hora no total |

Fora do servidor: UptimeRobot (fora do ar ou banco fora) e GitHub Actions (`monitor.yml`, backup).

## 5. Dados sensíveis

- Log: nunca corpo de requisição, query string, cabeçalhos, senha ou token (redação no `logger.ts`). Só ids.
- Serviços externos: só o host, nunca o caminho (pode ter token ou id de cliente).
- `/plataforma/monitoramento`: só rotas, hosts, contagens e tempos. Testado: sem e-mail, nome de empresa ou token.
- Relato da fila do PDV: id local, chave, tentativas, idade e a mensagem de erro. Sem itens, valores ou cliente.
- Mensagem na tela: só "(referência xxxxxxxx)" a mais em falha 5xx.

## 6. Responsáveis

| Tarefa | Quem |
|---|---|
| Ler e-mails de alerta e decidir se é urgente | Dono (Samuel) |
| Manter `ALERTA_ERRO_EMAIL` e o UptimeRobot ativos | Dono |
| Corrigir defeitos (`dependencia=codigo`) | Desenvolvimento, com PR e ok do dono |
| Falha de provedor externo | Abrir chamado no provedor; o NEXUS reenvia sozinho onde dá |

## 7. Variáveis (todas opcionais)

| Variável | Padrão | Para quê |
|---|---|---|
| `LOG_LEVEL` | `info` | `debug` mostra também as tarefas puladas |
| `OBS_LENTA_MS` | 2000 | A partir de quantos ms a requisição é "lenta" |
| `OBS_MONITOR` | ligado | `false` desliga o monitor de 5 min |
| `OBS_JANELA_MS` | 300000 | Tamanho da janela do monitor (o laboratório usa 15 s) |
