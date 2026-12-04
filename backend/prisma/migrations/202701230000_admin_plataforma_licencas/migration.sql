-- NEXUS Admin + cobrança por loja, ramo e adicional (04/12/2026). Aditiva: só colunas com padrão e tabelas novas.
-- Nada muda para as empresas de hoje: depósito=false, sem extras, sem bloqueio manual, tabela de preços = padrão do código.
-- AlterTable
ALTER TABLE "Assinatura" ADD COLUMN     "adicionais" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "bloqueadoEm" TIMESTAMP(3),
ADD COLUMN     "bloqueioManual" TEXT,
ADD COLUMN     "bloqueioMensagem" TEXT,
ADD COLUMN     "bloqueioMotivo" TEXT,
ADD COLUMN     "ciclo" TEXT NOT NULL DEFAULT 'MENSAL',
ADD COLUMN     "descontoPercentual" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "ramosExtras" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "usuariosExtras" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Filial" ADD COLUMN     "deposito" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ConfigPlataforma" (
    "chave" TEXT NOT NULL,
    "valor" JSONB NOT NULL,
    "atualizadoPor" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConfigPlataforma_pkey" PRIMARY KEY ("chave")
);

-- CreateTable
CREATE TABLE "ConfigPlataformaHistorico" (
    "id" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "valorAnterior" JSONB,
    "valorNovo" JSONB NOT NULL,
    "usuarioId" TEXT,
    "motivo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConfigPlataformaHistorico_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotaPlataforma" (
    "id" TEXT NOT NULL,
    "empresaClienteId" TEXT NOT NULL,
    "texto" TEXT NOT NULL,
    "autorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotaPlataforma_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AvisoPlataforma" (
    "id" TEXT NOT NULL,
    "empresaClienteId" TEXT,
    "titulo" TEXT NOT NULL,
    "texto" TEXT NOT NULL,
    "nivel" TEXT NOT NULL DEFAULT 'INFO',
    "inicio" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fim" TIMESTAMP(3),
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "criadoPor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AvisoPlataforma_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ConfigPlataformaHistorico_chave_createdAt_idx" ON "ConfigPlataformaHistorico"("chave", "createdAt");

-- CreateIndex
CREATE INDEX "NotaPlataforma_empresaClienteId_createdAt_idx" ON "NotaPlataforma"("empresaClienteId", "createdAt");

-- CreateIndex
CREATE INDEX "AvisoPlataforma_ativo_inicio_idx" ON "AvisoPlataforma"("ativo", "inicio");

-- AddForeignKey
ALTER TABLE "NotaPlataforma" ADD CONSTRAINT "NotaPlataforma_empresaClienteId_fkey" FOREIGN KEY ("empresaClienteId") REFERENCES "Empresa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AvisoPlataforma" ADD CONSTRAINT "AvisoPlataforma_empresaClienteId_fkey" FOREIGN KEY ("empresaClienteId") REFERENCES "Empresa"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Isolamento (RLS): dados da PLATAFORMA, só o servidor em escopo sistema lê e grava
-- (01_rls_policies.sql recria igual). As tabelas não têm "empresaId" de propósito.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ConfigPlataforma', 'ConfigPlataformaHistorico', 'NotaPlataforma', 'AvisoPlataforma']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_sistema ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY nexus_sistema ON public.%I FOR ALL TO PUBLIC
         USING (public.app_escopo_sistema()) WITH CHECK (public.app_escopo_sistema())', t);
  END LOOP;
END $$;
