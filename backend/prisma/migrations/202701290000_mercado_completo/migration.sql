-- Fase 3 (11/12/2026): mercado completo. SÓ ADITIVA: tabelas novas (promoções do mercado, cotação, metas de perda)
-- e uma coluna opcional em VendaItem. Nenhum dado existente muda.


-- AlterTable
ALTER TABLE "VendaItem" ADD COLUMN     "regraPromocionalId" TEXT;

-- CreateTable
CREATE TABLE "RegraPromocional" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "alvo" TEXT NOT NULL,
    "alvoIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "leve" INTEGER,
    "pague" INTEGER,
    "quantidadeMinima" DECIMAL(12,3),
    "percentual" DECIMAL(5,2),
    "preco" DECIMAL(12,2),
    "prioridade" INTEGER NOT NULL DEFAULT 0,
    "acumula" BOOLEAN NOT NULL DEFAULT false,
    "inicio" TIMESTAMP(3) NOT NULL,
    "fim" TIMESTAMP(3) NOT NULL,
    "todasFiliais" BOOLEAN NOT NULL DEFAULT true,
    "filialIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "diasSemana" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "horaInicio" TEXT,
    "horaFim" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ATIVA',
    "origem" TEXT NOT NULL DEFAULT 'MANUAL',
    "referencia" TEXT,
    "criadoPorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RegraPromocional_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Cotacao" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "titulo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ABERTA',
    "filialCompraId" TEXT NOT NULL,
    "prazoResposta" TIMESTAMP(3),
    "observacoes" TEXT,
    "criadoPorId" TEXT,
    "fechadaEm" TIMESTAMP(3),
    "fechadaPorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Cotacao_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CotacaoItem" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "cotacaoId" TEXT NOT NULL,
    "produtoId" TEXT NOT NULL,
    "quantidade" DECIMAL(14,3) NOT NULL,
    "distribuicao" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "CotacaoItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CotacaoFornecedor" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "cotacaoId" TEXT NOT NULL,
    "fornecedorId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDENTE',
    "enviadoEm" TIMESTAMP(3),
    "respondeuEm" TIMESTAMP(3),
    "prazoEntregaDias" INTEGER,
    "condicaoPagamento" TEXT,
    "compraId" TEXT,

    CONSTRAINT "CotacaoFornecedor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CotacaoProposta" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "cotacaoItemId" TEXT NOT NULL,
    "cotacaoFornecedorId" TEXT NOT NULL,
    "precoUnitario" DECIMAL(14,4) NOT NULL,
    "quantidadeDisponivel" DECIMAL(14,3),
    "observacao" TEXT,
    "vencedora" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CotacaoProposta_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaPerda" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "categoriaId" TEXT,
    "percentualMaximo" DECIMAL(5,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetaPerda_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RegraPromocional_empresaId_status_fim_idx" ON "RegraPromocional"("empresaId", "status", "fim");

-- CreateIndex
CREATE UNIQUE INDEX "RegraPromocional_empresaId_origem_referencia_key" ON "RegraPromocional"("empresaId", "origem", "referencia");

-- CreateIndex
CREATE INDEX "Cotacao_empresaId_status_idx" ON "Cotacao"("empresaId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Cotacao_empresaId_numero_key" ON "Cotacao"("empresaId", "numero");

-- CreateIndex
CREATE INDEX "CotacaoItem_empresaId_cotacaoId_idx" ON "CotacaoItem"("empresaId", "cotacaoId");

-- CreateIndex
CREATE INDEX "CotacaoFornecedor_empresaId_cotacaoId_idx" ON "CotacaoFornecedor"("empresaId", "cotacaoId");

-- CreateIndex
CREATE UNIQUE INDEX "CotacaoFornecedor_cotacaoId_fornecedorId_key" ON "CotacaoFornecedor"("cotacaoId", "fornecedorId");

-- CreateIndex
CREATE INDEX "CotacaoProposta_empresaId_idx" ON "CotacaoProposta"("empresaId");

-- CreateIndex
CREATE UNIQUE INDEX "CotacaoProposta_cotacaoItemId_cotacaoFornecedorId_key" ON "CotacaoProposta"("cotacaoItemId", "cotacaoFornecedorId");

-- CreateIndex
CREATE UNIQUE INDEX "MetaPerda_empresaId_filialId_categoriaId_key" ON "MetaPerda"("empresaId", "filialId", "categoriaId");

-- AddForeignKey
ALTER TABLE "RegraPromocional" ADD CONSTRAINT "RegraPromocional_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cotacao" ADD CONSTRAINT "Cotacao_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CotacaoItem" ADD CONSTRAINT "CotacaoItem_cotacaoId_fkey" FOREIGN KEY ("cotacaoId") REFERENCES "Cotacao"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CotacaoFornecedor" ADD CONSTRAINT "CotacaoFornecedor_cotacaoId_fkey" FOREIGN KEY ("cotacaoId") REFERENCES "Cotacao"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CotacaoProposta" ADD CONSTRAINT "CotacaoProposta_cotacaoItemId_fkey" FOREIGN KEY ("cotacaoItemId") REFERENCES "CotacaoItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CotacaoProposta" ADD CONSTRAINT "CotacaoProposta_cotacaoFornecedorId_fkey" FOREIGN KEY ("cotacaoFornecedorId") REFERENCES "CotacaoFornecedor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaPerda" ADD CONSTRAINT "MetaPerda_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['RegraPromocional', 'Cotacao', 'CotacaoItem', 'CotacaoFornecedor', 'CotacaoProposta', 'MetaPerda'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON public.%I', t);
    EXECUTE format('CREATE POLICY nexus_tenant ON public.%I AS PERMISSIVE FOR ALL TO PUBLIC
       USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
       WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())', t);
  END LOOP;
END $$;
