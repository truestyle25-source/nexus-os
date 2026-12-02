-- Fase 4 · plano 1 — PIX dinâmico do PDV. Só adição: colunas novas (todas opcionais) e um índice único.
ALTER TABLE "PixCobranca" ADD COLUMN "provedor" TEXT;
ALTER TABLE "PixCobranca" ADD COLUMN "idProvedor" TEXT;
ALTER TABLE "PixCobranca" ADD COLUMN "filialId" TEXT;
ALTER TABLE "PixCobranca" ADD COLUMN "usuarioId" TEXT;
ALTER TABLE "PixCobranca" ADD COLUMN "valorPago" DECIMAL(12,2);
ALTER TABLE "PixCobranca" ADD COLUMN "statusProvedor" TEXT;

CREATE UNIQUE INDEX "PixCobranca_provedor_idProvedor_key" ON "PixCobranca"("provedor", "idProvedor");
