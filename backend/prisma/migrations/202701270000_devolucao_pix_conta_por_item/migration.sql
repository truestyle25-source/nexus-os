-- 10/12/2026: devolução de PIX e troca em dinheiro; divisão da conta da mesa por item.
-- Aditiva: só colunas opcionais e uma tabela nova. Nada muda nos dados de hoje.
-- AlterTable
ALTER TABLE "ComandaItem" ADD COLUMN     "pagoEm" TIMESTAMP(3),
ADD COLUMN     "vendaId" TEXT;

-- AlterTable
ALTER TABLE "DevolucaoVenda" ADD COLUMN     "autorizadoPorId" TEXT,
ADD COLUMN     "caixaId" TEXT;

-- CreateTable
CREATE TABLE "PixDevolucao" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "vendaId" TEXT NOT NULL,
    "pixCobrancaId" TEXT,
    "devolucaoVendaId" TEXT,
    "chave" TEXT NOT NULL,
    "valor" DECIMAL(12,2) NOT NULL,
    "modo" TEXT NOT NULL DEFAULT 'AUTOMATICA',
    "status" TEXT NOT NULL DEFAULT 'SOLICITADA',
    "provedor" TEXT,
    "idDevolucao" TEXT,
    "statusProvedor" TEXT,
    "erro" TEXT,
    "motivo" TEXT,
    "usuarioId" TEXT NOT NULL,
    "autorizadoPorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PixDevolucao_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PixDevolucao_chave_key" ON "PixDevolucao"("chave");

-- CreateIndex
CREATE INDEX "PixDevolucao_empresaId_vendaId_idx" ON "PixDevolucao"("empresaId", "vendaId");

-- CreateIndex
CREATE INDEX "PixDevolucao_pixCobrancaId_idx" ON "PixDevolucao"("pixCobrancaId");

-- CreateIndex
CREATE INDEX "ComandaItem_vendaId_idx" ON "ComandaItem"("vendaId");

-- AddForeignKey
ALTER TABLE "PixDevolucao" ADD CONSTRAINT "PixDevolucao_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
BEGIN
  EXECUTE 'ALTER TABLE public."PixDevolucao" ENABLE ROW LEVEL SECURITY';
  EXECUTE 'DROP POLICY IF EXISTS nexus_tenant ON public."PixDevolucao"';
  EXECUTE 'CREATE POLICY nexus_tenant ON public."PixDevolucao" AS PERMISSIVE FOR ALL TO PUBLIC
     USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
     WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())';
END $$;
