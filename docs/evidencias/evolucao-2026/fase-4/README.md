# Fase 4 — Roupas: crediário e venda condicional (11/12/2026)

Branch: `claude/project-thread-keldcp`. Migração nova (aditiva, **não aplicada em produção**): `202701300000_roupas_crediario_condicional`
(tabelas novas com RLS + tipo de movimento de caixa `RECEBIMENTO`).

## O que foi feito

| Item | Resultado |
|---|---|
| Cadastro e limite | `PUT /crediario/clientes/:id` (só gestor do financeiro ou de clientes): limite, renda informada, autorização de avisos (LGPD), bloqueio manual com motivo. Fica registrado quem aprovou. |
| Análise de crédito | `POST /crediario/clientes/:id/analise`: **sugestão** com critérios explicados, só financeiros (renda informada × % configurável, compras pagas em 12 meses, pontualidade no crediário, tempo de cadastro, atraso atual). **Nunca** usa idade, sexo, raça, religião, estado civil, endereço, CEP ou bairro. Quem decide é o gestor. |
| Venda no crediário | `POST /vendas` com pagamento `OUTRO` e referência `CRED-n` (igual ao vale-troca). Na mesma transação: confere cadastro, bloqueio, atraso (parâmetro) e limite (com trava contra duas vendas ao mesmo tempo); cria contrato, parcelas (tabela Price se houver juros) e **uma conta a receber por parcela** no Financeiro. A parte paga na hora entra como recebida. |
| Recebimento | `POST /crediario/parcelas/:id/receber` (parcial ou total, PIX/cartão/dinheiro/transferência). Multa (travada em 2% pelo CDC) e juros de mora pro rata, primeiro os encargos depois o principal. Em dinheiro, exige caixa aberto e **entra na gaveta** (o esperado do fechamento conta). Mesma chave = mesma resposta. Dispensar encargos só supervisor/gestor. Histórico no lançamento (Fase 2). |
| Estorno e cancelamento | `POST /crediario/recebimentos/:id/estornar` (motivo, devolve a parcela, cancela os encargos, tira da gaveta se o caixa ainda está aberto). Cancelar a venda cancela o contrato; se já houve recebimento, pede para estornar antes. |
| Relatórios e carnê | `GET /crediario/carteira` (a receber, vencido por faixa 1-30/31-60/61-90/90+, inadimplência, recebido e encargos do período), `GET /crediario/clientes/:id` (extrato com o devido hoje), `GET /crediario/contratos/:id/carne` (PDF). |
| Avisos | Lembrete 3 dias antes e 1 dia depois do vencimento pelo WhatsApp com **modelo aprovado** (campo novo na Central), só para quem autorizou e não pediu SAIR. **Desligado** até `CREDIARIO_AVISOS=1`. |
| Condicional | `POST /condicionais` (termo de responsabilidade obrigatório, prazo máximo configurável, cliente com condicional vencida não abre outra): as peças **saem do estoque** na hora. Devolução parcial/total e troca (`/devolver`), compra (`/comprar`) pela venda normal do PDV (caixa, pagamento, nota); se a venda falha, a peça segue com o cliente. Lista com vencidas e valor com o cliente. |
| Plano/ramo | `/crediario` e `/condicionais` só no ramo Moda (barrado no servidor). |

## Testes

`fase4-crediario-condicional.test.ts`: 2 testes (cálculos + fluxo completo com banco), passando.

## Notas (código)

| | Antes | Agora | Por quê |
|---|---|---|---|
| Roupas | 7,6 | **9,2** | Crediário completo e condicional com estoque certo; falta tela, e a grade nos marketplaces (Fase 6) |
| Geral | 9,0 | **9,1** | |

## Depende do dono

- Ok de layout para as telas (Crediário no cadastro do cliente e no PDV, Condicionais).
- Modelo de mensagem aprovado na Meta e `CREDIARIO_AVISOS=1`, se quiser os lembretes.
- Revisar com o advogado o texto do termo da condicional e do contrato do crediário.
