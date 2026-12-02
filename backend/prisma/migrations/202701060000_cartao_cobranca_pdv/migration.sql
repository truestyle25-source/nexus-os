-- Fase 4 · plano 2 — cartão no PDV pela maquininha Mercado Pago Point. Só criação de tabela nova.
CREATE TABLE "CartaoCobranca" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "usuarioId" TEXT,
    "provedor" TEXT NOT NULL DEFAULT 'MERCADO_PAGO_POINT',
    "deviceId" TEXT NOT NULL,
    "idIntencao" TEXT,
    "tipo" TEXT NOT NULL,
    "parcelas" INTEGER NOT NULL DEFAULT 1,
    "valor" DECIMAL(12,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDENTE',
    "idPagamento" TEXT,
    "statusProvedor" TEXT,
    "vendaId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CartaoCobranca_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CartaoCobranca_idIntencao_key" ON "CartaoCobranca"("idIntencao");
CREATE INDEX "CartaoCobranca_empresaId_status_idx" ON "CartaoCobranca"("empresaId", "status");
CREATE INDEX "CartaoCobranca_vendaId_idx" ON "CartaoCobranca"("vendaId");

ALTER TABLE "CartaoCobranca" ADD CONSTRAINT "CartaoCobranca_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
