# Simulação de um dia inteiro no NEXUS (SIM-D) · 11/12/2026

Ambiente isolado: banco de teste novo e descartável (todas as migrações do `main` ac54df5, regras de acesso RLS ligadas como em produção), servidor e telas do próprio repositório, provedores de fora simulados (Focus, Mercado Pago, Asaas, e-mail, mapas, IA). **Nada em produção, nenhuma chave real, nenhum dado real.**

## 1. Resultado em uma frase

O dia rodou nos 3 ramos e nas telas novas dos PRs 107 e 108 **sem nenhum erro 500**, mas achei **8 defeitos** (1 crítico, 4 altos, 3 médios), todos no que entrou ontem. Os 8 já estão **corrigidos e retestados** num PR rascunho; o merge espera o seu ok.

## 2. Como foi o dia

Quatro empresas de teste trabalharam o dia todo: **Mercado** (2 lojas, 4 caixas, 300 produtos), **Loja de roupas** (grade de 96 peças, 3 vendedoras), **Restaurante** (12+ mesas, garçons, cozinha, delivery) e uma **Rede** de 3 lojas.

| Bloco | O que foi feito | Verificações |
|---|---|---|
| Regressão (rodadas de 02/12 e 03/12) | cadastro, 2FA, planos, vendas em 4 caixas, inventário, trocas, mesas, fiscal, LGPD | Tudo que falhou foi roteiro antigo (a regra do sistema mudou de propósito: sangria pede supervisor, loja extra pede confirmação de valor). Nenhum defeito novo. |
| Roupas (novo) | crediário (análise, limite, venda em 3x, recebimento, estorno, atraso com multa e juros, carnê), condicional (retirada, devolução, compra, vencida), vendedores (comissão por faixa, meta, ranking), grade (preço em lote, reposição, curva de tamanhos, prévia na Nuvemshop) | 39 ok, 5 falhas → D4, D5, D7 |
| Restaurante (novo) | setores e tickets, garçom, conta por item, couvert, 10%, happy hour, QR na mesa, delivery (motoboy, acompanhamento, recebimento, acerto) | 30 ok → D2, D3 (as outras falhas eram do roteiro) |
| Mercado e gestão (novo) | promoções (leve/pague, atacado), consulta de preço, etiquetas, cotação de rede, perdas, quebra de caixa, SPED, apuração, painel do dono, RH (jornada, escala, ponto, banco de horas, folha), modelo por ramo | 30 ok → D1, D6, D8 |
| Reteste das correções | os mesmos passos que falharam, mais uma venda de verdade na tela do PDV | **9 de 9 ok** |

Total: 2.880 chamadas ao servidor, **0 erro 500**. As únicas respostas 503 foram do Asaas antes de eu ligar a chave simulada.

## 3. Defeitos por gravidade

### Crítico

**D1 · Mercado: promoção não chega ao caixa.** "Leve 3 pague 2", atacado, % por grupo e preço de oferta são cadastrados, aparecem na etiqueta da gôndola e na consulta de preço, mas a tela do PDV não pergunta ao servidor pelas promoções. O cliente pagou **R$ 19,47 em 3 unidades que deveriam sair por R$ 12,98**. O sistema só registra na auditoria que "o cliente deixou de economizar". Etiqueta com um preço e caixa cobrando outro é problema com o Procon.
- Foto do problema: `fotos/m5-pdv-3-unidades-leve3pague2-cobra-cheio.png`
- Correção: o PDV pergunta as promoções do carrinho ao servidor e mostra uma linha **"🏷️ Promoção (Leve 3 pague 2) − R$ 6,49"** logo abaixo do Subtotal, do mesmo jeito que já aparece o desconto de membro do Clube. Sem internet, continua o preço normal, como hoje. Fotos: `fotos/x1-correcao-pdv-leve3pague2-aplicado.png` e `x2-correcao-pdv-venda-finalizada.png`. A venda feita na tela gravou R$ 12,98.
- ⚠️ **Muda a tela do PDV** (uma linha nova no resumo). Precisa do seu ok de layout.

### Alto

**D2 · Restaurante: pedido pelo QR duplica item na conta.** O cliente pede pelo celular "porção de batata + X-Burger" sem escolher o ponto da carne (obrigatório). O celular aceita. Quando o garçom clica em Aceitar, dá erro, mas a batata **já foi lançada na mesa**. Cada nova tentativa lança outra batata: a mesa ficou com 2 batatas a mais.
- Correção: o celular já recusa o pedido sem as opções obrigatórias ("X-Burger: escolha Ponto"). Se o aceite falhar por qualquer motivo, nada fica lançado pela metade.

**D3 · Restaurante: happy hour com conta dividida trava o caixa.** Com happy hour ligado, quando a mesa divide a conta por item (1 de 3 refrigerantes), a parte separada perde o desconto do happy hour. O caixa recusa o pagamento ("soma dos pagamentos não confere") nas duas partes e **a mesa não fecha**.
- Correção: a parte separada mantém o desconto do happy hour.

**D4 · Roupas: condicional reenviada devolve peça "fantasma" ao estoque.** A cliente leva 2 peças iguais e compra 1. Se a internet cai e o caixa envia de novo, o sistema marca as 2 como vendidas e põe 1 peça a mais no estoque. Só existe uma venda, mas o estoque fica errado.
- Correção: o reenvio com a mesma chave devolve a venda que já foi feita, sem mexer no estoque.

**D6 · RH: impossível lançar compensação ou pagamento no banco de horas.** A tela manda "2 horas" e o servidor exige número negativo. Do outro lado, a validação não aceita número negativo. Resultado: dar folga ou pagar as horas extras **nunca funciona** (erro 422).
- Correção: compensação e pagamento sempre tiram horas do banco (a tela continua mandando as horas em positivo). Ajuste aceita mais ou menos.

### Médio

**D5 · Roupas: duas vendedoras abrindo condicional ao mesmo tempo.** 3 de 4 receberam "Registro duplicado" (número repetido). Corrigido com trava de numeração. O crediário usava a mesma forma de numerar e recebeu a mesma trava por precaução; no teste ele passou com 8 vendas simultâneas.

**D7 · Roupas: meta do vendedor some para o gerente.** O dono cadastra a meta em "Todas as lojas". O gerente, que só vê a loja dele, abre o ranking e a meta aparece vazia (sem % atingido nem projeção).
- Correção: sem meta específica da loja, vale a meta "todas as lojas".
- Foto: `fotos/r5-roupas-vendedores-visao-do-gerente-sem-meta.png`.

**D8 · Mercado: cotação distribuída antes de a mercadoria chegar.** Ao fechar a cotação, "Distribuir" já transferia 40 unidades da loja 1 para a loja 2, tirando do estoque que estava na prateleira, e emitia a NF-e de transferência de uma mercadoria que ainda não tinha chegado.
- Correção: a distribuição fica pendente, com explicação, até a compra ser recebida.

### Ressalvas (não corrigidas, para você decidir)
- Bebida sem "envia para a cozinha" não sai no ticket do setor Bar, mesmo com o setor marcado para ela. Pergunta: o bar quer ticket de bebida?
- Delivery: quando o caixa reenvia o recebimento, a resposta é "já foi paga" em vez de mostrar a venda que já existe. Não duplica nada, é só a mensagem.
- A tela do caixa não tem botão para a consulta de preço nova (o servidor já tem).
- O SPED só sai quando o cadastro tem código IBGE do município e os dados do contador. A tela lista o que falta, em português.

## 4. O que ficou como limitação (sem chave)
Focus NFe real, Asaas de produção, TEF/maquininha de qualquer marca e iFood foram simulados ou não testados, como combinado.

## 5. Fotos (em `simulacao-dia-completo/fotos/`)
r1–r5 roupas · a1–a7 restaurante (inclui o cardápio do QR no celular) · m1–m5 mercado · g1–g4 gestão (painel do dono, escala, banco de horas, tela fixa) · x1–x2 correção do PDV.

## 6. Próximos passos
1. Seu ok no layout da linha "Promoção" do PDV (D1).
2. Seu ok para o merge do PR rascunho. Ele não tem migração, então não precisa rodar o "Migrar produção".
