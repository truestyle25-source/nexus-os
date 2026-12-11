-- Fase 5 (11/12/2026): setores de produção com impressão por setor, cardápio por QR e pedidos pelo QR.
-- Só acrescenta (1 coluna opcional em ComandaItem e tabelas novas com RLS por empresa).


-- AlterTable
ALTER TABLE "ComandaItem" ADD COLUMN     "setorProducaoId" TEXT;

-- CreateTable
CREATE TABLE "SetorProducao" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "nome" TEXT NOT NULL,
    "categoriaIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "produtoIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "impressao" TEXT NOT NULL DEFAULT 'NAVEGADOR',
    "impressoraEndereco" TEXT,
    "colunas" INTEGER NOT NULL DEFAULT 48,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SetorProducao_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImpressaoCozinha" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "setorProducaoId" TEXT,
    "comandaId" TEXT NOT NULL,
    "itemIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "conteudo" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDENTE',
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "motivo" TEXT,
    "impressoPorId" TEXT,
    "impressoEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImpressaoCozinha_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CardapioQr" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "mesa" TEXT,
    "token" TEXT NOT NULL,
    "permitePedido" BOOLEAN NOT NULL DEFAULT false,
    "categoriaIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CardapioQr_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PedidoQr" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "cardapioQrId" TEXT NOT NULL,
    "mesa" TEXT NOT NULL,
    "itens" JSONB NOT NULL,
    "observacao" TEXT,
    "status" TEXT NOT NULL DEFAULT 'AGUARDANDO',
    "comandaId" TEXT,
    "decididoPorId" TEXT,
    "decididoEm" TIMESTAMP(3),
    "motivo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PedidoQr_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SetorProducao_empresaId_ativo_idx" ON "SetorProducao"("empresaId", "ativo");

-- CreateIndex
CREATE INDEX "ImpressaoCozinha_empresaId_filialId_status_createdAt_idx" ON "ImpressaoCozinha"("empresaId", "filialId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CardapioQr_token_key" ON "CardapioQr"("token");

-- CreateIndex
CREATE UNIQUE INDEX "CardapioQr_empresaId_filialId_mesa_key" ON "CardapioQr"("empresaId", "filialId", "mesa");

-- CreateIndex
CREATE INDEX "PedidoQr_empresaId_filialId_status_idx" ON "PedidoQr"("empresaId", "filialId", "status");

-- AddForeignKey
ALTER TABLE "SetorProducao" ADD CONSTRAINT "SetorProducao_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImpressaoCozinha" ADD CONSTRAINT "ImpressaoCozinha_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CardapioQr" ADD CONSTRAINT "CardapioQr_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PedidoQr" ADD CONSTRAINT "PedidoQr_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PedidoQr" ADD CONSTRAINT "PedidoQr_cardapioQrId_fkey" FOREIGN KEY ("cardapioQrId") REFERENCES "CardapioQr"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['SetorProducao', 'ImpressaoCozinha', 'CardapioQr', 'PedidoQr'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON public.%I', t);
    EXECUTE format('CREATE POLICY nexus_tenant ON public.%I AS PERMISSIVE FOR ALL TO PUBLIC
       USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
       WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())', t);
  END LOOP;
END $$;
