-- Plano por ramo, etapa E (roupas): grade, coleção, vendedor da venda, troca e vale-troca. Só ADICIONA.
ALTER TABLE "Produto" ADD COLUMN "gradePaiId" TEXT;
ALTER TABLE "Produto" ADD COLUMN "gradeTamanho" TEXT;
ALTER TABLE "Produto" ADD COLUMN "gradeCor" TEXT;
ALTER TABLE "Produto" ADD COLUMN "colecao" TEXT;
CREATE INDEX "Produto_empresaId_gradePaiId_idx" ON "Produto"("empresaId", "gradePaiId");

ALTER TABLE "Venda" ADD COLUMN "vendedorId" TEXT;

CREATE TABLE "ValeTroca" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "clienteId" TEXT,
    "valorOriginal" DECIMAL(12,2) NOT NULL,
    "saldo" DECIMAL(12,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ATIVO',
    "validade" TIMESTAMP(3),
    "vendaOrigemId" TEXT,
    "criadoPorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ValeTroca_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ValeTroca_empresaId_codigo_key" ON "ValeTroca"("empresaId", "codigo");
ALTER TABLE "ValeTroca" ADD CONSTRAINT "ValeTroca_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "DevolucaoVenda" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "vendaId" TEXT NOT NULL,
    "itens" JSONB NOT NULL,
    "valor" DECIMAL(12,2) NOT NULL,
    "motivo" TEXT NOT NULL,
    "destino" TEXT NOT NULL DEFAULT 'VALE_TROCA',
    "valeTrocaId" TEXT,
    "usuarioId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DevolucaoVenda_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DevolucaoVenda_empresaId_vendaId_idx" ON "DevolucaoVenda"("empresaId", "vendaId");
