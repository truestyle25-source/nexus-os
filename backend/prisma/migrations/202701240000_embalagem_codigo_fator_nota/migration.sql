-- Caixa fechada no PDV e fator lembrado na entrada por XML. Só adiciona colunas opcionais.
ALTER TABLE "ProdutoCodigoBarras" ADD COLUMN IF NOT EXISTS "quantidade" DECIMAL(14,3);
ALTER TABLE "FornecedorProduto" ADD COLUMN IF NOT EXISTS "unidadeNota" TEXT;
ALTER TABLE "FornecedorProduto" ADD COLUMN IF NOT EXISTS "fatorNota" DECIMAL(14,6);
