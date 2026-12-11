-- Fase 2 (11/12/2026): fiscal completo. SÓ ADITIVA: colunas novas opcionais, índices novos e
-- "vendaId" passa a aceitar vazio (notas de devolução e de transferência não vêm de venda).
-- Nenhum dado existente muda.

ALTER TABLE "FiscalDocumento" ALTER COLUMN "vendaId" DROP NOT NULL;
ALTER TABLE "FiscalDocumento" ADD COLUMN "origem" TEXT NOT NULL DEFAULT 'VENDA';
ALTER TABLE "FiscalDocumento" ADD COLUMN "devolucaoId" TEXT;
ALTER TABLE "FiscalDocumento" ADD COLUMN "transferenciaId" TEXT;
ALTER TABLE "FiscalDocumento" ADD COLUMN "dadosNota" JSONB;
ALTER TABLE "FiscalDocumento" ADD COLUMN "valorTotal" DECIMAL(14,2);

CREATE UNIQUE INDEX "FiscalDocumento_empresaId_devolucaoId_key" ON "FiscalDocumento"("empresaId", "devolucaoId");
CREATE UNIQUE INDEX "FiscalDocumento_empresaId_transferenciaId_key" ON "FiscalDocumento"("empresaId", "transferenciaId");
CREATE INDEX "FiscalDocumento_empresaId_autorizadaEm_idx" ON "FiscalDocumento"("empresaId", "autorizadaEm");

ALTER TABLE "Empresa" ADD COLUMN "codigoMunicipio" TEXT;
ALTER TABLE "Empresa" ADD COLUMN "contadorDados" JSONB;
ALTER TABLE "Empresa" ADD COLUMN "spedPerfil" TEXT;
ALTER TABLE "Filial" ADD COLUMN "codigoMunicipio" TEXT;

-- Impostos das notas de entrada (XML do fornecedor), base do SPED.
ALTER TABLE "CompraNotaFiscal" ADD COLUMN "dadosFiscais" JSONB;

-- Financeiro: recorrências e histórico de baixas/estornos (2.4).
ALTER TABLE "Financeiro" ADD COLUMN "recorrenciaId" TEXT;
ALTER TABLE "Financeiro" ADD COLUMN "competencia" TEXT;
CREATE UNIQUE INDEX "Financeiro_recorrenciaId_competencia_key" ON "Financeiro"("recorrenciaId", "competencia");

CREATE TABLE "ApuracaoFiscal" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "mes" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "valores" JSONB NOT NULL,
    "erros" JSONB,
    "avisos" JSONB,
    "hashArquivo" TEXT,
    "linhas" INTEGER,
    "geradoPorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ApuracaoFiscal_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ApuracaoFiscal_empresaId_tipo_mes_idx" ON "ApuracaoFiscal"("empresaId", "tipo", "mes");
ALTER TABLE "ApuracaoFiscal" ADD CONSTRAINT "ApuracaoFiscal_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "FinanceiroMovimento" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "financeiroId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "valor" DECIMAL(12,2) NOT NULL,
    "origem" TEXT NOT NULL,
    "idPagamento" TEXT,
    "chave" TEXT NOT NULL,
    "motivo" TEXT,
    "usuarioId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FinanceiroMovimento_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FinanceiroMovimento_empresaId_chave_key" ON "FinanceiroMovimento"("empresaId", "chave");
CREATE INDEX "FinanceiroMovimento_empresaId_financeiroId_idx" ON "FinanceiroMovimento"("empresaId", "financeiroId");
CREATE INDEX "FinanceiroMovimento_empresaId_tipo_createdAt_idx" ON "FinanceiroMovimento"("empresaId", "tipo", "createdAt");
ALTER TABLE "FinanceiroMovimento" ADD CONSTRAINT "FinanceiroMovimento_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "FinanceiroRecorrencia" (
    "id" TEXT NOT NULL,
    "empresaId" TEXT NOT NULL,
    "filialId" TEXT,
    "tipo" "TipoFinanceiro" NOT NULL,
    "categoria" TEXT NOT NULL,
    "centroCusto" TEXT,
    "descricao" TEXT NOT NULL,
    "valor" DECIMAL(12,2) NOT NULL,
    "diaVencimento" INTEGER NOT NULL,
    "periodicidade" TEXT NOT NULL DEFAULT 'MENSAL',
    "inicio" TEXT NOT NULL,
    "fim" TEXT,
    "ativa" BOOLEAN NOT NULL DEFAULT true,
    "ultimaGerada" TEXT,
    "criadoPorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FinanceiroRecorrencia_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FinanceiroRecorrencia_empresaId_ativa_idx" ON "FinanceiroRecorrencia"("empresaId", "ativa");
ALTER TABLE "FinanceiroRecorrencia" ADD CONSTRAINT "FinanceiroRecorrencia_empresaId_fkey" FOREIGN KEY ("empresaId") REFERENCES "Empresa"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS: a regra padrão por empresa (mesma de prisma/seguranca/01_rls_policies.sql, item 1).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['ApuracaoFiscal', 'FinanceiroMovimento', 'FinanceiroRecorrencia'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS nexus_tenant ON public.%I', t);
    EXECUTE format('CREATE POLICY nexus_tenant ON public.%I AS PERMISSIVE FOR ALL TO PUBLIC
       USING ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())
       WITH CHECK ("empresaId" = public.app_empresa_id() OR public.app_escopo_sistema())', t);
  END LOOP;
END $$;
