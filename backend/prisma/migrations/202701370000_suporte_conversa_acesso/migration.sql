-- Aditiva (16/12/2026): conversa dos chamados (texto, foto, áudio) e permissão do cliente
-- para a equipe de suporte entrar na conta dele. Só cria tabelas novas; nada é apagado.
-- CreateTable
CREATE TABLE IF NOT EXISTS "MensagemChamado" (
    "id" TEXT NOT NULL,
    "chamadoId" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "autor" TEXT NOT NULL,
    "usuarioId" TEXT NOT NULL,
    "autorNome" TEXT NOT NULL,
    "texto" TEXT,
    "anexoTipo" TEXT,
    "anexoMime" TEXT,
    "anexoTamanho" INTEGER,
    "anexoDados" BYTEA,
    "lidaEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MensagemChamado_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AcessoSuporte" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "chamadoId" TEXT,
    "autorizadoPorId" TEXT NOT NULL,
    "nivel" TEXT NOT NULL,
    "motivo" TEXT NOT NULL,
    "expiraEm" TIMESTAMP(3) NOT NULL,
    "revogadoEm" TIMESTAMP(3),
    "revogadoPor" TEXT,
    "usuarioSuporteId" TEXT,
    "ultimoUsoEm" TIMESTAMP(3),
    "ultimoUsoPor" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AcessoSuporte_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MensagemChamado_chamadoId_createdAt_idx" ON "MensagemChamado"("chamadoId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MensagemChamado_empresaId_idx" ON "MensagemChamado"("empresaId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AcessoSuporte_empresaId_expiraEm_idx" ON "AcessoSuporte"("empresaId", "expiraEm");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AcessoSuporte_expiraEm_idx" ON "AcessoSuporte"("expiraEm");

-- AddForeignKey
ALTER TABLE "MensagemChamado" ADD CONSTRAINT "MensagemChamado_chamadoId_fkey" FOREIGN KEY ("chamadoId") REFERENCES "ChamadoSuporte"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MensagemChamado" ADD CONSTRAINT "MensagemChamado_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcessoSuporte" ADD CONSTRAINT "AcessoSuporte_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['MensagemChamado', 'AcessoSuporte'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON public.%I', t);
    EXECUTE format('CREATE POLICY nexus_tenant ON public.%I AS PERMISSIVE FOR ALL TO PUBLIC
       USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
       WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())', t);
  END LOOP;
END $$;
