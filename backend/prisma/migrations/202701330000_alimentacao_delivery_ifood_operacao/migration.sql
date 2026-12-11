-- Fase 7 (Alimentação): delivery próprio, iFood, couvert/consumação mínima e horário especial. Só aditiva.

-- AlterTable
ALTER TABLE "ComandaItem" ADD COLUMN     "acrescimo" TEXT,
ADD COLUMN     "descontoUnit" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "horarioEspecialId" TEXT;

-- CreateTable
CREATE TABLE "Entregador" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "nome" TEXT NOT NULL,
    "telefone" TEXT,
    "veiculo" TEXT,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Entregador_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PedidoDelivery" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "comandaId" TEXT NOT NULL,
    "origem" TEXT NOT NULL,
    "externoId" TEXT,
    "externoNumero" TEXT,
    "modalidade" TEXT NOT NULL DEFAULT 'ENTREGA',
    "clienteId" TEXT,
    "clienteNome" TEXT NOT NULL,
    "telefone" TEXT,
    "endereco" JSONB,
    "bairro" TEXT,
    "taxaEntrega" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "pagamentoPrevisto" TEXT,
    "trocoPara" DECIMAL(10,2),
    "prePago" BOOLEAN NOT NULL DEFAULT false,
    "valorPrePago" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'RECEBIDO',
    "entregadorId" TEXT,
    "previsaoEm" TIMESTAMP(3),
    "saiuEm" TIMESTAMP(3),
    "entregueEm" TIMESTAMP(3),
    "canceladoMotivo" TEXT,
    "tokenAcompanhamento" TEXT NOT NULL,
    "historico" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PedidoDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IfoodEvento" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "eventoId" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "pedidoExternoId" TEXT NOT NULL,
    "merchantId" TEXT,
    "recebidoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processadoEm" TIMESTAMP(3),
    "erro" TEXT,

    CONSTRAINT "IfoodEvento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OperacaoRestaurante" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "couvertValor" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "couvertDias" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "couvertInicio" TEXT,
    "couvertFim" TEXT,
    "consumacaoMinima" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OperacaoRestaurante_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HorarioEspecial" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "nome" TEXT NOT NULL,
    "diasSemana" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "inicio" TEXT NOT NULL,
    "fim" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "valor" DECIMAL(10,2) NOT NULL,
    "produtoIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "categoriaIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HorarioEspecial_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Entregador_empresaId_ativo_idx" ON "Entregador"("empresaId", "ativo");

-- CreateIndex
CREATE UNIQUE INDEX "PedidoDelivery_comandaId_key" ON "PedidoDelivery"("comandaId");

-- CreateIndex
CREATE UNIQUE INDEX "PedidoDelivery_tokenAcompanhamento_key" ON "PedidoDelivery"("tokenAcompanhamento");

-- CreateIndex
CREATE INDEX "PedidoDelivery_empresaId_filialId_status_idx" ON "PedidoDelivery"("empresaId", "filialId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PedidoDelivery_empresaId_numero_key" ON "PedidoDelivery"("empresaId", "numero");

-- CreateIndex
CREATE UNIQUE INDEX "PedidoDelivery_empresaId_origem_externoId_key" ON "PedidoDelivery"("empresaId", "origem", "externoId");

-- CreateIndex
CREATE INDEX "IfoodEvento_empresaId_processadoEm_idx" ON "IfoodEvento"("empresaId", "processadoEm");

-- CreateIndex
CREATE UNIQUE INDEX "IfoodEvento_empresaId_eventoId_key" ON "IfoodEvento"("empresaId", "eventoId");

-- CreateIndex
CREATE UNIQUE INDEX "OperacaoRestaurante_empresaId_filialId_key" ON "OperacaoRestaurante"("empresaId", "filialId");

-- CreateIndex
CREATE INDEX "HorarioEspecial_empresaId_ativo_idx" ON "HorarioEspecial"("empresaId", "ativo");

-- AddForeignKey
ALTER TABLE "Entregador" ADD CONSTRAINT "Entregador_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PedidoDelivery" ADD CONSTRAINT "PedidoDelivery_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IfoodEvento" ADD CONSTRAINT "IfoodEvento_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperacaoRestaurante" ADD CONSTRAINT "OperacaoRestaurante_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HorarioEspecial" ADD CONSTRAINT "HorarioEspecial_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['Entregador', 'PedidoDelivery', 'IfoodEvento', 'OperacaoRestaurante', 'HorarioEspecial'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON public.%I', t);
    EXECUTE format('CREATE POLICY nexus_tenant ON public.%I AS PERMISSIVE FOR ALL TO PUBLIC
       USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
       WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())', t);
  END LOOP;
END $$;
