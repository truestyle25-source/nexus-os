# Fase 6 — Roupas: grade nos marketplaces, grade no dia a dia e vendedores (11/12/2026)

Branch: `claude/project-thread-keldcp`. Migração nova (aditiva, **não aplicada em produção**): `202701320000_roupas_grade_canais_vendedores` (tabelas `GradeAnuncio` e `ComissaoRegra` com RLS; coluna `Meta.vendedorId`).

## O que foi feito

| Item | Resultado |
|---|---|
| Vínculo da grade com o canal | `GradeAnuncio` liga cada variação do anúncio (ML `variation_id`, Shopee `model_id`, Nuvemshop/Shopify `variant id`) à variação do NEXUS (tamanho/cor). Ligar automático (`POST /moda/grade-canais/vincular`): lê as variações no canal e casa por SKU/código de barras e depois por tamanho+cor. Manual (`PUT /moda/grade-canais/vinculo`), desligar e listar. |
| Prévia por canal | `GET /moda/grade-canais/previa`: o corpo exato que vai para ML (variations com SIZE/COLOR e SELLER_SKU), Shopee (tier_variation + model), Nuvemshop (attributes + variants) e Shopify (options + variants), com avisos (sem SKU, SKU repetido, preço zero, sem foto pública, limite de variações). Cor "Única" não vira atributo. |
| Publicar com grade | `POST /moda/grade-canais/publicar`: ML, Nuvemshop e Shopify (Shopify nasce **rascunho**). Avisos pedem confirmação (409 `CONFIRMAR_AVISOS`); erros graves bloqueiam. Ao publicar, as variações já ficam ligadas. |
| Estoque por variação | ML: o sync de estoque agora envia a quantidade **por variação** dos anúncios ligados (antes pulava anúncio com variações). O corpo leva todas as variações (o ML apaga as que faltarem). Nuvemshop: `POST /moda/grade-canais/estoque/nuvemshop`. |
| Pedido pela variação | ML: pedido com `variation_id` ligado baixa o tamanho/cor certo (antes baixava o produto espelho do anúncio). Shopify/Nuvemshop: o `variant_id` ligado vale mesmo se o SKU no canal for diferente. |
| Grade no dia a dia | Preço em lote por tamanho/cor (`PUT /moda/grade/:id/preco`), reposição por grade (vendido × estoque × dias de cobertura, o que acaba primeiro no topo), curva de tamanhos e cores (`/moda/grade/curva-tamanhos`), transferência de vários tamanhos de uma vez entre lojas (usa a transferência em 2 passos). |
| Vendedores | Regras de comissão: **produto → categoria → faixa** (a faixa alcançada no mês vale para o mês todo) → padrão. Sem regras o relatório antigo dá o mesmo valor. Metas por vendedor e mês (`PUT /vendedores/metas`), ranking (`GET /vendedores/ranking`): vendido, líquido de devoluções, peças por atendimento, ticket, meta, % atingido, projeção do mês e quanto falta. O relatório de comissão agora respeita a filial de quem é limitado a uma loja. |
| Plano/ramo | `/moda/*` e `/vendedores/*` no módulo Moda. |

## Limitações documentadas

- **Shopee**: publicar pelo NEXUS não está ligado (a Shopee exige subir as fotos pelo serviço de mídia dela). Há prévia do corpo e ligação das variações de um item já criado lá.
- Shopify: estoque por variante exige o "location" da loja; fica para quando houver uma loja real conectada (o pedido já baixa a variação certa).
- Nada disso foi testado contra os canais reais (não há contas conectadas). Os testes usam um servidor dublê com as rotas e formatos da documentação.

## Testes

`fase6-grade-vendedores.test.ts`: 4 testes (corpos dos 4 canais, casamento de variações, prioridade da comissão, fluxo com banco: prévia, Central salvando a Nuvemshop, publicação com 6 variações ligadas, envio de estoque, vínculo manual + pedido Shopify pela variante, ML sem chamada quando igual, comissão antes/depois das regras, filtro por filial, metas, ranking, isolamento entre empresas, preço em lote, reposição, curva e transferência). Também passaram `roupas-grade-troca`, `integracoes-lojas-online`, `admin-licencas`.

## Notas (código)

| | Antes | Agora | Por quê |
|---|---|---|---|
| Roupas | 9,2 | **9,6** | Grade nos canais com estoque e pedido por variação, gestão de grade e vendedores completos; falta tela e Shopee publicar |
| Geral | 9,2 | **9,3** | |

## Depende do dono

- Ok de layout: tela "Grade nos canais" (prévia, publicar, ligar variações), metas/ranking de vendedores e regras de comissão, reposição e curva de tamanhos.
- Conectar ao menos um canal real (ML, Nuvemshop ou Shopify) para homologar com uma peça de teste.
