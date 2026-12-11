-- Fase 6 (Roupas): grade nos marketplaces e regras de comissão/metas por vendedor. Só aditiva.

-- AlterTable
ALTER TABLE "Meta" ADD COLUMN     "vendedorId" TEXT;

-- CreateTable
CREATE TABLE "GradeAnuncio" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "canal" TEXT NOT NULL,
    "anuncioId" TEXT NOT NULL,
    "variacaoExternaId" TEXT NOT NULL,
    "produtoId" TEXT NOT NULL,
    "modeloId" TEXT,
    "sku" TEXT,
    "origem" TEXT NOT NULL DEFAULT 'MANUAL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GradeAnuncio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComissaoRegra" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "tipo" TEXT NOT NULL,
    "minimo" DECIMAL(12,2),
    "categoriaId" TEXT,
    "percentual" DECIMAL(5,2) NOT NULL,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ComissaoRegra_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GradeAnuncio_empresaId_produtoId_idx" ON "GradeAnuncio"("empresaId", "produtoId");

-- CreateIndex
CREATE INDEX "GradeAnuncio_empresaId_canal_anuncioId_idx" ON "GradeAnuncio"("empresaId", "canal", "anuncioId");

-- CreateIndex
CREATE UNIQUE INDEX "GradeAnuncio_empresaId_canal_anuncioId_variacaoExternaId_key" ON "GradeAnuncio"("empresaId", "canal", "anuncioId", "variacaoExternaId");

-- CreateIndex
CREATE INDEX "ComissaoRegra_empresaId_tipo_ativo_idx" ON "ComissaoRegra"("empresaId", "tipo", "ativo");

-- CreateIndex
CREATE INDEX "Meta_empresaId_vendedorId_periodo_idx" ON "Meta"("empresaId", "vendedorId", "periodo");

-- AddForeignKey
ALTER TABLE "GradeAnuncio" ADD CONSTRAINT "GradeAnuncio_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComissaoRegra" ADD CONSTRAINT "ComissaoRegra_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['GradeAnuncio', 'ComissaoRegra'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON public.%I', t);
    EXECUTE format('CREATE POLICY nexus_tenant ON public.%I AS PERMISSIVE FOR ALL TO PUBLIC
       USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
       WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())', t);
  END LOOP;
END $$;
