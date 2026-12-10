-- Performance (módulo 6): só cria índices. Não altera nem apaga dados.
-- IF NOT EXISTS: pode rodar de novo sem erro.

-- Vendas por empresa + situação + período (Início, relatórios, financeiro)
CREATE INDEX IF NOT EXISTS "Venda_empresaId_status_createdAt_idx" ON "Venda"("empresaId", "status", "createdAt");

-- Histórico de compras de um cliente (tela Clientes, Clube)
CREATE INDEX IF NOT EXISTS "Venda_clienteId_idx" ON "Venda"("clienteId");

-- Vendas de um produto (relatórios, curva ABC, produtos parados)
CREATE INDEX IF NOT EXISTS "VendaItem_produtoId_idx" ON "VendaItem"("produtoId");

-- Itens de uma compra
CREATE INDEX IF NOT EXISTS "CompraItem_compraId_idx" ON "CompraItem"("compraId");

-- Movimentos por tipo e período (produtos parados, relatórios de estoque)
CREATE INDEX IF NOT EXISTS "EstoqueMovimentacao_empresaId_tipo_createdAt_idx" ON "EstoqueMovimentacao"("empresaId", "tipo", "createdAt");
