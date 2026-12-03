-- Inventário por grupo e tipo de produto, com código de barras na folha e
-- ajuste automático ao concluir. Aditiva: só cria colunas com padrão/NULL;
-- folhas antigas continuam valendo como "filial inteira".
ALTER TABLE "SessaoInventario" ADD COLUMN IF NOT EXISTS "grupoIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "SessaoInventario" ADD COLUMN IF NOT EXISTS "grupoNomes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "SessaoInventario" ADD COLUMN IF NOT EXISTS "tipoIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "SessaoInventario" ADD COLUMN IF NOT EXISTS "tipoNomes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "SessaoInventario" ADD COLUMN IF NOT EXISTS "estoqueAjustado" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ContagemInventario" ADD COLUMN IF NOT EXISTS "grupo" TEXT;
ALTER TABLE "ContagemInventario" ADD COLUMN IF NOT EXISTS "tipo" TEXT;
ALTER TABLE "ContagemInventario" ADD COLUMN IF NOT EXISTS "codigoBarras" TEXT;
ALTER TABLE "ContagemInventario" ADD COLUMN IF NOT EXISTS "sku" TEXT;
