# Fase 7 — Alimentação: delivery próprio, iFood e operação do restaurante (11/12/2026)

Branch: `claude/project-thread-keldcp`. Migração nova (aditiva, **não aplicada em produção**): `202701330000_alimentacao_delivery_ifood_operacao` (tabelas `Entregador`, `PedidoDelivery`, `IfoodEvento`, `OperacaoRestaurante`, `HorarioEspecial` com RLS; colunas `ComandaItem.descontoUnit`, `horarioEspecialId`, `acrescimo`).

## O que foi feito

| Item | Resultado |
|---|---|
| Delivery próprio | `POST /delivery/pedidos` (telefone, balcão, WhatsApp, site): cliente, endereço, entrega ou retirada, troco, previsão. Os itens vão numa comanda tipo ENTREGA, então cozinha, impressão por setor e caixa são os mesmos das mesas. Taxa: a digitada, ou a do bairro (mesmo cadastro de bairros do Clube); bairro sem taxa pede a taxa. |
| Status e entregador | RECEBIDO → CONFIRMADO → PREPARANDO → PRONTO → SAIU (com entregador) → ENTREGUE, ou CANCELADO com motivo (não cancela pedido já recebido no caixa). Histórico de cada etapa. Acerto dos entregadores por período (entregas, taxas, tempo médio). |
| Acompanhamento do cliente | Link público `/publico/delivery/:token`: número, loja, status, previsão e etapas, **sem endereço, telefone ou valores**; limite por link e IP. |
| Receber no caixa | `POST /delivery/pedidos/:id/receber`: fecha a conta (a taxa de entrega entra como frete, SKU já tratado na NFC-e) e registra a venda pelo mesmo `POST /vendas` do PDV, com chave de idempotência. iFood pago online vira forma OUTRO com referência `IFOOD-<número>`. |
| iFood (código pronto) | Card **iFood** na Central (Client ID, Client Secret, merchantId, filial dos pedidos, receber e confirmar automático). Polling a cada 30 s (só com `IFOOD_POLLING=1`). Cada evento é gravado antes de tratar e só recebe "acknowledgment" depois: **pedido nunca entra duas vezes**, e pedido com erro (ex.: item sem código externo igual ao SKU) volta no próximo polling. Pedido novo entra na cozinha; status do NEXUS avisa o iFood antes (se o iFood recusar, nada muda); cancelamento pede o motivo do iFood; cancelado/concluído pelo iFood atualiza aqui. |
| Happy hour | `/restaurante/horarios-especiais`: % ou preço fixo por dia/horário (aceita virar a meia-noite), por produto ou categoria, por loja. Vale o preço **da hora do pedido**; na venda entra como desconto da linha (regra da loja, fora da alçada do operador). |
| Couvert e consumação mínima | `/restaurante/operacao` por loja: couvert por pessoa (dias/horário) e consumação mínima por pessoa. Lançados pelo sistema ao fechar a conta, fora da taxa de serviço, sem duplicar ao fechar de novo e sem poder lançar à mão. |
| Ficha técnica | Aviso (não bloqueia) ao lançar um prato quando os ingredientes não dão para os pedidos em aberto; `/cozinha/faltas` por loja; `/cozinha/fichas-sem-baixa` lista pratos com ficha que não são do tipo KIT (a venda não baixaria os ingredientes). A baixa acontece **uma vez só**, na venda (repetir a venda com a mesma chave não baixa de novo). |
| Caixa (PDV) | Única mudança em tela existente: o total da conta puxada da mesa soma couvert/consumação/entrega e desconta o happy hour; o aviso "Conta X no caixa" diz o que foi incluído; o cupom lista essas linhas. Sem elemento novo na tela. |
| Plano/ramo | `/delivery`, `/ifood`, `/restaurante` no módulo Mesas (Alimentação). |

## Limitações documentadas

- iFood: nada foi testado contra o iFood real (precisa do credenciamento e de uma loja autorizada). As rotas seguem a documentação pública da API de Parceiros e devem ser conferidas na homologação do iFood. Atualização do cardápio do iFood pelo NEXUS ficou de fora (exige a API de catálogo liberada no credenciamento): o preço cobrado na venda é o do NEXUS.
- Telas novas (delivery, entregadores, configuração de happy hour/couvert, acompanhamento público) esperam o ok de layout.

## Testes

`fase7-delivery-ifood-operacao.test.ts`: 2 testes (janelas/happy hour/acréscimos/status; fluxo com banco completo: mesa com happy hour + couvert + consumação vendida a 157,20, baixa da ficha técnica sem duplicar, delivery com taxa por bairro, entregador, link público, receber no caixa 37,00, acerto; iFood com servidor dublê: importação, confirmação automática, ack só do tratado, evento repetido, aviso de status, motivos e cancelamento pelo iFood; isolamento entre empresas). `alimentacao-comandas` e `devolucao-pix-conta-por-item` atualizados só para os dois campos novos dos totais.

## Notas (código)

| | Antes | Agora | Por quê |
|---|---|---|---|
| Alimentação | 8,8 | **9,6** | Delivery próprio, iFood pronto para ligar, happy hour, couvert, consumação e alerta da ficha técnica |
| Geral | 9,3 | **9,4** | |

## Depende do dono

- Credenciamento no iFood (Client ID/Secret) e autorização da loja; ligar `IFOOD_POLLING=1` no servidor.
- Ok de layout das telas novas.
