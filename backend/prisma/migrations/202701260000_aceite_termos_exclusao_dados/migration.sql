-- Aceite dos Termos/Privacidade do NEXUS e registro da exclusão após cancelamento (10/12/2026).
-- Aditiva: só tabelas novas, nada muda nos dados de hoje.
CREATE TABLE "AceiteTermosNexus" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "usuarioId" TEXT,
    "usuarioNome" TEXT NOT NULL,
    "usuarioEmail" TEXT NOT NULL,
    "versaoTermos" TEXT NOT NULL,
    "versaoPrivacidade" TEXT NOT NULL,
    "canal" TEXT NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "aceitoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AceiteTermosNexus_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ExclusaoDados" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "etapa" TEXT NOT NULL,
    "canceladaEm" TIMESTAMP(3) NOT NULL,
    "detalhes" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExclusaoDados_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AceiteTermosNexus_empresaId_aceitoEm_idx" ON "AceiteTermosNexus"("empresaId", "aceitoEm");
CREATE UNIQUE INDEX "ExclusaoDados_empresaId_etapa_canceladaEm_key" ON "ExclusaoDados"("empresaId", "etapa", "canceladaEm");
CREATE INDEX "ExclusaoDados_createdAt_idx" ON "ExclusaoDados"("createdAt");

ALTER TABLE "AceiteTermosNexus" ADD CONSTRAINT "AceiteTermosNexus_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ExclusaoDados" ADD CONSTRAINT "ExclusaoDados_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['AceiteTermosNexus', 'ExclusaoDados']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY nexus_tenant ON public.%I AS PERMISSIVE FOR ALL TO PUBLIC
         USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
         WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())', t);
  END LOOP;
END $$;
