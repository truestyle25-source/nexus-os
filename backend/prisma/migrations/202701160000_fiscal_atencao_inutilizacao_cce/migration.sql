-- Plano de melhoria, Fase 1 (fiscal): contingência, inutilização e carta de correção. Só ADICIONA.
ALTER TABLE "FiscalDocumento" ADD COLUMN "contingenciaOffline" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "FiscalDocumento" ADD COLUMN "contingenciaEfetivada" BOOLEAN;

CREATE TABLE "FiscalInutilizacao" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "modelo" TEXT NOT NULL,
    "serie" TEXT NOT NULL,
    "numeroInicial" INTEGER NOT NULL,
    "numeroFinal" INTEGER NOT NULL,
    "justificativa" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "protocolo" TEXT,
    "mensagem" TEXT,
    "urlXml" TEXT,
    "usuarioId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FiscalInutilizacao_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FiscalInutilizacao_empresaId_modelo_serie_idx" ON "FiscalInutilizacao"("empresaId", "modelo", "serie");
ALTER TABLE "FiscalInutilizacao" ADD CONSTRAINT "FiscalInutilizacao_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "FiscalCartaCorrecao" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "documentoId" TEXT NOT NULL,
    "sequencia" INTEGER,
    "correcao" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "mensagem" TEXT,
    "urlXml" TEXT,
    "urlPdf" TEXT,
    "usuarioId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FiscalCartaCorrecao_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FiscalCartaCorrecao_documentoId_idx" ON "FiscalCartaCorrecao"("documentoId");
CREATE INDEX "FiscalCartaCorrecao_empresaId_createdAt_idx" ON "FiscalCartaCorrecao"("empresaId", "createdAt");
ALTER TABLE "FiscalCartaCorrecao" ADD CONSTRAINT "FiscalCartaCorrecao_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FiscalCartaCorrecao" ADD CONSTRAINT "FiscalCartaCorrecao_documentoId_fkey" FOREIGN KEY ("documentoId") REFERENCES "FiscalDocumento"("id") ON DELETE CASCADE ON UPDATE CASCADE;
