-- Aditiva (25/12/2026): leituras de fotos pela IA (plano da IA, Fase 5). Só cria uma tabela nova.
-- Guarda o que a IA leu e o que a pessoa conferiu; a foto em si não é guardada.
CREATE TABLE "LeituraFoto" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "usuarioId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "situacao" TEXT NOT NULL,
    "motivo" TEXT,
    "fotos" INTEGER NOT NULL,
    "lido" JSONB,
    "conferido" JSONB,
    "compraId" TEXT,
    "modelo" TEXT,
    "custoCentavos" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usadaEm" TIMESTAMP(3),

    CONSTRAINT "LeituraFoto_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LeituraFoto_empresaId_createdAt_idx" ON "LeituraFoto"("empresaId", "createdAt");

ALTER TABLE "LeituraFoto" ADD CONSTRAINT "LeituraFoto_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
ALTER TABLE "LeituraFoto" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS nexus_tenant ON "LeituraFoto";
CREATE POLICY nexus_tenant ON "LeituraFoto" AS PERMISSIVE FOR ALL TO PUBLIC
  USING ("empresaId" = (SELECT public.app_empresa_id()) OR (SELECT public.app_escopo_sistema()))
  WITH CHECK ("empresaId" = (SELECT public.app_empresa_id()) OR (SELECT public.app_escopo_sistema()));
