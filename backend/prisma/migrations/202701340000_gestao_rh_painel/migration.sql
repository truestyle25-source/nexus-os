-- Fase 8: jornadas, escala, banco de horas e envio agendado do painel do dono. Só aditiva.

-- AlterTable
ALTER TABLE "Funcionario" ADD COLUMN     "jornadaTrabalhoId" TEXT;

-- CreateTable
CREATE TABLE "JornadaTrabalho" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "tipo" TEXT NOT NULL DEFAULT 'SEMANAL',
    "dias" JSONB NOT NULL DEFAULT '[]',
    "entrada" TEXT,
    "saida" TEXT,
    "intervaloMin" INTEGER NOT NULL DEFAULT 60,
    "toleranciaMin" INTEGER NOT NULL DEFAULT 10,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JornadaTrabalho_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EscalaDia" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "funcionarioId" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "entrada" TEXT,
    "saida" TEXT,
    "intervaloMin" INTEGER NOT NULL DEFAULT 0,
    "folga" BOOLEAN NOT NULL DEFAULT false,
    "origem" TEXT NOT NULL DEFAULT 'GERADA',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EscalaDia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BancoHorasLancamento" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "funcionarioId" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "minutos" INTEGER NOT NULL,
    "tipo" TEXT NOT NULL,
    "periodo" TEXT,
    "observacao" TEXT,
    "usuarioId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BancoHorasLancamento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PainelEnvio" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "canal" TEXT NOT NULL,
    "destino" TEXT NOT NULL,
    "frequencia" TEXT NOT NULL,
    "hora" TEXT NOT NULL,
    "diaSemana" INTEGER,
    "filialId" TEXT,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "ultimoEnvioEm" TIMESTAMP(3),
    "ultimoErro" TEXT,
    "criadoPorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PainelEnvio_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JornadaTrabalho_empresaId_ativo_idx" ON "JornadaTrabalho"("empresaId", "ativo");

-- CreateIndex
CREATE INDEX "EscalaDia_empresaId_data_idx" ON "EscalaDia"("empresaId", "data");

-- CreateIndex
CREATE UNIQUE INDEX "EscalaDia_funcionarioId_data_key" ON "EscalaDia"("funcionarioId", "data");

-- CreateIndex
CREATE INDEX "BancoHorasLancamento_empresaId_funcionarioId_data_idx" ON "BancoHorasLancamento"("empresaId", "funcionarioId", "data");

-- CreateIndex
CREATE INDEX "BancoHorasLancamento_empresaId_periodo_tipo_idx" ON "BancoHorasLancamento"("empresaId", "periodo", "tipo");

-- CreateIndex
CREATE INDEX "PainelEnvio_empresaId_ativo_idx" ON "PainelEnvio"("empresaId", "ativo");

-- AddForeignKey
ALTER TABLE "JornadaTrabalho" ADD CONSTRAINT "JornadaTrabalho_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscalaDia" ADD CONSTRAINT "EscalaDia_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BancoHorasLancamento" ADD CONSTRAINT "BancoHorasLancamento_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PainelEnvio" ADD CONSTRAINT "PainelEnvio_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['JornadaTrabalho', 'EscalaDia', 'BancoHorasLancamento', 'PainelEnvio'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON public.%I', t);
    EXECUTE format('CREATE POLICY nexus_tenant ON public.%I AS PERMISSIVE FOR ALL TO PUBLIC
       USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
       WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())', t);
  END LOOP;
END $$;
