-- Plano por ramo, etapa D (alimentação): escolhas do preparo, mesas/comandas e cozinha. Só ADICIONA.
ALTER TABLE "Produto" ADD COLUMN "opcoesPreparo" JSONB;

CREATE TABLE "Comanda" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL DEFAULT 'MESA',
    "identificacao" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ABERTA',
    "pessoas" INTEGER,
    "clienteNome" TEXT,
    "observacao" TEXT,
    "taxaServicoPct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "abertaPorId" TEXT NOT NULL,
    "abertaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fechadaEm" TIMESTAMP(3),
    "vendaId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Comanda_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Comanda_empresaId_filialId_status_idx" ON "Comanda"("empresaId", "filialId", "status");
ALTER TABLE "Comanda" ADD CONSTRAINT "Comanda_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ComandaItem" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "comandaId" TEXT NOT NULL,
    "produtoId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "quantidade" DECIMAL(14,3) NOT NULL,
    "precoUnit" DECIMAL(10,2) NOT NULL,
    "escolhas" JSONB,
    "observacao" TEXT,
    "statusCozinha" TEXT,
    "lancadoPorId" TEXT NOT NULL,
    "lancadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "prontoEm" TIMESTAMP(3),
    "canceladoEm" TIMESTAMP(3),
    "canceladoPor" TEXT,
    "motivoCancel" TEXT,
    CONSTRAINT "ComandaItem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ComandaItem_empresaId_statusCozinha_idx" ON "ComandaItem"("empresaId", "statusCozinha");
CREATE INDEX "ComandaItem_comandaId_idx" ON "ComandaItem"("comandaId");
ALTER TABLE "ComandaItem" ADD CONSTRAINT "ComandaItem_comandaId_fkey" FOREIGN KEY ("comandaId") REFERENCES "Comanda"("id") ON DELETE CASCADE ON UPDATE CASCADE;
