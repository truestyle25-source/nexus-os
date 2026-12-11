# Fase 3 — Mercado: promoções, compras de rede, caixa e perdas (11/12/2026)

Branch: `claude/project-thread-keldcp`. Migração nova (aditiva, **não aplicada em produção**): `202701290000_mercado_completo`.

## O que foi feito

| Item | Resultado | Teste |
|---|---|---|
| 3.1 Promoções | Regras no banco (`RegraPromocional`): **leve X pague Y**, **atacado** (a partir de N un, preço ou %), **% por grupo/marca/produto/todos**, **preço de oferta**; agenda por **filial, datas, dias da semana e horário** (vira a meia-noite); **prioridade**; uma regra por linha, sem somar com o preço do Clube ou a oferta do cadastro (só se a regra "acumula"); desconto nunca passa da linha. Aplicada **só no servidor** em `POST /vendas` (linha guarda `regraPromocionalId`); o PDV pergunta em `POST /pdv/promocoes-mercado`. Caixa offline que cobrou sem a promoção: a venda fica com o valor recebido e a diferença vai para a auditoria. Promoção não entra na alçada de desconto do operador. Mesa e pedido do Clube ficam de fora (preço fechado). | `fase3-promocoes-engine` (6), `fase3-mercado-banco` |
| 3.1 Etiquetas e consulta de preço | `GET /mercado/etiquetas-oferta` (de/por) e `GET /pdv/consulta-preco` (preço, oferta e promoções que valem agora na filial). | `fase3-mercado-banco` |
| 3.2 Compras de rede | Cotação com vários fornecedores (`/compras/cotacoes`): envio pelo e-mail/WhatsApp que Compras já usa, lançamento das propostas, **quadro comparativo** (melhor preço que atende a quantidade), fechamento gera **um pedido por fornecedor vencedor** (rascunho, passa pela aprovação de sempre) para a filial que compra, e **distribuição** para as lojas com a transferência que já existe (envio → recebimento com divergência) + NF-e de transferência da Fase 2. Fechar/distribuir de novo não duplica. | `fase3-mercado-banco` |
| 3.3 Caixa rápido | **Fechamento cego** (Configurações › PDV, desligado por padrão): o operador não vê o esperado; o supervisor vê. **Quebra de caixa por operador** (`GET /relatorios/caixa/quebras`: faltas, sobras, maior falta, divergências abertas). Sangria com alçada, histórico e permissões já existiam. | `fase3-mercado-banco` |
| 3.4 Perdas e validade | **Painel de perdas** (`GET /mercado/perdas`): perda, avaria, vencido, furto e ajuste para menos em R$ (custo gravado) e % do faturamento, por grupo e produto, contra a **meta** (`/mercado/metas-perda`, por filial e/ou grupo). **Rebaixa automática** de lote perto de vencer (Configurações › Estoque: dias e %; desligada por padrão): cria uma oferta por lote na filial dele até a validade, sem duplicar; roda a cada 6 h. | `fase3-mercado-banco` |
| Plano/ramo | Rotas novas de promoção, cotação e perdas ficam no módulo `varejo` (Mercado/Outro), barradas no servidor para os outros ramos. | — |

## Testes

- Novos: 7 (6 do motor + 1 com banco cobrindo promoção na venda, offline, isolamento entre empresas, cotação, distribuição, rebaixa, perdas, quebra e fechamento cego).
- Suíte backend completa com Fases 2 e 3: **882 testes, 860 ok, 22 pulados (chave externa), 0 falhas**. TypeScript sem erro no backend e no frontend.

## Tela

Única mudança de tela: no PDV, com o **fechamento cego ligado**, o "esperado em gaveta" aparece como "oculto (fechamento cego)" para o operador. Desligado (padrão), nada muda.
As telas novas (Promoções, Cotação de rede, Perdas) são layout novo e **esperam o ok do dono**.

## Notas (código)

| | Antes | Agora | Por quê |
|---|---|---|---|
| Mercado | 8,1 | **9,4** | Promoções completas no servidor, compra de rede com distribuição, perdas com meta, quebra por operador; falta tela e balança/caixa rápido físico (fila) |
| Geral | 8,8 | **9,0** | |

## Depende do dono

- Ok para as telas novas e para aplicar a migração em produção.
- Ligar fechamento cego e rebaixa por validade em Configurações, se quiser.
