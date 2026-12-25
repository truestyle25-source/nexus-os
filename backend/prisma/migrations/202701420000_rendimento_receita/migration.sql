-- 25/12/2026: ficha técnica pela receita inteira (plano da IA, Fase 7). Nenhum dado existente muda de valor.
-- 1) Quantas unidades a receita rende. Nulo = a ficha descreve 1 unidade, como sempre foi.
ALTER TABLE "Produto" ADD COLUMN "rendimentoReceita" DECIMAL(14,3);
ALTER TABLE "Produto" ADD CONSTRAINT "Produto_rendimentoReceita_check" CHECK ("rendimentoReceita" > 0);
-- 2) 10 g de fermento em 30 pães = 0,000333333 kg por pão: com 3 casas virava zero. Só amplia (12,3 → 18,9).
ALTER TABLE "ComposicaoKit" ALTER COLUMN "quantidadePorKit" TYPE DECIMAL(18,9);
