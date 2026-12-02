-- Plano 5a: promoção do NEXUS CLUB usada no preço da linha da venda (só adição, sem apagar nada).
ALTER TABLE "VendaItem" ADD COLUMN "promocaoId" TEXT;
