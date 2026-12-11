# Fase 8 — Gestão: painel do dono, RH (escala, banco de horas, folha), modelos por ramo e auditoria (11/12/2026)

Branch: `claude/project-thread-keldcp`. Migração nova (aditiva, **não aplicada em produção**): `202701340000_gestao_rh_painel` (tabelas `JornadaTrabalho`, `EscalaDia`, `BancoHorasLancamento`, `PainelEnvio` com RLS; coluna `Funcionario.jornadaTrabalhoId`).

## O que foi feito

| Item | Resultado |
|---|---|
| Painel do dono | `GET /painel-dono?de&ate&filialId`: vendas, ticket médio, margem bruta, comparação com o período anterior de mesmo tamanho, vendas por loja, 5 mais vendidos (sem as linhas técnicas NXC-), a receber/a pagar em 7 dias e vencidos, estoque a custo, sem estoque e abaixo do mínimo, perdas (Fase 3), crediário (Fase 4), delivery por status (Fase 7) e alertas. Permissão de financeiro; gerente limitado a uma loja vê só a sua (pedir outra = 403). |
| Envio agendado | `/painel-dono/envios`: e-mail ou WhatsApp, diário/semanal/mensal, hora, loja. Envia o resumo do período fechado (ontem, últimos 7 dias, mês passado) pelo e-mail e WhatsApp já configurados na Central. Último erro fica gravado no envio. "Enviar agora" para testar. Agendador só liga com `PAINEL_ENVIO=1`. |
| Jornadas | `/rh/jornadas`: semanal (dia a dia) ou 12x36. Recusa o que a CLT não permite: mais de 10 h/dia, mais de 44 h/semana, mais de 6 h sem 1 h de intervalo, tolerância acima de 10 min/dia, plantão acima de 12 h. Atribuição em lote. |
| Escala | `POST /rh/escala/gerar` (até 62 dias) pela jornada de cada pessoa; dias ajustados à mão (`PUT /rh/escala/dia`) **não são apagados** ao gerar de novo. |
| Banco de horas | `POST /rh/banco-horas/apurar` por mês, a partir do ponto real e da escala: dentro da tolerância conta zero, falta tira o dia previsto, trabalho sem escala conta inteiro. Refazer não duplica. Mês com folha FECHADA não muda (409). Lançamentos de compensação/pagamento (negativos) e ajuste com observação. Saldos com horas "a vencer" (acordo de 6 meses). |
| Exportação para a folha | `GET /rh/folha-exportacao?periodo&formato=csv`: dias trabalhados, faltas, atrasos, extras 50%, extras 100% (descanso), horas noturnas (22h–5h) e saldo do banco por pessoa, CSV com `;` para Excel/contador. Texto digitado não vira fórmula no Excel. |
| Modelo completo por ramo | `GET /parametros/modelos/:ramo/simular` mostra o que seria criado e o que fica como está; `POST …/aplicar` cria **só o que falta**: categorias (comparadas sem acento e sem caixa), tipos de produto, parâmetros ainda não personalizados, setores Cozinha/Bar (Alimentação) e jornada modelo (comercial 44 h ou 12x36). Nada do cliente é sobrescrito; aplicar de novo não duplica. O botão antigo "Usar modelo do ramo" continua como estava. |
| Auditoria geral | Teste automático: toda tabela com `empresaId` tem RLS e política no banco (com o `01_rls_policies.sql` que o CI e o "Migrar produção" aplicam). Ações novas gravam Auditoria (jornada, escala, apuração, lançamento, envio, modelo). Rotas novas exigem login e permissão; RH fica no módulo do plano `rh`. |

## Testes

`fase8-gestao-rh-modelos.test.ts`: 3 testes. Regras puras (limites CLT, 12x36, virada da noite, tolerância, CSV sem fórmula, agenda do envio). Auditoria de RLS. Fluxo com banco: jornada → escala de novembro com folga manual preservada → pontos (2 h extra, tolerância, falta, domingo) → banco = +120 +180 − 18 dias de falta, sem duplicar → compensação positiva recusada, ajuste ok → folha fechada trava (409) → exportação com 3 dias, 120 min de 50%, 180 min de 100%, 18 faltas → painel com comparação, loja limitada e 403 → envio com remetente dublê (texto com 100,00) e erro gravado → modelo Mercado sem duplicar "Bebidas" e sem mudar os 2 parâmetros do cliente, de novo sem duplicar, Alimentação cria Cozinha e Bar. Outra empresa não vê nada (404/listas vazias).

## Notas (código)

| | Antes | Agora | Por quê |
|---|---|---|---|
| Mercado | 9,4 | **9,5** | Painel do dono por loja, modelo do ramo sem sobrescrever |
| Roupas | 9,6 | **9,6** | |
| Alimentação | 9,6 | **9,7** | Escala 12x36 e banco de horas para turnos, setores no modelo |
| Geral | 9,4 | **9,5** | RH com escala/banco/folha, painel do dono com envio, auditoria de RLS automática |

Sem 10: TEF bloqueado, homologação fiscal real e uso em loja (piloto) ainda não feitos; telas novas esperam ok de layout.

## Depende do dono

- Ok de layout das telas (painel do dono, escala, banco de horas, simulação do modelo).
- `PAINEL_ENVIO=1` no servidor para o envio agendado; e-mail/WhatsApp ligados na Central.
- Contador conferir o layout do CSV da folha com o sistema de folha dele.
