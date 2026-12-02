-- Fase 4 · 7.4 — transferência entre filiais em 2 passos (enviada → recebida). Só criação de tabela nova.
CREATE TABLE "TransferenciaEstoque" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "documento" TEXT NOT NULL,
    "produtoId" TEXT NOT NULL,
    "filialOrigemId" TEXT NOT NULL,
    "filialDestinoId" TEXT NOT NULL,
    "quantidade" DECIMAL(14,3) NOT NULL,
    "quantidadeRecebida" DECIMAL(14,3),
    "status" TEXT NOT NULL DEFAULT 'ENVIADA',
    "motivo" TEXT,
    "enviadoPorId" TEXT,
    "enviadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recebidoPorId" TEXT,
    "recebidoEm" TIMESTAMP(3),
    "observacao" TEXT,
    "canceladoPorId" TEXT,
    "canceladoEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TransferenciaEstoque_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TransferenciaEstoque_documento_key" ON "TransferenciaEstoque"("documento");
CREATE INDEX "TransferenciaEstoque_empresaId_status_idx" ON "TransferenciaEstoque"("empresaId", "status");
CREATE INDEX "TransferenciaEstoque_empresaId_filialDestinoId_status_idx" ON "TransferenciaEstoque"("empresaId", "filialDestinoId", "status");
CREATE INDEX "TransferenciaEstoque_empresaId_filialOrigemId_status_idx" ON "TransferenciaEstoque"("empresaId", "filialOrigemId", "status");

ALTER TABLE "TransferenciaEstoque" ADD CONSTRAINT "TransferenciaEstoque_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
