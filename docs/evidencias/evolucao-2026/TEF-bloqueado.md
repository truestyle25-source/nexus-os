# TEF / ConnectTEF — BLOQUEADO (só documentação)

Por decisão do proprietário (10/12/2026), maquininha multimarca (ConnectTEF) está **pausada**. Nada foi implementado nesta missão.

Situação no código hoje: cartão no PDV pela Point (Mercado Pago) via Central; demais maquininhas = lançamento manual da forma CARTÃO com conferência no fechamento de caixa.

Quando desbloquear (resumo da pesquisa de 10/12, `maquininhas-multimarca`):
1. Contrato com a ConnectTEF (Smart POS via API) e credenciais de homologação.
2. Card "TEF" na Central (mesmo padrão dos outros provedores: segredo cifrado, teste de conexão).
3. PDV: cobrança enviada ao terminal, espera do retorno (aprovado/negado/cancelado), comprovante, estorno; idempotência pela chave da venda.
4. Conciliação: NSU/autorização na VendaPagamento e no fechamento de caixa.
5. Homologação com a adquirente antes do piloto.

Impacto na nota: sem TEF as notas de código ficam no máximo em 9,7–9,8 por ramo.
