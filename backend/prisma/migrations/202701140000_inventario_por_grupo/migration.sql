-- Inventário por grupo de produto. Aditiva: só cria colunas com padrão/NULL;
-- folhas antigas continuam valendo como "filial inteira".
ALTER TABLE "SessaoInventario" ADD COLUMN IF NOT EXISTS "grupoIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "SessaoInventario" ADD COLUMN IF NOT EXISTS "grupoNomes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ContagemInventario" ADD COLUMN IF NOT EXISTS "grupo" TEXT;
