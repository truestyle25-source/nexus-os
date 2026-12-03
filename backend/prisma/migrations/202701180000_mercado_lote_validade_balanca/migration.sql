-- Plano por ramo, etapa C (mercados): lote e validade, formato da etiqueta da balança. Só ADICIONA.
ALTER TABLE "Empresa" ADD COLUMN "balancaConfig" JSONB;

CREATE TABLE "EstoqueLote" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "produtoId" TEXT NOT NULL,
    "numero" TEXT,
    "fabricacao" TIMESTAMP(3),
    "validade" TIMESTAMP(3) NOT NULL,
    "quantidade" DECIMAL(14,3) NOT NULL,
    "origem" TEXT NOT NULL DEFAULT 'MANUAL',
    "compraId" TEXT,
    "notaChave" TEXT,
    "baixadoEm" TIMESTAMP(3),
    "baixaMotivo" TEXT,
    "usuarioId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EstoqueLote_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EstoqueLote_empresaId_filialId_produtoId_validade_idx" ON "EstoqueLote"("empresaId", "filialId", "produtoId", "validade");
CREATE INDEX "EstoqueLote_empresaId_validade_idx" ON "EstoqueLote"("empresaId", "validade");
ALTER TABLE "EstoqueLote" ADD CONSTRAINT "EstoqueLote_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EstoqueLote" ADD CONSTRAINT "EstoqueLote_produtoId_fkey" FOREIGN KEY ("produtoId") REFERENCES "Produto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
