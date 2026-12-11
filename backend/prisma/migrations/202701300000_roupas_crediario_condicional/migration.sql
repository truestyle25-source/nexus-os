-- Fase 4 (11/12/2026): crediário e venda condicional (Roupas). Só acrescenta: tipo de movimento de caixa
-- RECEBIMENTO e tabelas novas com RLS por empresa. Nada existente é alterado ou apagado.

-- AlterEnum
ALTER TYPE "TipoMovimentoCaixa" ADD VALUE 'RECEBIMENTO';


-- CreateTable
CREATE TABLE "CrediarioCliente" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "limite" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ATIVO',
    "bloqueioManual" BOOLEAN NOT NULL DEFAULT false,
    "motivoBloqueio" TEXT,
    "rendaInformada" DECIMAL(12,2),
    "analise" JSONB,
    "aceitaAvisos" BOOLEAN NOT NULL DEFAULT false,
    "aprovadoPorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrediarioCliente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrediarioContrato" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "vendaId" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "valorFinanciado" DECIMAL(12,2) NOT NULL,
    "valorTotal" DECIMAL(12,2) NOT NULL,
    "parcelas" INTEGER NOT NULL,
    "jurosMensalPct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ABERTO',
    "criadoPorId" TEXT,
    "canceladoEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrediarioContrato_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrediarioParcela" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "contratoId" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "vencimento" TIMESTAMP(3) NOT NULL,
    "valor" DECIMAL(12,2) NOT NULL,
    "valorPago" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ABERTA',
    "pagoEm" TIMESTAMP(3),
    "financeiroId" TEXT,
    "avisoEm" TIMESTAMP(3),
    "avisoVencidaEm" TIMESTAMP(3),

    CONSTRAINT "CrediarioParcela_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrediarioRecebimento" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "parcelaId" TEXT NOT NULL,
    "principal" DECIMAL(12,2) NOT NULL,
    "juros" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "multa" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "forma" TEXT NOT NULL,
    "caixaId" TEXT,
    "usuarioId" TEXT,
    "chave" TEXT NOT NULL,
    "encargosFinanceiroId" TEXT,
    "estornadoEm" TIMESTAMP(3),
    "estornadoPorId" TEXT,
    "motivoEstorno" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrediarioRecebimento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Condicional" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ABERTA',
    "prazo" TIMESTAMP(3) NOT NULL,
    "responsavelId" TEXT,
    "observacoes" TEXT,
    "termoAceito" BOOLEAN NOT NULL DEFAULT false,
    "vendaIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "criadoPorId" TEXT,
    "encerradaEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Condicional_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CondicionalItem" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "condicionalId" TEXT NOT NULL,
    "produtoId" TEXT NOT NULL,
    "quantidade" DECIMAL(14,3) NOT NULL,
    "devolvida" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "vendida" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "preco" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "CondicionalItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CrediarioCliente_empresaId_clienteId_key" ON "CrediarioCliente"("empresaId", "clienteId");

-- CreateIndex
CREATE UNIQUE INDEX "CrediarioContrato_vendaId_key" ON "CrediarioContrato"("vendaId");

-- CreateIndex
CREATE INDEX "CrediarioContrato_empresaId_clienteId_status_idx" ON "CrediarioContrato"("empresaId", "clienteId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CrediarioContrato_empresaId_numero_key" ON "CrediarioContrato"("empresaId", "numero");

-- CreateIndex
CREATE UNIQUE INDEX "CrediarioParcela_financeiroId_key" ON "CrediarioParcela"("financeiroId");

-- CreateIndex
CREATE INDEX "CrediarioParcela_empresaId_status_vencimento_idx" ON "CrediarioParcela"("empresaId", "status", "vencimento");

-- CreateIndex
CREATE UNIQUE INDEX "CrediarioParcela_contratoId_numero_key" ON "CrediarioParcela"("contratoId", "numero");

-- CreateIndex
CREATE INDEX "CrediarioRecebimento_empresaId_createdAt_idx" ON "CrediarioRecebimento"("empresaId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CrediarioRecebimento_empresaId_chave_key" ON "CrediarioRecebimento"("empresaId", "chave");

-- CreateIndex
CREATE INDEX "Condicional_empresaId_status_prazo_idx" ON "Condicional"("empresaId", "status", "prazo");

-- CreateIndex
CREATE UNIQUE INDEX "Condicional_empresaId_numero_key" ON "Condicional"("empresaId", "numero");

-- CreateIndex
CREATE INDEX "CondicionalItem_empresaId_condicionalId_idx" ON "CondicionalItem"("empresaId", "condicionalId");

-- AddForeignKey
ALTER TABLE "CrediarioCliente" ADD CONSTRAINT "CrediarioCliente_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrediarioContrato" ADD CONSTRAINT "CrediarioContrato_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrediarioParcela" ADD CONSTRAINT "CrediarioParcela_contratoId_fkey" FOREIGN KEY ("contratoId") REFERENCES "CrediarioContrato"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrediarioRecebimento" ADD CONSTRAINT "CrediarioRecebimento_parcelaId_fkey" FOREIGN KEY ("parcelaId") REFERENCES "CrediarioParcela"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Condicional" ADD CONSTRAINT "Condicional_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CondicionalItem" ADD CONSTRAINT "CondicionalItem_condicionalId_fkey" FOREIGN KEY ("condicionalId") REFERENCES "Condicional"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['CrediarioCliente', 'CrediarioContrato', 'CrediarioParcela', 'CrediarioRecebimento', 'Condicional', 'CondicionalItem'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON public.%I', t);
    EXECUTE format('CREATE POLICY nexus_tenant ON public.%I AS PERMISSIVE FOR ALL TO PUBLIC
       USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
       WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())', t);
  END LOOP;
END $$;
