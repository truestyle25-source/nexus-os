-- Aditiva (26/12/2026): monitor da mesa (cliente pede, chama o atendente e paga com PIX na própria mesa).
-- Só cria colunas e tabelas novas; nada existente muda.
-- AlterTable
ALTER TABLE "CardapioQr" ADD COLUMN     "monitorPix" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "monitorTema" TEXT NOT NULL DEFAULT 'ESCURO',
ADD COLUMN     "tokenMonitor" TEXT;

-- CreateTable
CREATE TABLE "PagamentoMesa" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "cardapioQrId" TEXT NOT NULL,
    "mesa" TEXT NOT NULL,
    "comandaId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "itemIds" TEXT[],
    "total" DECIMAL(12,2) NOT NULL,
    "taxaServico" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "cobrarTaxa" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'AGUARDANDO',
    "fechouConta" BOOLEAN NOT NULL DEFAULT false,
    "vendaId" TEXT,
    "pagoEm" TIMESTAMP(3),
    "verificadoEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PagamentoMesa_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PagamentoMesaParte" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "pagamentoId" TEXT NOT NULL,
    "ordem" INTEGER NOT NULL,
    "valor" DECIMAL(12,2) NOT NULL,
    "txids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "txidPago" TEXT,
    "pagoEm" TIMESTAMP(3),
    "comprovantes" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PagamentoMesaParte_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChamadoMesa" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "cardapioQrId" TEXT NOT NULL,
    "mesa" TEXT NOT NULL,
    "motivo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ABERTO',
    "atendidoPorId" TEXT,
    "atendidoEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChamadoMesa_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PagamentoMesa_empresaId_filialId_status_idx" ON "PagamentoMesa"("empresaId", "filialId", "status");

-- CreateIndex
CREATE INDEX "PagamentoMesa_comandaId_idx" ON "PagamentoMesa"("comandaId");

-- CreateIndex
CREATE INDEX "PagamentoMesaParte_empresaId_idx" ON "PagamentoMesaParte"("empresaId");

-- CreateIndex
CREATE UNIQUE INDEX "PagamentoMesaParte_pagamentoId_ordem_key" ON "PagamentoMesaParte"("pagamentoId", "ordem");

-- CreateIndex
CREATE INDEX "ChamadoMesa_empresaId_filialId_status_idx" ON "ChamadoMesa"("empresaId", "filialId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CardapioQr_tokenMonitor_key" ON "CardapioQr"("tokenMonitor");

-- AddForeignKey
ALTER TABLE "PagamentoMesa" ADD CONSTRAINT "PagamentoMesa_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PagamentoMesaParte" ADD CONSTRAINT "PagamentoMesaParte_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PagamentoMesaParte" ADD CONSTRAINT "PagamentoMesaParte_pagamentoId_fkey" FOREIGN KEY ("pagamentoId") REFERENCES "PagamentoMesa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChamadoMesa" ADD CONSTRAINT "ChamadoMesa_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['PagamentoMesa', 'PagamentoMesaParte', 'ChamadoMesa'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON %I', t);
    EXECUTE format('CREATE POLICY nexus_tenant ON %I AS PERMISSIVE FOR ALL TO PUBLIC USING ("empresaId" = (SELECT public.app_empresa_id()) OR (SELECT public.app_escopo_sistema())) WITH CHECK ("empresaId" = (SELECT public.app_empresa_id()) OR (SELECT public.app_escopo_sistema()))', t);
  END LOOP;
END $$;
