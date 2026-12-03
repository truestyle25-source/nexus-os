-- Plano por ramo, etapa B (SaaS): cobrança automática da assinatura, ramo da empresa e
-- primeiro acesso guiado. Só ADICIONA colunas opcionais/com padrão e um índice.
ALTER TABLE "Empresa" ADD COLUMN "ramo" TEXT;
ALTER TABLE "Empresa" ADD COLUMN "guiaPassosConcluidos" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Empresa" ADD COLUMN "guiaEncerradoEm" TIMESTAMP(3);

ALTER TABLE "Assinatura" ADD COLUMN "plano" TEXT;
ALTER TABLE "Assinatura" ADD COLUMN "isenta" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Assinatura" ADD COLUMN "cobrancaProvedor" TEXT;
ALTER TABLE "Assinatura" ADD COLUMN "cobrancaClienteId" TEXT;
ALTER TABLE "Assinatura" ADD COLUMN "cobrancaAssinaturaId" TEXT;
ALTER TABLE "Assinatura" ADD COLUMN "cobrancaForma" TEXT;
ALTER TABLE "Assinatura" ADD COLUMN "atrasadaDesde" TIMESTAMP(3);
ALTER TABLE "Assinatura" ADD COLUMN "canceladaEm" TIMESTAMP(3);

ALTER TABLE "Pagamento" ADD COLUMN "vencimento" TIMESTAMP(3);
ALTER TABLE "Pagamento" ADD COLUMN "linkPagamento" TEXT;
CREATE INDEX "Pagamento_externalId_idx" ON "Pagamento"("externalId");
