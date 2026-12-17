# Fase 1 — RH: cenários de teste e estratégia de compatibilidade (C-04, C-05, C-06, C-07)

Status: **aprovado pelo Samuel em 17/12/2026 ("Aprovar como está") e implementado localmente** (ainda não está no main).

### Como ficou implementado
- Parâmetro `rh.faltaAutomatica` (Configurações › RH, padrão desligado). Desligado, o fechamento das 3h só anota "Saída não registrada".
- Fonte do ponto deduzida das batidas, sem migração:
  - batida do momento na tela do NEXUS passa a gravar origem `PONTO`;
  - lançamento com horário e justificativa grava `MANUAL`;
  - relógio integrado grava `PONTO` com o id do equipamento (`idExterno`).
  Só entra na apuração quem tem batida `PONTO`, a partir da primeira.
- **Compatibilidade:** batidas antigas da tela do NEXUS foram gravadas como `MANUAL` (regra antiga). Por isso, depois de ligar o parâmetro, o controle de cada pessoa começa na primeira batida feita com a versão nova. É o lado seguro: nenhuma falta retroativa.
- Relógio: o dia só é apurado se a última sincronização com sucesso foi depois dele; o resumo informa os dias pendentes.
- Rota manual `POST /ponto/fechar-expediente` com `ate` mais antigo que 7 dias exige `justificativa` (mínimo 10 letras), que vai para a auditoria. A rota manual funciona mesmo com o parâmetro desligado, porque é um pedido explícito do RH.
- Testes: `tests/ponto-fechamento-cenarios.test.ts` (banco, cenários 1–7, 10–16, 19–21 e rota manual) e `tests/ponto-fechamento-obrigacao.test.ts` (regras puras, cenários 8, 9, 12, 13, 17, 18).
- Relatório só de leitura: `src/scripts/relatorio-faltas-antigas.ts`. No laboratório: 4.835 faltas antigas, nenhuma seria criada pela regra nova (4.607 sem controle de ponto pela regra nova e 228 em feriado).

## 1. Regra nova da falta automática

Uma falta só é gravada quando as **quatro** condições abaixo são verdadeiras:

1. **A empresa liga a apuração automática.** Novo parâmetro `rh.faltaAutomatica` em Configurações › RH (aparece sozinho na lista de parâmetros que já existe, sem mudar a tela). **Padrão: desligado.** Sem ele ligado, nenhuma falta automática é criada, e o RH lança a falta à mão como hoje.
2. **A pessoa está sob controle de ponto, e a fonte do dia está completa:**
   - **Ponto próprio do NEXUS** (app ou tela de ponto): só conta a partir da primeira batida real da pessoa no NEXUS.
   - **Relógio integrado** (Control iD e outros, origem `PONTO`): o dia só é apurado se a última sincronização com sucesso aconteceu **depois do fim daquele dia**. Se o relógio está atrasado, offline ou sem sincronizar, o dia fica pendente e não vira falta.
   - **Lançamento manual autorizado** (batida com horário e justificativa, origem `MANUAL`): conta como batida. Uma pessoa controlada só por lançamento manual não recebe falta automática, porque a ausência do lançamento não prova ausência da pessoa. O RH lança a falta manualmente.
3. **Havia obrigação de trabalhar no dia**, verificada nesta ordem:
   1. Afastamento: não apura.
   2. Férias e suspensão cadastradas que cobrem o dia: não apura.
   3. Escala do dia (`EscalaDia`): folga não apura; dia escalado apura, inclusive sábado e domingo.
   4. Feriado nacional fixo: não apura, a menos que a escala diga que a pessoa trabalha.
   5. Jornada vinculada ao cadastro: só os dias da jornada. Na 12x36 sem escala gerada, não apura.
   6. Sem escala nem jornada: segunda a sexta.
4. **Não existe nenhuma batida no dia**, de qualquer fonte.

**Janela:** no máximo **7 dias corridos** para trás, nunca o dia de hoje. A apuração nunca vai antes da admissão nem antes do início do controle de ponto da pessoa. Um período mais antigo só pode ser apurado pela rota manual `POST /ponto/fechar-expediente` com `ate`, por quem tem permissão de editar ponto. O pedido exige justificativa e fica na auditoria.

**Rastreio:** cada falta automática é gravada com origem `AUTOMATICO`, e não mais `PONTO`. O texto registra qual regra gerou a falta (escala, jornada ou padrão de segunda a sexta). Cada execução fica na auditoria com a lista de funcionário e dia. Hoje o fechamento automático das 3h não gravava auditoria.

**Correção:** se chegar uma batida num dia marcado como falta, seja do relógio ou de uma correção autorizada, a falta deixa de existir. Hoje a falta continuava valendo mesmo com a batida corrigida.

## 2. Férias, suspensão e saída esquecida
- **C-05:**
  - Quando as férias começam, o status muda para FÉRIAS. No fim, volta para ATIVO. Isso roda no lançamento, no cancelamento e todo dia antes do fechamento, e cada troca fica na auditoria.
  - A férias passa por AGENDADA, EM_ANDAMENTO e CONCLUIDA, ou CANCELADA.
  - Nas férias, o ponto é recusado com uma mensagem que mostra o período.
  - A verba de férias na folha (1/3 constitucional) e o pedido e aprovação de férias são funcionalidades novas. Ficam fora desta fase.
- **C-06:** durante a suspensão, o ponto é recusado. O status do cadastro não muda, porque não existe status "suspenso" e criar um exigiria migração. A suspensão continua aparecendo no histórico. O desconto da suspensão na folha precisa ser revisado na Fase 2, porque hoje ele não é feito pela falta.
- **C-07:** no fechamento, um dia com entrada e sem saída recebe a anotação "Saída não registrada", para o RH resolver. Isso não é falta.

## 3. Compatibilidade com dados que já existem
- **Faltas automáticas antigas** (origem `PONTO` e texto "Falta apurada no fechamento do expediente…"): não são apagadas nem alteradas. Antes de tocar em produção, entrego um **relatório só de leitura**, por empresa, com as faltas antigas que a regra nova não criaria (férias, folga, suspensão, quem não usa o ponto, além de 7 dias). Estornar alguma coisa depende da sua autorização expressa, item por item ou empresa por empresa.
- **Batidas do relógio e batidas manuais:** nada muda no jeito de gravar. Só a leitura muda, e a chave única funcionário + dia continua a mesma.
- **Folha já fechada:** não é reprocessada. A regra vale para as apurações daqui para frente.
- **Sem migração de banco nesta fase.** O parâmetro usa a tabela de parâmetros que já existe. Um campo "fonte do ponto" por funcionário exigiria migração aditiva. Proponho deixar para depois, se a regra deduzida da origem das batidas não bastar.

## 4. Cenários de teste

| # | Cenário | Esperado |
|---|---|---|
| 1 | Empresa com apuração desligada (padrão), funcionário sem batida | 0 falta |
| 2 | Apuração ligada, ponto NEXUS, dia útil sem batida | 1 falta, origem AUTOMATICO, regra "padrão" |
| 3 | Funcionário em férias (cadastradas) | 0 falta; status FÉRIAS no período e ATIVO depois |
| 4 | Afastado | 0 falta |
| 5 | Suspenso (dias da suspensão) | 0 falta; batida recusada (409) |
| 6 | Folga na escala | 0 falta |
| 7 | Escalado no sábado sem batida | 1 falta (regra "escala") |
| 8 | Jornada terça a sábado | falta só de terça a sábado |
| 9 | 12x36 sem escala gerada | 0 falta |
| 10 | Nunca bateu ponto no NEXUS | 0 falta |
| 11 | Começou a usar o ponto no meio da semana | falta só a partir desse dia |
| 12 | Relógio integrado sincronizado depois do dia | apura normalmente |
| 13 | Relógio integrado sem sincronizar desde antes do dia | 0 falta (dia pendente) |
| 14 | Só lançamentos manuais autorizados | 0 falta automática |
| 15 | Entrada sem saída | 0 falta + inconsistência "Saída não registrada" |
| 16 | Batida corrigida num dia que era falta | a falta some |
| 17 | Feriado nacional (25/12, 01/01, 20/11) | 0 falta; com escala de trabalho, apura |
| 18 | Virada de mês e de ano (29/12 a 02/01) | só 29, 30 e 31/12 |
| 19 | Rodar duas vezes no mesmo dia | mesmo resultado, sem duplicar |
| 20 | Janela: 10 dias sem fechamento | só os últimos 7 dias |
| 21 | Antes da admissão e no dia do desligamento | 0 falta |
| 22 | Folha do mês no laboratório (5 empresas, 30 dias) | ninguém de férias com desconto; descontos só de quem usa o ponto e faltou |

Os cenários 1 a 21 viram testes automáticos. Os 9 a 11 e 17 a 21 já estão escritos para a regra. O cenário 22 é o laboratório de novo, com a comparação da folha antes e depois.
