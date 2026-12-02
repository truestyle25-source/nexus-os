-- Loja do NEXUS CLUB: taxa de entrega por distância pela rua (valor fixo + R$ por km, raio máximo). Só adição.
ALTER TABLE "ClubeConfig" ADD COLUMN "taxaEntregaModo" TEXT NOT NULL DEFAULT 'BAIRRO';
ALTER TABLE "ClubeConfig" ADD COLUMN "taxaKmFixa" DECIMAL(10,2);
ALTER TABLE "ClubeConfig" ADD COLUMN "taxaKmValor" DECIMAL(10,2);
ALTER TABLE "ClubeConfig" ADD COLUMN "taxaKmRaioMax" DECIMAL(6,1);
ALTER TABLE "ClubeConfig" ADD COLUMN "entregaOrigemEndereco" TEXT;
ALTER TABLE "ClubeConfig" ADD COLUMN "entregaOrigemLat" DOUBLE PRECISION;
ALTER TABLE "ClubeConfig" ADD COLUMN "entregaOrigemLng" DOUBLE PRECISION;

ALTER TABLE "PedidoClube" ADD COLUMN "distanciaKm" DECIMAL(6,1);
