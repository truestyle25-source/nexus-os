-- Fase 4 · plano 4 — loja do NEXUS CLUB (catálogo, pedido com retirada ou entrega da própria loja). Só adição.
ALTER TABLE "Produto" ADD COLUMN "mostrarNoClube" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "ClubeConfig" ADD COLUMN "lojaAtiva" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ClubeConfig" ADD COLUMN "retiradaAtiva" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ClubeConfig" ADD COLUMN "entregaAtiva" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ClubeConfig" ADD COLUMN "taxaEntregaPadrao" DECIMAL(10,2);
ALTER TABLE "ClubeConfig" ADD COLUMN "filialEntregaId" TEXT;
ALTER TABLE "ClubeConfig" ADD COLUMN "reservaHoras" INTEGER NOT NULL DEFAULT 24;

CREATE TABLE "ClubeTaxaEntrega" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "bairro" TEXT NOT NULL,
    "bairroNorm" TEXT NOT NULL,
    "taxa" DECIMAL(10,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ClubeTaxaEntrega_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ClubeTaxaEntrega_empresaId_bairroNorm_key" ON "ClubeTaxaEntrega"("empresaId", "bairroNorm");
ALTER TABLE "ClubeTaxaEntrega" ADD CONSTRAINT "ClubeTaxaEntrega_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PedidoClube" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "numero" INTEGER NOT NULL,
    "consumidorId" TEXT NOT NULL,
    "membroId" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "filialId" TEXT NOT NULL,
    "modalidade" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEBIDO',
    "pagamento" TEXT NOT NULL,
    "trocoPara" DECIMAL(10,2),
    "subtotal" DECIMAL(12,2) NOT NULL,
    "desconto" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "taxaEntrega" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "endereco" JSONB,
    "telefone" TEXT,
    "observacao" TEXT,
    "pixTxid" TEXT,
    "pagoEm" TIMESTAMP(3),
    "reservaAte" TIMESTAMP(3) NOT NULL,
    "vendaId" TEXT,
    "canceladoMotivo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PedidoClube_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PedidoClube_empresaId_numero_key" ON "PedidoClube"("empresaId", "numero");
CREATE INDEX "PedidoClube_empresaId_status_idx" ON "PedidoClube"("empresaId", "status");
CREATE INDEX "PedidoClube_consumidorId_idx" ON "PedidoClube"("consumidorId");
ALTER TABLE "PedidoClube" ADD CONSTRAINT "PedidoClube_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PedidoClubeItem" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "pedidoId" TEXT NOT NULL,
    "produtoId" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "quantidade" DECIMAL(14,3) NOT NULL,
    "preco" DECIMAL(12,2) NOT NULL,
    "desconto" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "promocaoId" TEXT,
    CONSTRAINT "PedidoClubeItem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PedidoClubeItem_pedidoId_idx" ON "PedidoClubeItem"("pedidoId");
CREATE INDEX "PedidoClubeItem_empresaId_produtoId_idx" ON "PedidoClubeItem"("empresaId", "produtoId");
ALTER TABLE "PedidoClubeItem" ADD CONSTRAINT "PedidoClubeItem_pedidoId_fkey" FOREIGN KEY ("pedidoId") REFERENCES "PedidoClube"("id") ON DELETE CASCADE ON UPDATE CASCADE;
