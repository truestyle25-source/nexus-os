-- Fase 4 · plano 3 — NFC-e pela Focus NFe. Só criação de tabelas novas.

-- CreateTable
CREATE TABLE "FiscalDocumento" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "vendaId" TEXT NOT NULL,
    "modelo" TEXT NOT NULL DEFAULT 'NFCE',
    "provedor" TEXT NOT NULL DEFAULT 'FOCUS_NFE',
    "ambiente" TEXT NOT NULL,
    "referencia" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDENTE',
    "numero" TEXT,
    "serie" TEXT,
    "chave" TEXT,
    "protocolo" TEXT,
    "mensagem" TEXT,
    "urlXml" TEXT,
    "urlDanfe" TEXT,
    "qrcodeUrl" TEXT,
    "urlConsulta" TEXT,
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "autorizadaEm" TIMESTAMP(3),
    "canceladaEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FiscalDocumento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FiscalEvento" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "documentoId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "resultado" TEXT NOT NULL,
    "mensagem" TEXT,
    "usuarioId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FiscalEvento_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FiscalDocumento_referencia_key" ON "FiscalDocumento"("referencia");

-- CreateIndex
CREATE INDEX "FiscalDocumento_empresaId_status_idx" ON "FiscalDocumento"("empresaId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "FiscalDocumento_empresaId_vendaId_modelo_key" ON "FiscalDocumento"("empresaId", "vendaId", "modelo");

-- CreateIndex
CREATE INDEX "FiscalEvento_documentoId_idx" ON "FiscalEvento"("documentoId");

-- CreateIndex
CREATE INDEX "FiscalEvento_empresaId_createdAt_idx" ON "FiscalEvento"("empresaId", "createdAt");

-- AddForeignKey
ALTER TABLE "FiscalDocumento" ADD CONSTRAINT "FiscalDocumento_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalEvento" ADD CONSTRAINT "FiscalEvento_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FiscalEvento" ADD CONSTRAINT "FiscalEvento_documentoId_fkey" FOREIGN KEY ("documentoId") REFERENCES "FiscalDocumento"("id") ON DELETE CASCADE ON UPDATE CASCADE;

